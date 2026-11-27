"""Scenario determinism, monitor behaviour, audit chain and end-to-end API journey."""
import json
import os

import pytest

from backend.app.audit import AuditLog
from quant_engine.monitor import MarketMonitor
from replay_engine.scenarios import INJECTABLE, SCENARIOS, active_effects, randomized
from replay_engine.simulator import MarketSimulator


def _run(key, seed, n):
    sim = MarketSimulator(SCENARIOS[key], seed=seed)
    return [sim.step() for _ in range(n)]


def test_simulator_is_deterministic_and_seed_sensitive():
    a, b, c = _run("vol_shock", 5, 30), _run("vol_shock", 5, 30), _run("vol_shock", 6, 30)
    sa = [(x.snapshot.spot, x.snapshot.quotes[3].mark_iv, x.snapshot.quotes[3].best_bid) for x in a]
    assert sa == [(x.snapshot.spot, x.snapshot.quotes[3].mark_iv, x.snapshot.quotes[3].best_bid) for x in b]
    assert sa != [(x.snapshot.spot, x.snapshot.quotes[3].mark_iv, x.snapshot.quotes[3].best_bid) for x in c]
    assert all(q.source.value == "SIMULATED" for q in a[0].snapshot.quotes)


def test_scenario_truth_windows_and_effects():
    spec = SCENARIOS["liquidity_vacuum"]
    lo, hi = spec.events[0].window
    assert active_effects(spec, lo - 1).get("spread_mult", 1.0) == 1.0
    assert active_effects(spec, lo + 10)["spread_mult"] > 4 and "liquidity_vacuum" in active_effects(spec, lo + 10)["labels"]
    r = randomized(spec, 3)
    assert r.events[0].onset != spec.events[0].onset or r.events[0].magnitude != spec.events[0].magnitude
    assert randomized(spec, 3) == r  # seeded


def test_stale_feed_scenario_freezes_timestamps_and_monitor_fails_closed():
    sim = MarketSimulator(SCENARIOS["stale_feed"], seed=2)
    mon = MarketMonitor(warmup=120)
    states = {}
    for _ in range(240):
        s = sim.step()
        o = mon.ingest(s.snapshot, s.clock, s.connected)
        states[s.step] = (o.state.state.value, o.data_age_s, s.connected)
    assert states[150][0] == "CALM"
    assert states[230][0] == "UNKNOWN_OR_STALE_DATA" and states[230][1] > 15
    assert any(not c for _, _, c in states.values())  # the disconnect phase occurred


def test_injected_shock_is_detected_quickly():
    sim = MarketSimulator(SCENARIOS["normal"], seed=4)
    mon = MarketMonitor(warmup=120)
    for _ in range(130):
        s = sim.step()
        mon.ingest(s.snapshot, s.clock, s.connected)
    sim.inject(INJECTABLE["vol_shock"])
    first = None
    for i in range(30):
        s = sim.step()
        o = mon.ingest(s.snapshot, s.clock, s.connected)
        if o.state.state.value != "CALM":
            first = i
            break
    assert first is not None and first <= 5


def test_audit_chain_detects_tampering_and_is_idempotent(tmp_path):
    log = AuditLog(tmp_path / "a.db")
    r1, c1 = log.append("DECISION", "PASS x", {"v": 1}, key="k1")
    r1b, c1b = log.append("DECISION", "PASS x", {"v": 999}, key="k1")
    assert c1 and not c1b and r1b["id"] == r1["id"] and r1b["payload"] == {"v": 1}
    log.append("EVENT", "e", {"x": 2})
    assert log.verify_chain()["valid"]
    with log.engine.begin() as conn:
        conn.exec_driver_sql("UPDATE audit SET payload='{\"v\": 2}' WHERE id=1")
    v = log.verify_chain()
    assert not v["valid"] and v["broken_at"] == 1


# ------------------------------------------------------------------ end-to-end API
@pytest.fixture(scope="module")
def client():
    os.environ["AEGIS_AUDIT_DB"] = ":memory:"
    os.environ["AEGIS_TICK_SECONDS"] = "3600"
    from fastapi.testclient import TestClient
    from backend.app.main import app

    with TestClient(app) as c:
        yield c


def _demo_put(client):
    ch = client.get("/api/market/BTC/chain").json()
    puts = [q for q in ch["quotes"] if q["option_type"] == "put" and 1.5 < q["tte_days"] < 3]
    return min(puts, key=lambda q: abs(q["delta"] + 0.2))["symbol"]


