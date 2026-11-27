"""Reproducible evaluation: A) unmonitored vs B) static thresholds vs C) AEGIS adaptive.

    python -m replay_engine.evaluate [--seeds 8] [--out docs/validation_results.json]

ALL RESULTS ARE SIMULATED. The market generator is seeded and calibrated to a
real Delta snapshot, but the same team wrote the scenarios and the detectors, so
these numbers demonstrate internal consistency and relative behaviour of the
three monitors - not performance on Delta's live market.

Design
  * Background regime per run is drawn from the four realised-vol regimes the GMM
    found in REAL Delta BTCUSD data (median RV 12 / 28 / 50 / 95 %), with IV level,
    spread level and depth level varying accordingly. This is what makes fixed
    thresholds hard in practice.
  * Event onset (steps 150-230) and magnitude (x0.6-1.4) are randomised per seed.
  * B's thresholds are calibrated on separate calibration seeds (no test leakage):
    99.5th percentile of each feature over pooled NORMAL runs across all regimes.
  * B and C use the same deterministic Greek limits and stale-data rule, so the
    comparison isolates market-condition monitoring.
  * A simulated premium-selling trader proposes "sell 1500 x ~20-delta 2-day
    option" every 10 steps after warm-up; executed trades fill by walking the
    book and are closed 30 steps later by walking the book again.
"""
from __future__ import annotations

import argparse
import json
import math
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from data_connectors.schema import Position, ProposedTrade
from quant_engine.liquidity import simulate_market_fill
from quant_engine.monitor import MarketMonitor
from risk_engine.config import PolicyConfig
from risk_engine.policy import decide
from risk_engine.preflight import default_mock_portfolio, gather_inputs
from .scenarios import SCENARIOS, randomized
from .simulator import MarketSimulator

ROOT = Path(__file__).resolve().parents[1]
REAL_REGIMES_RV = [0.124, 0.276, 0.499, 0.947]  # medians from the HISTORICAL GMM (docs/RESEARCH.md)
TRADE_EVERY = 10
HOLD_STEPS = 30
TRADE_QTY = 1500
STATIC_FEATURES = {"rv": "high", "atm_iv": "high", "spread": "high", "depth": "low", "surface_resid": "high",
                   "d_atm_iv": "abs", "d_rr25": "abs"}


def regime_params(seed: int) -> dict:
    rng = np.random.default_rng(50_000 + seed)
    rv = REAL_REGIMES_RV[int(rng.integers(0, 4))]
    return {
        "base_rv": rv,
        "iv_level_pts": (rv - 0.42) * 30 + rng.normal(0, 2),
        "spread_level": float(np.clip(0.8 + rv * 0.8 + rng.normal(0, 0.1), 0.6, 2.0)),
        "depth_level": float(np.clip(1.2 - rv * 0.5 + rng.normal(0, 0.1), 0.4, 1.4)),
    }


def pick_trade(snap, clock, k: int) -> ProposedTrade | None:
    exps = [e for e in snap.expiries() if (e - clock).total_seconds() / 86400 >= 0.75]
    if not exps:
        return None
    near = min(exps, key=lambda e: abs((e - clock).total_seconds() / 86400 - 2))
    typ, target = ("put", -0.2) if k % 2 == 0 else ("call", 0.2)
    c = [q for q in snap.quotes if q.expiry == near and q.option_type.value == typ and q.delta is not None]
    if not c:
        return None
    return ProposedTrade(min(c, key=lambda q: abs(q.delta - target)).symbol, "sell", TRADE_QTY)


def static_alarm(feats: dict, th: dict, data_age, connected, stale_s: float) -> bool:
    if not connected or data_age is None or data_age > stale_s:
        return True
    for f, mode in STATIC_FEATURES.items():
        v = feats.get(f)
        if v is None or f not in th:
            continue
        if mode == "high" and v > th[f]:
            return True
        if mode == "low" and v < th[f]:
            return True
        if mode == "abs" and abs(v) > th[f]:
            return True
    return False


@dataclass
class RunResult:
    scenario: str
    seed: int
    regime_rv: float
    windows: list
    alarms: dict  # system -> list[bool] per step (post-warmup)
    steps: list
    trades: list


