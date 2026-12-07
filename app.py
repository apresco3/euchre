"""Dependency-free local Euchre app. Start with: python3 app.py"""

import argparse
import json
import mimetypes
import secrets
import threading
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

from agents.search import SearchBot
from agents.equity import EquitySearchBot
from agents.opponent import OPPONENT_AGENTS
from engine.game import Game

WEB = Path(__file__).parent / "web"
SUITS = {"clubs":"♣","diamonds":"♦","hearts":"♥","spades":"♠"}
NAMES = ["South", "West", "North", "East"]
STRENGTHS = {"fast":32, "standard":96, "deep":256}
DEFAULT_STRATEGY = "validated"
INFERENCE_AGENT = "opponent-bids"
STRATEGIES = {"validated": SearchBot, "equity": EquitySearchBot, "opponent": OPPONENT_AGENTS[INFERENCE_AGENT]}


def card_json(card):
    return {"suit":card.suit.value,"rank":card.rank.value,"id":f"{card.suit.value}:{card.rank.value}"}


def card_label(card):
    return f"{ {11:'J',12:'Q',13:'K',14:'A'}.get(card.rank.value,card.rank.value)}{SUITS[card.suit.value]}"


def action_label(action):
    if action.kind == "call":return f"{SUITS[action.suit.value]} {action.suit.value.title()}{' · Alone' if action.alone else ''}"
    if action.card:return f"{action.kind.title()} {card_label(action.card)}"
    return {"pass":"Pass","next":"Next hand"}.get(action.kind,action.kind.title())


@dataclass
class Session:
    mode: str
    strength: str
    seed: int
    strategy: str = "validated"
    game: Game = field(init=False)
    bot: SearchBot = field(init=False)
    lock: threading.Lock = field(default_factory=threading.Lock)
    revision: int = 0
    events: list = field(default_factory=list)
    last_decision: dict | None = None

    def __post_init__(self):
        self.game = Game.new(self.seed)
        bot_type=STRATEGIES[self.strategy]
        self.bot = bot_type(STRENGTHS[self.strength],self.seed+1)
        self.events.append("Hand 1 · South deals")

    def advance(self, action, decision=None):
        g=self.game
        seat,phase = g.turn,g.phase
        label=action_label(action)
        if phase=="discard" and self.mode=="play" and seat!=0:
            label="Discarded one card"
        if action.kind != "next":
            self.events.append(f"{NAMES[seat]} · {label}")
        old_history=len(g.history)
        g.apply(action)
        if decision:
            estimates=[]
            if self.mode=="watch":
                for key,value in decision.estimates:
                    # Legal actions from before the mutation were retained by caller.
                    precision=6 if decision.value_kind=="match_equity" else 3
                    estimates.append({"key":key,"value":round(value,precision)})
            self.last_decision={"seat":seat,"action":label,"text":decision.explanation,
                                "samples":decision.samples,"seconds":round(decision.elapsed,3),"estimates":estimates,"value_kind":decision.value_kind}
        if len(g.history)>old_history:
            self.events.append(f"{NAMES[g.history[-1].winner]} wins trick {len(g.history)}")
        if g.phase in ("hand_over","game_over"):
            team=0 if g.last_points[0] else 1
            points=g.last_points[team]
            self.events.append(f"{'South / North' if team==0 else 'West / East'} +{points} · {g.tricks[0]}–{g.tricks[1]} tricks")
        if action.kind=="next":
            self.last_decision=None
            self.events.append(f"Hand {g.hand_number} · {NAMES[g.dealer]} deals")
        self.events=self.events[-100:]
        self.revision+=1

    def view(self):
        g=self.game
        actions=g.legal_actions()
        return {
            "mode":self.mode,"strength":self.strength,"strategy":self.strategy,"seed":self.seed,"revision":self.revision,
            "phase":g.phase,"round":g.round,"turn":g.turn,"dealer":g.dealer,
            "scores":g.scores,"tricks":g.tricks,"hand_number":g.hand_number,
            "seat_tricks":[sum(t.winner==seat for t in g.history) for seat in range(4)],
            "upcard":card_json(g.upcard),"trump":g.trump.value if g.trump else None,
            "caller":g.caller,"alone":g.alone,"inactive":g.inactive,
            "hands":[[card_json(c) for c in h] if self.mode=="watch" or p==0 else [None]*len(h) for p,h in enumerate(g.hands)],
            "trick":[{"seat":p,"card":card_json(c)} for p,c in g.trick],
            "last_trick":([{"seat":p,"card":card_json(c)} for p,c in g.history[-1].cards] if g.history else []),
            "last_winner":g.history[-1].winner if g.history else None,
            "last_points":g.last_points,"bids":[{"seat":p,"action":a} for p,a in g.bids],
            "actions":[{"key":a.key,"label":action_label(a),"kind":a.kind,
                        "card":card_json(a.card) if a.card else None,"alone":a.alone,
                        "suit":a.suit.value if a.suit else None} for a in actions]
                       if self.mode=="watch" or g.turn==0 or g.phase=="hand_over" else [],
            "events":self.events,"decision":self.last_decision,
            "human_turn":self.mode=="play" and g.turn==0 and g.phase in ("bid","discard","play"),
        }


