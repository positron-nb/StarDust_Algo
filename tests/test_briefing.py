"""AI briefing: explains a stored decision, never changes it, and rejects ungrounded numbers."""

import os

import pytest

import backend.app.briefing as br


@pytest.fixture(scope="module")
def client():
    os.environ["AEGIS_AUDIT_DB"] = ":memory:"
    os.environ["AEGIS_TICK_SECONDS"] = "3600"
    from fastapi.testclient import TestClient
    from backend.app.main import app

    with TestClient(app) as c:
        yield c


def _decision(client, qty):
    ch = client.get("/api/market/BTC/chain").json()
    puts = sorted([x for x in ch["quotes"] if x["option_type"] == "put"], key=lambda x: x["strike"])
    q = puts[len(puts) // 2 - 2]
    return client.post("/api/preflight", json={"underlying": "BTC", "symbol": q["symbol"], "side": "sell", "quantity": qty}).json()


def test_template_when_no_llm(client, monkeypatch):
    def boom(facts, language):
        raise RuntimeError("Could not resolve authentication method")
    monkeypatch.setattr(br, "_claude", boom)
    monkeypatch.setattr(br, "credentials_present", lambda: True)
    br._cache.clear()
    r = _decision(client, 6000)
    b = client.post(f"/api/audit/{r['audit_id']}/briefing", json={"language": "en"}).json()
    assert b["source"] == "template" and b["decision"] == r["decision"]
    assert r["decision"] in b["summary"] and b["reasons"] and b["next_step"]


def test_grounded_claude_text_accepted(client, monkeypatch):
    r = _decision(client, 6000)
    score = round(r["risk_score"])

    def fake(facts, language):
        assert facts["decision"] == r["decision"]
        return {"summary": f"AEGIS says {facts['decision']} with risk indicator {score}.",
                "reasons": ["Delta after the trade is over its limit."], "next_step": "Use a smaller size.", "model": "claude-opus-5-5"}
    monkeypatch.setattr(br, "_claude", fake)
    monkeypatch.setattr(br, "credentials_present", lambda: True)
    br._cache.clear()
    b = client.post(f"/api/audit/{r['audit_id']}/briefing", json={"language": "en"}).json()
    assert b["source"] == "claude" and b["grounded"] is True


def test_invented_number_rejected(client, monkeypatch):
    r = _decision(client, 6000)

    def fake(facts, language):
        return {"summary": f"AEGIS says {facts['decision']}.", "reasons": ["You have a 73.4% chance of losing $98,765."],
                "next_step": "Wait.", "model": "claude-opus-5-5"}
    monkeypatch.setattr(br, "_claude", fake)
    monkeypatch.setattr(br, "credentials_present", lambda: True)
    br._cache.clear()
    b = client.post(f"/api/audit/{r['audit_id']}/briefing", json={"language": "en"}).json()
    assert b["source"] == "template" and "grounding" in b["note"]


def test_unknown_decision_404(client):
    assert client.post("/api/audit/999999/briefing", json={}).status_code == 404


def test_no_credentials_is_instant(client, monkeypatch):
    import time

    monkeypatch.setattr(br, "credentials_present", lambda: False)
    br._cache.clear()
    r = _decision(client, 200)
    t = time.perf_counter()
    b = client.post(f"/api/audit/{r['audit_id']}/briefing", json={"language": "en"}).json()
    assert b["source"] == "template" and "credentials" in b["note"] and time.perf_counter() - t < 1.0