def run_one(key: str, seed: int, static_th: dict | None, cfg: PolicyConfig) -> RunResult:
    spec = randomized(SCENARIOS[key], seed)
    rp = regime_params(seed)
    sim = MarketSimulator(spec, seed=seed, **rp)
    mon = MarketMonitor("BTC", warmup=spec.warmup)
    positions = None
    alarms = {"A_unmonitored": [], "B_static": [], "C_aegis": []}
    steps, trades, pending = [], [], []
    hist_snaps = {}
    k = 0
    for i in range(spec.total_steps):
        st = sim.step()
        out = mon.ingest(st.snapshot, st.clock, st.connected)
        if positions is None:
            positions = default_mock_portfolio(st.snapshot, st.clock)
        hist_snaps[st.step] = st
        if st.step <= spec.warmup:
            continue
        b_alarm = static_alarm(out.features, static_th or {}, out.data_age_s, st.connected, cfg.stale_after_seconds) if static_th else False
        c_alarm = out.state.state.value != "CALM"
        alarms["A_unmonitored"].append(False)
        alarms["B_static"].append(b_alarm)
        alarms["C_aegis"].append(c_alarm)
        steps.append(st.step)
        # close trades whose holding period has ended (book walk to buy back)
        for t in [p for p in pending if p["close_step"] == st.step]:
            pending.remove(t)
            snap = st.snapshot
            book = snap.books.get(t["symbol"])
            q = next((x for x in snap.quotes if x.symbol == t["symbol"]), None)
            t["pnl_usd"] = None
            if t["entry_vwap"] is None:
                t["not_executable"] = True  # entry larger than visible depth: never filled
            elif book is None or q is None:
                t["exit_unfillable"] = True
            else:
                fe = simulate_market_fill(book, "buy", TRADE_QTY, 0.001, q.mark_price)
                if fe.fully_filled and fe.vwap:
                    t["pnl_usd"] = (t["entry_vwap"] - fe.vwap) * TRADE_QTY * 0.001
                    t["exit_vwap"] = fe.vwap
                else:  # we never invent an exit price beyond visible depth
                    t["exit_unfillable"] = True
            trades.append(t)
        if st.step % TRADE_EVERY == 0 and st.step + HOLD_STEPS < spec.total_steps:
            tr = pick_trade(st.snapshot, st.clock, k)
            k += 1
            if tr is None:
                continue
            inp = gather_inputs(f"eval-{key}-{seed}-{st.step}", tr, st.snapshot, mon, out, positions, cfg, st.clock)
            a = decide(inp, cfg)
            fill = inp.liquidity.fill
            greek_rules = any(r.triggered and r.id.startswith(("R3", "R4")) for r in a.rules)
            stale_rule = any(r.triggered and r.id == "R1" for r in a.rules)
            # "realised" execution cost one step later (5 s latency) vs estimate now
            nxt = None
            in_window = any(lo <= st.step < hi for _, lo, hi in spec.truth_windows())
            trades_entry = {
                "step": st.step, "symbol": tr.symbol, "in_event_window": in_window,
                "aegis": a.decision, "aegis_score": a.risk_score,
                "static_allows": (not b_alarm) and not greek_rules and not stale_rule,
                "aegis_greek_violation": greek_rules,
                "entry_vwap": fill.get("vwap"), "est_slip_volpts": fill.get("slippage_vs_mid_volpts"),
                "mark": inp.contract.mark, "vega": inp.contract.vega, "close_step": st.step + HOLD_STEPS,
                "fully_filled": fill.get("fully_filled"),
            }
            if fill.get("vwap") is None or not fill.get("fully_filled"):
                trades_entry["entry_vwap"] = None
            pending.append(trades_entry)
    # attach realised (t+1) execution prices for cost-estimation accuracy
    for t in trades:
        st1 = hist_snaps.get(t["step"] + 1)
        if st1 and t.get("vega"):
            book = st1.snapshot.books.get(t["symbol"])
            q = next((x for x in st1.snapshot.quotes if x.symbol == t["symbol"]), None)
            if book is not None and q is not None:
                fe = simulate_market_fill(book, "sell", TRADE_QTY, 0.001, q.mark_price, vega=q.vega)
                if fe.vwap and t.get("entry_vwap") and t.get("mark"):
                    # error of predicting the t+1 execution price, in vol points
                    t["aegis_cost_err_volpts"] = abs(t["entry_vwap"] - fe.vwap) / t["vega"]
                    t["mark_cost_err_volpts"] = abs(t["mark"] - fe.vwap) / t["vega"]
    return RunResult(key, seed, rp["base_rv"], spec.truth_windows(), alarms, steps, trades)


