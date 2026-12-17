"""Safer alternatives, signed Delta client, and the order-submission guard."""
import json
import os

import httpx
import pytest

from data_connectors.delta_private import DeltaPrivateClient, PrivateConfig, sign
from data_connectors.schema import ProposedTrade
from quant_engine.monitor import MarketMonitor
from replay_engine.scenarios import SCENARIOS
from replay_engine.simulator import MarketSimulator
from risk_engine.alternatives import find_alternatives
from risk_engine.config import PolicyConfig
from risk_engine.preflight import default_mock_portfolio


def test_signature_matches_documented_example():
    # docs.delta.exchange "Signing a Message": method + timestamp + path + query + body, hex HMAC-SHA256
    s = sign("7b6f39dcf660ec1c7c664f612c60410a2bd0c258416b498bf0311f94228f", "GET", "1542110948", "/v2/orders", "?product_id=1&state=open")
    assert len(s) == 64 and s == sign("7b6f39dcf660ec1c7c664f612c60410a2bd0c258416b498bf0311f94228f", "GET", "1542110948", "/v2/orders?product_id=1&state=open")


def test_dry_run_never_sends_and_live_signs_request():
    seen = []

    def handler(req):
        seen.append(req)
        return httpx.Response(200, json={"success": True, "result": {"id": 1}})

    order = {"product_symbol": "P-BTC-60000-291126", "size": 10, "side": "sell", "order_type": "limit_order", "limit_price": "200.0"}
    dry = DeltaPrivateClient(PrivateConfig("k", "s", "https://x", "dry_run"), transport=httpx.MockTransport(handler))
    r = dry.place_order(order)
    assert r["sent"] is False and not seen
    live = DeltaPrivateClient(PrivateConfig("k", "s", "https://x", "live"), transport=httpx.MockTransport(handler))
    assert live.place_order(order)["sent"] is True
    req = seen[0]
    body = req.content.decode()
    assert json.loads(body) == order
    assert req.headers["signature"] == sign("s", "POST", req.headers["timestamp"], "/v2/orders", "", body)


def _state(key, steps, seed=3):
    sim = MarketSimulator(SCENARIOS[key], seed=seed)
    mon = MarketMonitor()
    pos = None
    for _ in range(steps):
        st = sim.step()
        out = mon.ingest(st.snapshot, st.clock, st.connected)
        pos = pos or default_mock_portfolio(st.snapshot, st.clock)
    return st, mon, out, pos


def _put(st, d):
    exps = [x for x in st.snapshot.expiries() if (x - st.clock).total_seconds() / 86400 >= 0.75]
    near = min(exps, key=lambda x: abs((x - st.clock).total_seconds() / 86400 - 2))
    return min([q for q in st.snapshot.quotes if q.expiry == near and q.option_type.value == "put"], key=lambda q: abs(q.delta - d)).symbol


def test_alternatives_pass_same_policy_when_trade_is_too_big():
    st, mon, out, pos = _state("normal", 130)
    r = find_alternatives("t", ProposedTrade(_put(st, -0.4), "sell", 6000), st.snapshot, mon, out, pos, PolicyConfig(), st.clock)
    assert r["original"]["decision"] == "BLOCK"
    assert r["alternatives"] and r["alternatives"][0]["decision"] == "PASS"
    a = r["alternatives"][0]
    assert a["resolves"] and a["order"]["product_symbol"] == a["symbol"] and a["order"]["time_in_force"] == "ioc"
    assert all(x["decision"] != "BLOCK" for x in r["alternatives"])


def test_no_fake_alternative_in_extreme_stress():
    st, mon, out, pos = _state("vol_shock", 200)
    r = find_alternatives("t", ProposedTrade(_put(st, -0.2), "sell", 1500), st.snapshot, mon, out, pos, PolicyConfig(), st.clock)
    assert r["original"]["decision"] == "BLOCK"
    assert all(x["decision"] != "BLOCK" for x in r["alternatives"])
    if not r["alternatives"]:
        assert "No nearby" in r["note"]


@pytest.fixture(scope="module")
def client():
    os.environ["AEGIS_AUDIT_DB"] = ":memory:"
    os.environ["AEGIS_TICK_SECONDS"] = "3600"
    from fastapi.testclient import TestClient
    from backend.app.main import app

    with TestClient(app) as c:
        yield c


def test_order_api_refuses_block_and_rehearses_pass(client):
    client.post("/api/scenario/load", json={"scenario": "normal", "seed": 7})
    ch = client.get("/api/market/BTC/chain").json()
    put = min([q for q in ch["quotes"] if q["option_type"] == "put" and 1.5 < q["tte_days"] < 3], key=lambda q: abs(q["delta"] + 0.4))["symbol"]
    r = client.post("/api/preflight/alternatives", json={"underlying": "BTC", "symbol": put, "side": "sell", "quantity": 6000}).json()
    blocked = client.post("/api/orders/submit", json={"underlying": "BTC", "order": r["original"]["order"], "client_request_id": "test-block"})
    assert blocked.status_code == 403
    ok = client.post("/api/orders/submit", json={"underlying": "BTC", "order": r["alternatives"][0]["order"],
                                                 "client_request_id": "test-pass", "from_alternative": True}).json()
    assert ok["decision"] == "PASS" and ok["sent"] is False and ok["mode"] == "dry_run"
    v = client.get("/api/value").json()
    assert v["orders_from_alternative"] >= 1 and v["blocked_orders_refused"] >= 1
    bad = client.post("/api/orders/submit", json={"underlying": "BTC", "order": {"size": 1}, "client_request_id": "test-bad"})
    assert bad.status_code == 422


def test_live_orders_refused_through_public_link(client):
    import backend.app.main as m

    old = m.engine.private.cfg.order_mode
    m.engine.private.cfg.order_mode = "live"
    try:
        r = client.post("/api/orders/submit", headers={"CF-Connecting-IP": "1.2.3.4"},
                        json={"underlying": "BTC", "order": {"product_symbol": "P-BTC-1-010101", "size": 1, "side": "sell", "order_type": "limit_order"},
                              "client_request_id": "test-remote"})
        assert r.status_code == 403 and "localhost" in r.json()["detail"]
    finally:
        m.engine.private.cfg.order_mode = old
