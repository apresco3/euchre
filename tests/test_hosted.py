"""Hosting contracts: cold starts, privacy, integrity and complete games."""

import json
import time

import pytest
from cryptography.fernet import Fernet

from app import Session
from hosted import Checkpoints, dispatch, encode


def test_checkpoint_preserves_every_game_field_and_both_rngs():
    cp = Checkpoints(Fernet.generate_key())
    table = Session("watch", "fast", 920)
    for _ in range(18):
        decision = table.bot.decide(table.game.observe())
        table.advance(decision.action, decision)
    restored = cp.open("table", cp.seal("table", table))
    assert restored.view() == table.view()
    from dataclasses import fields
    for field in fields(table.game):
        if field.name != "rng":
            assert getattr(restored.game, field.name) == getattr(table.game, field.name)
    assert restored.game.rng.getstate() == table.game.rng.getstate()
    assert restored.bot.rng.getstate() == table.bot.rng.getstate()


@pytest.mark.parametrize("mode", ["play", "watch"])
@pytest.mark.parametrize("strategy", ["validated", "equity", "opponent"])
def test_complete_match_across_fresh_instances(monkeypatch, mode, strategy):
    monkeypatch.setitem(__import__("app").STRENGTHS, "fast", 2)
    key = Fernet.generate_key()
    status, result = dispatch("new", {"mode": mode, "strength": "fast", "strategy": strategy, "seed": 912}, Checkpoints(key))
    assert status == 200
    sid, state = result["session"], result["state"]
    max_token = 0
    for _ in range(1500):
        max_token = max(max_token, len(state["checkpoint"]))
        if mode == "play":
            assert state["seed"] is None
            assert all(card is None for seat in [1, 2, 3] for card in state["hands"][seat])
            if state["decision"]:
                assert state["decision"]["estimates"] == []
        # Model an actual cold start: no Python session object is carried forward.
        status, recovered = dispatch("state", {"session": sid, "checkpoint": state["checkpoint"]}, Checkpoints(key))
        assert status == 200
        assert {k: v for k, v in recovered.items() if k != "checkpoint"} == {k: v for k, v in state.items() if k != "checkpoint"}
        if state["phase"] == "game_over":
            break
        human = mode == "play" and (state["human_turn"] or state["phase"] == "hand_over")
        data = {"session": sid, "checkpoint": state["checkpoint"], "revision": state["revision"]}
        if human:
            data["action"] = state["actions"][0]["key"]
        status, state = dispatch("action" if human else "step", data, Checkpoints(key))
        assert status == 200, state
    else:
        pytest.fail("Hosted match failed to finish")
    assert max(state["scores"]) >= 10
    assert state["hand_number"] > 1
    assert max_token < 30000


def test_encryption_integrity_expiry_and_session_binding():
    key = Fernet.generate_key()
    cp = Checkpoints(key)
    table = Session("play", "fast", 24)
    token = cp.seal("one", table)
    assert b"hands" not in __import__("base64").urlsafe_b64decode(token)
    other = Checkpoints(Fernet.generate_key())
    for codec, sid, value in [(cp, "two", token), (other, "one", token), (cp, "one", token[:-4]+"AAAA")]:
        with pytest.raises(ValueError, match="expired"):
            codec.open(sid, value)
    stale = cp.cipher.encrypt_at_time(b"unused", int(time.time()) - 8 * 86400).decode()
    with pytest.raises(ValueError, match="expired"):
        cp.open("one", stale)
    with pytest.raises(RuntimeError, match="not configured"):
        Checkpoints(None)


def test_hosted_permissions_revision_and_invalid_input():
    cp = Checkpoints(Fernet.generate_key())
    _, result = dispatch("new", {"mode": "play", "seed": 3}, cp)
    sid, state = result["session"], result["state"]
    base = {"session": sid, "checkpoint": state["checkpoint"], "revision": 0}
    assert dispatch("action", {**base, "action": "pass"}, cp)[0] == 400
    assert dispatch("step", {**base, "revision": 100}, cp)[0] == 409
    assert dispatch("state", {**base, "mode": "watch"}, cp)[1]["mode"] == "play"
    for data in [[], None, {"mode": "bad"}, {"strategy": "optimal"}, {"seed": -1}]:
        assert dispatch("new", data, cp)[0] == 400
    assert dispatch("state", {"session": sid}, cp)[0] == 400


@pytest.mark.parametrize("strategy", ["validated", "opponent"])
def test_recovered_bot_continues_identically(monkeypatch, strategy):
    monkeypatch.setitem(__import__("app").STRENGTHS, "fast", 2)
    cp = Checkpoints(Fernet.generate_key())
    original = Session("watch", "fast", 739, strategy)
    restored = cp.open("same", cp.seal("same", original))
    assert restored.game.rng.getstate() == original.game.rng.getstate()
    assert restored.bot.rng.getstate() == original.bot.rng.getstate()
    for _ in range(60):
        for table in (original, restored):
            if table.game.phase == "game_over":
                break
            decision = table.bot.decide(table.game.observe())
            table.advance(decision.action, decision)
        left, right = original.view(), restored.view()
        if left["decision"]:
            left["decision"].pop("seconds")
            right["decision"].pop("seconds")
        assert left == right
        assert json.dumps(encode(original.game.rng.getstate())) == json.dumps(encode(restored.game.rng.getstate()))


def test_function_http_contract(monkeypatch):
    import threading
    from http.client import HTTPConnection
    from http.server import ThreadingHTTPServer
    from api.index import handler

    monkeypatch.setenv("EUCHRE_SESSION_KEY", Fernet.generate_key().decode())
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def request(path, data, headers=None, method="POST"):
        connection = HTTPConnection(*server.server_address)
        connection.request(method, path, json.dumps(data), headers=headers or {"Content-Type": "application/json"})
        response = connection.getresponse()
        result = response.status, dict(response.headers), json.loads(response.read())
        connection.close()
        return result

    try:
        status, headers, result = request("/api/index?route=new", {"mode": "play"})
        assert status == 200
        assert headers["Cache-Control"] == "no-store"
        saved = {"session": result["session"], "checkpoint": result["state"]["checkpoint"]}
        assert request("/api/index?route=state", saved)[0] == 200
        assert request("/api/new", {}, method="GET")[0] == 405
        assert request("/api/new", {}, {"Content-Type": "text/plain"})[0] == 415
        assert request("/api/new", {}, {"Content-Type": "application/json", "Origin": "https://unrelated.example"})[0] == 403
        assert request("/api/new", {"large": "x" * 65536})[0] == 400
        assert request("/api/no-such-route", {})[0] == 404
        monkeypatch.delenv("EUCHRE_SESSION_KEY")
        status, _, result = request("/api/new", {})
        assert status == 503
        assert "EUCHRE_SESSION_KEY" not in result["error"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