def calibrate_static(cfg: PolicyConfig, seeds=range(900, 908)) -> dict:
    vals = {f: [] for f in STATIC_FEATURES}
    for s in seeds:
        spec = SCENARIOS["normal"]
        sim = MarketSimulator(spec, seed=s, **regime_params(s))
        mon = MarketMonitor("BTC", warmup=spec.warmup)
        for i in range(spec.total_steps):
            st = sim.step()
            out = mon.ingest(st.snapshot, st.clock, st.connected)
            if st.step > 60:
                for f in STATIC_FEATURES:
                    v = out.features.get(f)
                    if v is not None:
                        vals[f].append(v)
    th = {}
    for f, mode in STATIC_FEATURES.items():
        a = np.array(vals[f])
        if not len(a):
            continue
        th[f] = float(np.percentile(a, 0.5)) if mode == "low" else float(np.percentile(np.abs(a) if mode == "abs" else a, 99.5))
    return th


SETTLE_STEPS = 60  # realised-vol lookback: the jump is still inside the RV window after an event ends


def detection_metrics(runs: list[RunResult], system: str) -> dict:
    tp = fp = fn = tn = 0
    fp_s = tn_s = 0
    events = detected = 0
    latencies = []
    for r in runs:
        al = r.alarms[system]
        truth = [any(lo <= s < hi for _, lo, hi in r.windows) for s in r.steps]
        settle = [any(hi <= s < hi + SETTLE_STEPS for _, lo, hi in r.windows) for s in r.steps]
        for a, t, z in zip(al, truth, settle):
            tp += a and t
            fp += a and not t
            fn += (not a) and t
            tn += (not a) and (not t)
            if not t and not z:
                fp_s += a
                tn_s += not a
        for _, lo, hi in r.windows:
            events += 1
            hits = [s for s, a in zip(r.steps, al) if a and lo <= s < hi]
            if hits:
                detected += 1
                latencies.append(hits[0] - lo)
    return {
        "step_precision": tp / (tp + fp) if tp + fp else None,
        "step_recall": tp / (tp + fn) if tp + fn else None,
        "false_positive_rate": fp / (fp + tn) if fp + tn else None,
        "false_positive_rate_excl_settle": fp_s / (fp_s + tn_s) if fp_s + tn_s else None,
        "event_recall": detected / events if events else None,
        "events": events,
        "median_latency_steps": float(np.median(latencies)) if latencies else None,
        "p90_latency_steps": float(np.percentile(latencies, 90)) if latencies else None,
        "alarm_steps": tp + fp,
    }


def trading_metrics(runs: list[RunResult]) -> dict:
    out = {}
    allt = [t for r in runs for t in r.trades if t.get("pnl_usd") is not None and t.get("entry_vwap")]
    rules = {
        "A_unmonitored": lambda t: True,
        "B_static": lambda t: t["static_allows"],
        "C_aegis_pass_only": lambda t: t["aegis"] == "PASS",
        "C_aegis_review_executes": lambda t: t["aegis"] != "BLOCK",
    }
    for name, allow in rules.items():
        ex = [t for t in allt if allow(t)]
        stress = [t["pnl_usd"] for t in ex if t["in_event_window"]]
        calm_skipped = [t for t in allt if not allow(t) and not t["in_event_window"]]
        pnl = [t["pnl_usd"] for t in ex]
        out[name] = {
            "trades_executed": len(ex),
            "total_pnl_usd": float(np.sum(pnl)) if pnl else 0.0,
            "stress_trades": len(stress),
            "stress_pnl_usd": float(np.sum(stress)) if stress else 0.0,
            "stress_cvar5_usd": float(np.mean(sorted(stress)[: max(1, math.ceil(0.05 * len(stress)))])) if stress else None,
            "worst_trade_usd": float(min(pnl)) if pnl else None,
            "missed_calm_trades": len(calm_skipped),
            "missed_calm_profitable": sum(1 for t in calm_skipped if t["pnl_usd"] > 0),
            "forgone_calm_pnl_usd": float(sum(t["pnl_usd"] for t in calm_skipped)),
        }
    err_a = [t["aegis_cost_err_volpts"] for r in runs for t in r.trades if "aegis_cost_err_volpts" in t]
    err_m = [t["mark_cost_err_volpts"] for r in runs for t in r.trades if "mark_cost_err_volpts" in t]
    viol = [t for r in runs for t in r.trades if t.get("aegis_greek_violation")]
    out["execution_cost_estimation"] = {
        "n": len(err_a),
        "book_walk_mae_volpts": float(np.mean(err_a)) if err_a else None,
        "mark_as_price_mae_volpts": float(np.mean(err_m)) if err_m else None,
        "note": "error predicting the executable sell VWAP 5 s later; 'mark' assumes the mark price is executable",
    }
    every = [t for r in runs for t in r.trades]
    out["execution_feasibility"] = {
        "proposed": len(every),
        "entry_not_executable": sum(1 for t in every if t.get("not_executable")),
        "exit_not_fillable_in_visible_depth": sum(1 for t in every if t.get("exit_unfillable")),
        "exit_unfillable_by_system": {
            "A_unmonitored": sum(1 for t in every if t.get("exit_unfillable")),
            "B_static": sum(1 for t in every if t.get("exit_unfillable") and t["static_allows"]),
            "C_aegis_pass_only": sum(1 for t in every if t.get("exit_unfillable") and t["aegis"] == "PASS"),
        },
    }
    out["greek_limit_violations"] = {
        "proposed_trades_violating_limits": len(viol),
        "blocked_by_C": sum(1 for t in viol if t["aegis"] == "BLOCK"),
        "blocked_by_B": sum(1 for t in viol if not t["static_allows"]),
        "blocked_by_A": 0,
    }
    return out