class EuchreServer(ThreadingHTTPServer):
    daemon_threads=True

    def __init__(self,address):
        super().__init__(address, Handler)
        self.sessions={}
        self.sessions_lock=threading.Lock()


class Handler(BaseHTTPRequestHandler):
    def valid_host(self):
        # Prevent a remote website using DNS rebinding to reach a local game.
        return self.headers.get("Host") in (
            f"127.0.0.1:{self.server.server_port}",
            f"localhost:{self.server.server_port}",
        )

    def log_message(self,fmt,*args):
        pass

    def json(self,status,body):
        data=json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(data)))
        self.send_header("Cache-Control","no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self.valid_host():
            return self.json(403,{"error":"Use the local app address"})
        parsed=urlparse(self.path)
        if parsed.path=="/api/state":
            sid=parse_qs(parsed.query).get("session",[""])[0]
            session=self.server.sessions.get(sid)
            if not session:return self.json(404,{"error":"Game not found. Start a new table."})
            with session.lock:self.json(200,session.view())
            return
        paths={"/":"index.html","/app.js":"app.js","/cards.js":"cards.js","/style.css":"style.css"}
        if parsed.path not in paths:return self.json(404,{"error":"Not found"})
        path=WEB/paths[parsed.path]
        data=path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type",mimetypes.guess_type(path.name)[0] or "text/plain")
        self.send_header("Content-Length",str(len(data)))
        self.send_header("Cache-Control","no-cache")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Content-Security-Policy","default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if not self.valid_host():
            return self.json(403,{"error":"Use the local app address"})
        # A local app still rejects browser requests from unrelated origins.
        origin=self.headers.get("Origin")
        if origin and origin!=f"http://{self.headers.get('Host')}":
            return self.json(403,{"error":"Cross-origin request rejected"})
        if self.headers.get("Content-Type","").split(";")[0]!="application/json":
            return self.json(415,{"error":"Expected application/json"})
        try:
            size=int(self.headers.get("Content-Length","0"))
            if not 0<size<=8192:raise ValueError("Invalid request size")
            data=json.loads(self.rfile.read(size))
            if not isinstance(data,dict):raise ValueError("Expected an object")
            if self.path=="/api/new":
                mode,strength=data.get("mode","play"),data.get("strength","standard")
                strategy=data.get("strategy",DEFAULT_STRATEGY)
                if mode not in ("play","watch") or strength not in STRENGTHS:
                    raise ValueError("Unknown mode or strength")
                if strategy not in STRATEGIES:
                    raise ValueError("Unknown bot strategy")
                seed=data.get("seed")
                seed=secrets.randbelow(2**31) if seed in (None,"") else int(seed)
                if not 0<=seed<2**53:raise ValueError("Seed must be between 0 and 2^53 − 1")
                session=Session(mode,strength,seed,strategy)
                sid=secrets.token_urlsafe(24)
                with self.server.sessions_lock:
                    # Bound retained sessions; stale browser tabs can start a new table.
                    if len(self.server.sessions)>=64:self.server.sessions.pop(next(iter(self.server.sessions)))
                    self.server.sessions[sid]=session
                return self.json(200,{"session":sid,"state":session.view()})
            if self.path not in ("/api/state","/api/action","/api/step"):
                return self.json(404,{"error":"Not found"})
            session=self.server.sessions.get(data.get("session"))
            if session is None:return self.json(404,{"error":"Game not found. Start a new table."})
            with session.lock:
                if self.path=="/api/state":return self.json(200,session.view())
                if data.get("revision")!=session.revision:
                    return self.json(409,{"error":"The table changed. Refreshed to its latest state.","state":session.view()})
                g=session.game
                if g.phase=="game_over":raise ValueError("Game is finished. Start a new table.")
                if self.path=="/api/action":
                    if session.mode!="play" or not (g.turn==0 or g.phase=="hand_over"):
                        raise ValueError("It is not your turn")
                    action=next((a for a in g.legal_actions() if a.key==data.get("action")),None)
                    if action is None:raise ValueError("Illegal action")
                    session.advance(action)
                else:
                    if session.mode=="play" and g.turn==0 and g.phase!="hand_over":
                        raise ValueError("Choose your own action")
                    decision=session.bot.decide(g.observe())
                    session.advance(decision.action,decision)
                return self.json(200,session.view())
        except (ValueError,TypeError,KeyError) as exc:
            return self.json(400,{"error":str(exc)})
        except Exception:
            import traceback
            traceback.print_exc()
            return self.json(500,{"error":"The table encountered an unexpected error. See the server terminal."})


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port",type=int,default=8000,help="Local port; 0 selects a free port")
    parser.add_argument("--open",action="store_true",help="Open the table in your default browser")
    args=parser.parse_args()
    try:
        server=EuchreServer(("127.0.0.1",args.port))
    except (OSError, OverflowError) as exc:
        parser.exit(1,f"Could not open the local table: {exc}\nTry a different port, e.g. --port 8001.\n")
    url=f"http://127.0.0.1:{server.server_port}"
    print(f"Euchre table ready at {url}",flush=True)
    if args.open:
        import webbrowser
        try:webbrowser.open(url)
        except webbrowser.Error:print(f"Open {url} in your browser.",flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()


if __name__=="__main__":main()