def test_full_user_journey_pass_shock_block_audit(client):
    assert client.post("/api/scenario/load", json={"scenario": "normal", "seed": 7}).status_code == 200
    st = client.get("/api/status").json()
    assert st["mode"] == "DEMO" and st["data_label"] == "SIMULATED"
    sym = _demo_put(client)
    surf = client.get("/api/market/BTC/surface").json()
    assert sum(s["method"] == "svi" for s in surf["smiles"]) >= 3
    before = client.post("/api/preflight", json={"underlying": "BTC", "symbol": sym, "side": "sell", "quantity": 1500,
                                                 "client_request_id": "journey-1"}).json()
    assert before["decision"] == "PASS"
    replay = client.post("/api/preflight", json={"underlying": "BTC", "symbol": sym, "side": "sell", "quantity": 1500,
                                                 "client_request_id": "journey-1"}).json()
    assert replay["idempotent_replay"] and replay["audit_id"] == before["audit_id"]
    assert client.post("/api/scenario/inject", json={"kind": "vol_shock", "underlying": "BTC", "event_id": "j-shock"}).json()["applied"]
    assert not client.post("/api/scenario/inject", json={"kind": "vol_shock", "underlying": "BTC", "event_id": "j-shock"}).json()["applied"]
    client.post("/api/scenario/step", json={"n": 18})
    after = client.post("/api/preflight", json={"underlying": "BTC", "symbol": sym, "side": "sell", "quantity": 1500}).json()
    assert after["decision"] == "BLOCK" and after["risk_score"] > before["risk_score"]
    assert after["explanation"]["what_changed"] and after["explanation"]["thresholds_crossed"]
    v = client.post(f"/api/audit/{after['audit_id']}/verify").json()
    assert v["reproduced"] and v["chain"]["valid"]
    assert client.post(f"/api/audit/{after['audit_id']}/approval", json={"operator": "j", "action": "APPROVE"}).status_code == 403
    assert client.post(f"/api/audit/{after['audit_id']}/approval", json={"operator": "j", "action": "ACKNOWLEDGE"}).status_code == 200
    rec = client.get(f"/api/audit/{after['audit_id']}").json()
    assert rec["payload"]["inputs"]["symbol"] == sym and rec["approvals"]


def test_api_validation_and_errors(client):
    assert client.post("/api/preflight", json={"underlying": "BTC", "symbol": "C-BTC-1-010101", "side": "buy", "quantity": 1}).status_code == 404
    assert client.post("/api/preflight", json={"underlying": "BTC", "symbol": "XYZ", "side": "buy", "quantity": 1}).status_code == 422
    assert client.post("/api/preflight", json={"underlying": "BTC", "symbol": "C-BTC-1-010101", "side": "hold", "quantity": 1}).status_code == 422
    assert client.post("/api/scenario/load", json={"scenario": "nope"}).status_code == 404
    bad = client.get("/api/policy").json()["policy"] | {"review_score": 90, "block_score": 50}
    assert client.put("/api/policy", json={"operator": "x", "policy": bad}).status_code == 422


def test_pause_forces_review_and_is_audited(client):
    client.post("/api/scenario/load", json={"scenario": "normal", "seed": 7})
    sym = _demo_put(client)
    client.post("/api/control/pause", json={"operator": "t", "reason": "test"})
    r = client.post("/api/preflight", json={"underlying": "BTC", "symbol": sym, "side": "sell", "quantity": 1500}).json()
    client.post("/api/control/resume", json={"operator": "t"})
    assert r["decision"] == "REVIEW" and any(x["id"] == "R10" and x["triggered"] for x in r["rules"])
    events = client.get("/api/audit?kind=EVENT").json()["records"]
    assert any("PAUSED" in e["summary"] for e in events)


def test_stress_portfolio_liquidity_endpoints(client):
    sym = _demo_put(client)
    s = client.post("/api/stress", json={"underlying": "BTC", "symbol": sym, "side": "sell", "quantity": 1500}).json()
    assert len(s["pre"]["cells"]) == 25 and s["post"] is not None
    p = client.get("/api/portfolio/BTC").json()
    assert "SIMULATED" in p["label"] and p["positions"]
    lq = client.get(f"/api/market/BTC/liquidity?symbol={sym}").json()
    assert lq["book"] and lq["fills"] and lq["symbol"] == sym
    eth = client.get("/api/market/ETH/surface").json()
    assert eth["underlying"] == "ETH"
