"""Safer-alternative search: when a proposed option trade is REVIEW/BLOCK, find nearby trades
(different strike, expiry or size, same direction and option type) that the SAME policy rates
better, and prepare each as a Delta /v2/orders payload ready for one-click submission.

Every candidate is evaluated by exactly the same gather_inputs() + decide() path as the original
trade, so a suggested alternative is never judged by a looser rule. If nothing passes (e.g. the
whole market is in EXTREME_STRESS), we say so instead of inventing a safe trade.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from data_connectors.schema import ChainSnapshot, OptionQuote, Position, ProposedTrade
from quant_engine.monitor import MarketMonitor, MonitorOutput
from quant_engine.surface import build_surface
from .config import PolicyConfig
from .policy import DECISION_RANK, Assessment, decide
from .preflight import gather_inputs

SIZE_STEPS = (0.75, 0.5, 0.25)
MAX_STRIKE_CANDIDATES = 6
MIN_TTE_DAYS = 0.75


@dataclass
class Candidate:
    trade: ProposedTrade
    change: str
    kind: str  # strike | expiry | size | strike+size


def order_payload(trade: ProposedTrade, assessment: Assessment, fill: dict, client_order_id: str) -> Optional[dict]:
    """Delta /v2/orders body (documented CreateOrderRequest fields). A marketable limit IOC order at the
    worst visible price of the simulated fill, so it can never execute beyond the liquidity AEGIS priced."""
    worst = fill.get("worst_price")
    if not fill.get("fully_filled") or worst is None:
        return None
    size = int(round(trade.quantity))
    if size < 1:
        return None
    return {
        "product_symbol": trade.symbol,
        "size": size,
        "side": trade.side,
        "order_type": "limit_order",
        "limit_price": f"{worst:.1f}",
        "time_in_force": "ioc",
        "client_order_id": client_order_id[:32],
    }


def _delta(q: OptionQuote) -> float:
    return abs(q.delta or 0.0)


def generate_candidates(trade: ProposedTrade, snap: ChainSnapshot, now: datetime) -> list[Candidate]:
    q0 = next(x for x in snap.quotes if x.symbol == trade.symbol)
    d0 = _delta(q0)
    same_type = [q for q in snap.quotes if q.option_type == q0.option_type and q.symbol != q0.symbol
                 and q.delta is not None and q.best_bid and q.best_ask
                 and (q.expiry - now).total_seconds() / 86400 >= MIN_TTE_DAYS]
    out: list[Candidate] = []
    # 1) further-OTM strikes, same expiry (lower |delta| = less gamma/delta risk), also at half size
    strikes = sorted((q for q in same_type if q.expiry == q0.expiry and 0.03 <= _delta(q) < d0),
                     key=lambda q: d0 - _delta(q))[:MAX_STRIKE_CANDIDATES]
    for q in strikes:
        out.append(Candidate(ProposedTrade(q.symbol, trade.side, trade.quantity), f"strike {q0.strike:g} → {q.strike:g} (|Δ| {d0:.2f} → {_delta(q):.2f})", "strike"))
        half = max(1.0, round(trade.quantity * 0.5))
        out.append(Candidate(ProposedTrade(q.symbol, trade.side, half), f"strike {q0.strike:g} → {q.strike:g} and size {trade.quantity:g} → {half:g}", "strike+size"))
    # 2) other expiries, strike chosen to keep a similar delta
    for exp in sorted({q.expiry for q in same_type if q.expiry != q0.expiry}):
        cands = [q for q in same_type if q.expiry == exp]
        if cands:
            q = min(cands, key=lambda x: abs(_delta(x) - d0))
            if abs(_delta(q) - d0) <= 0.1:
                out.append(Candidate(ProposedTrade(q.symbol, trade.side, trade.quantity),
                                     f"expiry {q0.expiry:%d %b} → {exp:%d %b} (strike {q.strike:g}, |Δ| {_delta(q):.2f})", "expiry"))
    # 3) same contract, smaller size
    for f in SIZE_STEPS:
        n = max(1.0, round(trade.quantity * f))
        if n < trade.quantity:
            out.append(Candidate(ProposedTrade(trade.symbol, trade.side, n), f"size {trade.quantity:g} → {n:g} contracts", "size"))
    return out


def find_alternatives(
    request_id: str,
    trade: ProposedTrade,
    snap: ChainSnapshot,
    mon: MarketMonitor,
    mout: MonitorOutput,
    positions: list[Position],
    cfg: PolicyConfig,
    now: datetime,
    paused: bool = False,
    top_n: int = 3,
) -> dict:
    smiles = {s.expiry: s for s in build_surface(snap, now, mon.prev_params).smiles}

    def evaluate(t: ProposedTrade, rid: str):
        inp = gather_inputs(rid, t, snap, mon, mout, list(positions), cfg, now, paused=paused, smiles=smiles)
        return inp, decide(inp, cfg)

    base_inp, base = evaluate(trade, f"{request_id}-base")
    base_rules = {r.name for r in base.rules if r.triggered}
    q0 = next(x for x in snap.quotes if x.symbol == trade.symbol)
    base_premium = (base_inp.liquidity.fill.get("vwap") or q0.mark_price or 0.0) * trade.quantity * q0.contract_value
    results = []
    for i, c in enumerate(generate_candidates(trade, snap, now)):
        inp, a = evaluate(c.trade, f"{request_id}-alt{i}")
        fill = inp.liquidity.fill
        q = next(x for x in snap.quotes if x.symbol == c.trade.symbol)
        rules_now = {r.name for r in a.rules if r.triggered}
        premium = (fill.get("vwap") or 0.0) * c.trade.quantity * q.contract_value
        # rank: decision first, then risk score, then how far the trade moved from what the trader wanted
        kept = min(premium / base_premium, 1.0) if base_premium > 0 else 1.0
        distance = abs(_delta(q) - _delta(q0)) * 20 + (1 - kept) * 30 + (5 if q.expiry != q0.expiry else 0)
        results.append({
            "symbol": c.trade.symbol, "side": c.trade.side, "quantity": c.trade.quantity, "kind": c.kind, "change": c.change,
            "decision": a.decision, "risk_score": a.risk_score, "headline": a.headline,
            "strike": q.strike, "expiry": q.expiry.isoformat(), "delta": q.delta, "mark_iv": q.mark_iv,
            "est_premium_usd": premium, "premium_kept_pct": kept * 100, "slippage_volpts": fill.get("slippage_vs_mid_volpts"),
            "cost_vs_mid_usd": fill.get("cost_vs_mid_usd"),
            "post_delta_usd": inp.exposure.post.get("delta_usd"), "stress_worst_post_usd": inp.exposure.stress_worst_post,
            "resolves": sorted(base_rules - rules_now), "still_triggered": sorted(rules_now),
            "order": order_payload(c.trade, a, fill, f"aegis-{request_id[:12]}-{i}"),
            "_rank": (DECISION_RANK[a.decision], round(a.risk_score + distance, 3)),
        })
    results.sort(key=lambda r: r["_rank"])
    # only suggest trades that genuinely improve the decision (or a REVIEW with clearly lower risk);
    # a BLOCK is never offered as an "alternative"
    better = [r for r in results if r["decision"] != "BLOCK" and (
        DECISION_RANK[r["decision"]] < DECISION_RANK[base.decision]
        or (r["decision"] == base.decision and r["risk_score"] < base.risk_score - 5))]
    picked, kinds = [], set()
    for r in better:  # prefer variety: one per kind first
        if r["kind"] not in kinds:
            picked.append(r); kinds.add(r["kind"])
        if len(picked) == top_n:
            break
    for r in better:
        if len(picked) >= top_n:
            break
        if r not in picked:
            picked.append(r)
    for r in picked + results:
        r.pop("_rank", None)
    if base.decision == "PASS":
        note = "Original trade already passes; no alternative needed."
    elif not picked:
        note = (f"No nearby strike, expiry or size improves on {base.decision}: the constraint is not specific to this "
                f"contract ({', '.join(sorted(base_rules)) or 'risk score'}).")
        if any("delta limit" in r for r in base_rules):
            note += " The portfolio is already over its delta limit in this direction: consider a delta-reducing hedge first."
        elif any(r in base_rules for r in ("Extreme market stress", "Data freshness (fail-closed)", "Abnormal market state")):
            note += " Market conditions are abnormal across the chain: the safest action is to wait."
    elif picked[0]["decision"] == "PASS":
        note = "Safer alternatives that pass the same policy are ready to place."
    else:
        note = "No alternative fully passes; these reduce risk but still need trader review."
    return {
        "original": {"symbol": trade.symbol, "side": trade.side, "quantity": trade.quantity, "decision": base.decision,
                     "est_premium_usd": base_premium,
                     "risk_score": base.risk_score, "triggered": sorted(base_rules),
                     "order": order_payload(trade, base, base_inp.liquidity.fill, f"aegis-{request_id[:12]}-o")},
        "alternatives": picked, "evaluated": len(results), "note": note,
    }
