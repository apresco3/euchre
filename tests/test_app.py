import json
import threading
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pytest

from app import EuchreServer


@pytest.fixture
def server():
    httpd=EuchreServer(("127.0.0.1",0))
    thread=threading.Thread(target=httpd.serve_forever,daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{httpd.server_port}",httpd
    httpd.shutdown()
    httpd.server_close()
    thread.join()


def post(url,path,data,origin=None):
    headers={"Content-Type":"application/json"}
    if origin:headers["Origin"]=origin
    req=Request(url+path,json.dumps(data).encode(),headers)
    try:
        with urlopen(req) as response:return response.status,json.load(response)
    except HTTPError as response:return response.code,json.load(response)


def test_assets_and_invalid_requests(server):
    url,httpd=server
    for path,kind in [("/","text/html"),("/app.js","javascript"),("/cards.js","javascript"),("/style.css","text/css")]:
        with urlopen(url+path) as response:
            assert response.status==200 and kind in response.headers["Content-Type"]
            assert response.read()
    assert post(url,"/api/new",{},"https://unrelated.example")[0]==403
    req=Request(url+"/api/new",b"{}",{"Content-Type":"application/json","Host":"unrelated.example"})
    with pytest.raises(HTTPError) as rejection:urlopen(req)
    assert rejection.value.code==403
    assert post(url,"/api/new",{"mode":"invalid"})[0]==400
    assert post(url,"/api/new",{"strategy":"invalid"})[0]==400
    assert post(url,"/api/new",{"seed":-1})[0]==400
    assert post(url,"/api/step",{"session":"missing"})[0]==404


@pytest.mark.parametrize("mode",["play","watch"])
def test_score_aware_strategy_uses_match_units_and_preserves_privacy(server,mode):
    url,httpd=server
    status,new=post(url,"/api/new",{"mode":mode,"strategy":"equity","strength":"fast","seed":62000})
    assert status==200 and new["state"]["strategy"]=="equity"
    sid,s=new["session"],new["state"]
    httpd.sessions[sid].bot.samples=2
    status,s=post(url,"/api/step",{"session":sid,"revision":s["revision"]})
    assert status==200
    assert s["decision"]["value_kind"]=="match_equity"
    assert "chance to win the match" in s["decision"]["text"]
    if mode=="play":
        assert not s["decision"]["estimates"]
        assert all(c is None for p in (1,2,3) for c in s["hands"][p])
    else:
        assert s["decision"]["estimates"]
        assert all(-1<=e["value"]<=1 for e in s["decision"]["estimates"])


def test_play_mode_never_sends_opponent_cards_or_secret_discards(server):
    url,httpd=server
    status,new=post(url,"/api/new",{"mode":"play","strength":"fast","seed":42})
    assert status==200
    sid,s=new["session"],new["state"]
    # Use a tiny search budget for full HTTP lifecycle coverage.
    httpd.sessions[sid].bot.samples=2
    saw_discard=False
    for _ in range(1000):
        assert sum(s["seat_tricks"])==sum(s["tricks"])
        for p in (1,2,3):assert all(c is None for c in s["hands"][p])
        if s.get("decision"):
            assert s["decision"]["estimates"]==[]
        if s["phase"]=="game_over":break
        if not s["human_turn"] and s["phase"]!="hand_over":
            assert not s["actions"]
        payload={"session":sid,"revision":s["revision"]}
        if s["human_turn"]:
            # First legal action passes until the dealer is stuck.
            payload["action"]=s["actions"][0]["key"]
            status,s=post(url,"/api/action",payload)
        else:
            hidden_discard=s["phase"]=="discard" and s["turn"]!=0
            status,s=post(url,"/api/step",payload)
            if hidden_discard:
                saw_discard=True
                assert s["decision"]["action"]=="Discarded one card"
                assert "Discarded one card" in s["events"][-1]
        assert status==200,s
    else:pytest.fail("HTTP play game did not finish")
    assert saw_discard and max(s["scores"])>=10
    assert post(url,"/api/step",{"session":sid,"revision":s["revision"]})[0]==400


def test_watch_mode_complete_game_and_stale_request_protection(server):
    url,httpd=server
    _,new=post(url,"/api/new",{"mode":"watch","strength":"fast","seed":55})
    sid,s=new["session"],new["state"]
    httpd.sessions[sid].bot.samples=2
    assert all(c is not None for hand in s["hands"] for c in hand)
    request={"session":sid,"revision":s["revision"]}
    status,s=post(url,"/api/step",request)
    assert status==200
    status,stale=post(url,"/api/step",request)
    assert status==409 and stale["state"]["revision"]==s["revision"]
    assert post(url,"/api/action",{"session":sid,"revision":s["revision"],"action":"pass"})[0]==400
    saw_estimates=False
    for _ in range(1000):
        saw_estimates |= bool(s.get("decision") and s["decision"]["estimates"])
        if s["phase"]=="game_over":break
        status,s=post(url,"/api/step",{"session":sid,"revision":s["revision"]})
        assert status==200,s
    else:pytest.fail("HTTP spectator game did not finish")
    assert saw_estimates
    with urlopen(url+"/api/state?session="+sid) as response:
        assert json.load(response)==s


def test_launcher_uses_actual_free_port_and_closes_server(monkeypatch,capsys):
    import sys
    import webbrowser
    import app
    opened=[]
    closed=[]
    class FakeServer:
        server_port=43210
        def __init__(self,address):assert address==("127.0.0.1",0)
        def serve_forever(self):raise KeyboardInterrupt
        def server_close(self):closed.append(True)
    monkeypatch.setattr(app,"EuchreServer",FakeServer)
    monkeypatch.setattr(webbrowser,"open",lambda url:opened.append(url))
    monkeypatch.setattr(sys,"argv",["app.py","--port","0","--open"])
    app.main()
    assert opened==["http://127.0.0.1:43210"]
    assert "http://127.0.0.1:43210" in capsys.readouterr().out
    assert closed==[True]


@pytest.mark.parametrize("mode", ["play", "watch"])
def test_opponent_strategy_is_explicit_and_respects_observation_privacy(server, mode):
    from app import DEFAULT_STRATEGY, STRATEGIES
    url,httpd=server
    assert DEFAULT_STRATEGY in STRATEGIES
    status,new=post(url,"/api/new",{"mode":mode,"strategy":"opponent","strength":"fast","seed":62100})
    assert status==200 and new["state"]["strategy"]=="opponent"
    sid,s=new["session"],new["state"]
    assert isinstance(httpd.sessions[sid].bot,STRATEGIES["opponent"])
    httpd.sessions[sid].bot.samples=2
    for _ in range(3):
        if s["human_turn"]:break
        status,s=post(url,"/api/step",{"session":sid,"revision":s["revision"]})
        assert status==200,s
        if mode=="play":
            assert all(c is None for seat in (1,2,3) for c in s["hands"][seat])
            assert not s["decision"]["estimates"]
        else:
            assert s["decision"]["estimates"]