def main(n_seeds: int = 8, out_path: str = "docs/validation_results.json") -> dict:
    t0 = time.time()
    cfg = PolicyConfig()
    static_th = calibrate_static(cfg)
    runs: list[RunResult] = []
    for key in SCENARIOS:
        for s in range(1, n_seeds + 1):
            runs.append(run_one(key, s, static_th, cfg))
            print(f"  {key:18s} seed {s} regime_rv {runs[-1].regime_rv:.2f} ({time.time() - t0:.0f}s)", flush=True)
    systems = ["A_unmonitored", "B_static", "C_aegis"]
    per_scenario = {}
    for key in SCENARIOS:
        rr = [r for r in runs if r.scenario == key]
        per_scenario[key] = {sname: detection_metrics(rr, sname) for sname in systems}
    by_regime = {}
    for rv in REAL_REGIMES_RV:
        rr = [r for r in runs if r.regime_rv == rv]
        if rr:
            by_regime[f"{rv:.3f}"] = {sname: detection_metrics(rr, sname) for sname in systems} | {"runs": len(rr)}
    result = {
        "label": "SIMULATED - seeded scenarios calibrated to a real Delta snapshot; not exchange performance",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "runtime_s": round(time.time() - t0, 1),
        "design": {
            "seeds_per_scenario": n_seeds, "steps_per_run": 360, "seconds_per_step": 5, "warmup_steps": 120,
            "static_thresholds": static_th, "static_calibration_seeds": "900-907 (normal scenario, disjoint from test seeds)",
            "background_regimes_rv": REAL_REGIMES_RV, "trade_every_steps": TRADE_EVERY, "hold_steps": HOLD_STEPS,
            "trade": f"sell {TRADE_QTY} contracts (1.5 BTC) of ~20-delta ~2-day put/call, alternating",
            "policy_version": cfg.version_hash(),
        },
        "overall": {sname: detection_metrics([r for r in runs if r.scenario != "normal"] + [r for r in runs if r.scenario == "normal"], sname) for sname in systems},
        "market_anomaly_scenarios": {sname: detection_metrics([r for r in runs if r.scenario not in ("greeks_breach",)], sname) for sname in systems},
        "market_anomaly_note": "vol_shock, liquidity_vacuum, skew_dislocation, stale_feed + normal (false alarms). greeks_breach is a "
                               "portfolio-limit scenario (a +3.5% spot trend); it is evaluated via greek_limit_violations.",
        "per_scenario": per_scenario,
        "by_background_regime": by_regime,
        "trading": trading_metrics(runs),
    }
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    Path(out_path).write_text(json.dumps(result, indent=2, default=float))
    print(f"wrote {out_path} in {time.time() - t0:.0f}s")
    return result


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=8)
    ap.add_argument("--out", default=str(ROOT / "docs" / "validation_results.json"))
    a = ap.parse_args()
    main(a.seeds, a.out)
