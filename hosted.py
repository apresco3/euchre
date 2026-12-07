"""Stateless hosting adapter; the engine and bot remain server-side.

Each browser carries an authenticated, encrypted checkpoint, never a plaintext
hidden hand. No instance-local session registry or unsafe object deserialization.
Checkpoints support single-player tables, not authoritative multiplayer history.
"""

import json
import secrets
import zlib
from dataclasses import fields

from cryptography.fernet import Fernet, InvalidToken

from app import Session, STRENGTHS, STRATEGIES, DEFAULT_STRATEGY
from engine.cards import Card, Rank, Suit
from engine.game import Game, Trick

MAX_BODY = 65536
MAX_SNAPSHOT = 131072
TTL = 7 * 24 * 60 * 60


def encode(value):
    if isinstance(value, Card):
        return {"card": [value.suit.value, value.rank.value]}
    if isinstance(value, Suit):
        return {"suit": value.value}
    if isinstance(value, Trick):
        return {"trick": [encode(value.cards), value.winner]}
    if isinstance(value, tuple):
        return {"tuple": [encode(v) for v in value]}
    if isinstance(value, list):
        return [encode(v) for v in value]
    if isinstance(value, dict):
        return {str(k): encode(v) for k, v in value.items()}
    return value


def decode(value):
    if isinstance(value, list):
        return [decode(v) for v in value]
    if isinstance(value, dict):
        if set(value) == {"card"}:
            suit, rank = value["card"]
            return Card(Suit(suit), Rank(rank))
        if set(value) == {"suit"}:
            return Suit(value["suit"])
        if set(value) == {"trick"}:
            cards, winner = value["trick"]
            return Trick(decode(cards), winner)
        if set(value) == {"tuple"}:
            return tuple(decode(v) for v in value["tuple"])
        return {k: decode(v) for k, v in value.items()}
    return value


class Checkpoints:
    def __init__(self, key):
        # A missing key must fail closed, rather than silently change on cold starts.
        if not key:
            raise RuntimeError("EUCHRE_SESSION_KEY is not configured")
        self.cipher = Fernet(key)

    def seal(self, sid, session):
        game = {f.name: getattr(session.game, f.name) for f in fields(Game) if f.name != "rng"}
        snapshot = {
            "version": 1, "session": sid, "mode": session.mode,
            "strength": session.strength, "seed": session.seed,
            "strategy": session.strategy, "revision": session.revision,
            "events": session.events, "decision": session.last_decision,
            "game": game, "game_rng": session.game.rng.getstate(),
            "bot_rng": session.bot.rng.getstate(),
        }
        raw = json.dumps(encode(snapshot), separators=(",", ":")).encode()
        if len(raw) > MAX_SNAPSHOT:
            raise ValueError("Table history is too large. Start a new table.")
        return self.cipher.encrypt(zlib.compress(raw)).decode("ascii")

    def open(self, sid, token):
        try:
            if not isinstance(sid, str) or not isinstance(token, str) or len(token) > MAX_BODY:
                raise ValueError()
            compressed = self.cipher.decrypt(token.encode("ascii"), ttl=TTL)
            inflater = zlib.decompressobj()
            raw = inflater.decompress(compressed, MAX_SNAPSHOT + 1)
            if len(raw) > MAX_SNAPSHOT or not inflater.eof or inflater.unused_data:
                raise ValueError()
            data = decode(json.loads(raw))
            if data["version"] != 1 or data["session"] != sid:
                raise ValueError()
            session = Session(data["mode"], data["strength"], data["seed"], data["strategy"])
            game = data["game"]
            game["discards"] = {int(k): v for k, v in game["discards"].items()}
            session.game = Game(**game)
            session.game.rng.setstate(data["game_rng"])
            session.bot.rng.setstate(data["bot_rng"])
            session.revision = data["revision"]
            session.events = data["events"]
            session.last_decision = data["decision"]
            return session
        except (InvalidToken, ValueError, TypeError, KeyError, UnicodeError, zlib.error):
            raise ValueError("Table expired or could not be restored. Start a new table.") from None

    def view(self, sid, session):
        view = session.view()
        # A public shuffle seed would allow a human to reconstruct the secret deal.
        if session.mode == "play":
            view["seed"] = None
        view["checkpoint"] = self.seal(sid, session)
        return view


def dispatch(route, data, checkpoints):
    """Process one request, with no mutable state shared with another request."""
    if not isinstance(data, dict):
        return 400, {"error": "Expected an object"}
    try:
        if route == "new":
            mode, strength = data.get("mode", "play"), data.get("strength", "standard")
            strategy = data.get("strategy", DEFAULT_STRATEGY)
            if mode not in ("play", "watch") or strength not in STRENGTHS:
                raise ValueError("Unknown mode or strength")
            if strategy not in STRATEGIES:
                raise ValueError("Unknown bot strategy")
            seed = data.get("seed")
            seed = secrets.randbelow(2**53) if seed in (None, "") else int(seed)
            if not 0 <= seed < 2**53:
                raise ValueError("Seed must be between 0 and 2^53 − 1")
            session = Session(mode, strength, seed, strategy)
            sid = secrets.token_urlsafe(24)
            return 200, {"session": sid, "state": checkpoints.view(sid, session)}
        if route not in ("state", "action", "step"):
            return 404, {"error": "Not found"}
        sid = data.get("session")
        session = checkpoints.open(sid, data.get("checkpoint"))
        if route == "state":
            return 200, checkpoints.view(sid, session)
        if data.get("revision") != session.revision:
            return 409, {"error": "The table changed. Restored its saved state.",
                         "state": checkpoints.view(sid, session)}
        game = session.game
        if game.phase == "game_over":
            raise ValueError("Game is finished. Start a new table.")
        if route == "action":
            if session.mode != "play" or not (game.turn == 0 or game.phase == "hand_over"):
                raise ValueError("It is not your turn")
            action = next((a for a in game.legal_actions() if a.key == data.get("action")), None)
            if action is None:
                raise ValueError("Illegal action")
            session.advance(action)
        else:
            if session.mode == "play" and game.turn == 0 and game.phase != "hand_over":
                raise ValueError("Choose your own action")
            decision = session.bot.decide(game.observe())
            session.advance(decision.action, decision)
        return 200, checkpoints.view(sid, session)
    except (ValueError, TypeError, KeyError) as exc:
        return 400, {"error": str(exc)}
