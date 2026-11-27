"""Module 6 - AEGIS risk policy engine (deterministic, explainable).

``decide(inputs, config)`` is a pure function of a JSON-serialisable input
snapshot and the policy configuration, so every audited decision can be
recomputed bit-for-bit later (see backend audit /verify).

Decision logic
  1. Eight component sub-scores (0 = benign, 100 = severe) are combined with
     configurable weights into a 0-100 *risk indicator*. It is an ordinal risk
     indicator calibrated on replay, NOT a probability of loss.
  2. The score maps to a *model recommendation* (PASS / REVIEW / BLOCK).
  3. Deterministic hard rules set decision floors (fail-closed data rules,
     Greek limits, depth, slippage, exchange trading status, market state ...).
  4. Final decision = most severe of (recommendation, rule floors). Rules can
     only make a decision stricter; ML/statistical outputs can never relax a rule.
  5. Risk-reducing trades are never BLOCKed by market-condition rules (they get
     REVIEW at most) so the trader is never prevented from cutting risk;
     AEGIS never liquidates or places orders itself.
"""
from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field

from .config import PolicyConfig

DECISION_RANK = {"PASS": 0, "REVIEW": 1, "BLOCK": 2}
MODEL_VERSION = "aegis-0.3.0"


class ContractInputs(BaseModel):
    symbol: str
    option_type: str
    strike: float
    expiry: str
    tte_days: float
    mark: Optional[float]
    mark_iv: Optional[float]
    best_bid: Optional[float]
    best_ask: Optional[float]
    delta: Optional[float]
    gamma: Optional[float]
    vega: Optional[float]
    theta: Optional[float]
    contract_value: float
    trading_status: str = "operational"
    residual_pts: Optional[float] = None
    residual_z: Optional[float] = None
    iv_spread_pts: Optional[float] = None


class MarketInputs(BaseModel):
    underlying: str
    spot: float
    source: str
    as_of: str
    state: str
    state_reasons: list[str] = Field(default_factory=list)
    z: dict[str, Optional[float]] = Field(default_factory=dict)
    feature_values: dict[str, Optional[float]] = Field(default_factory=dict)
    baseline_medians: dict[str, Optional[float]] = Field(default_factory=dict)
    data_age_s: Optional[float]
    connected: bool = True
    recent_drifts: list[dict] = Field(default_factory=list)
    novelty_pct: Optional[float] = None
    regime: Optional[dict] = None
    model_confidence: float = 1.0
    confidence_components: dict[str, float] = Field(default_factory=dict)
    atm_iv: Optional[float] = None
    rr25: Optional[float] = None


class LiquidityInputs(BaseModel):
    fill: dict
    spread_bps: Optional[float]
    spread_z: Optional[float]
    depth_z: Optional[float]
    book_source: str
    book_age_s: Optional[float] = None


class ExposureInputs(BaseModel):
    pre: dict[str, float]
    incremental: dict[str, float]
    post: dict[str, float]
    stress_worst_pre: Optional[float]
    stress_worst_post: Optional[float]
    existing_qty: float = 0.0
    limitations: list[str] = Field(default_factory=list)


class PreflightInputs(BaseModel):
    request_id: str
    symbol: str
    side: str
    quantity: float
    contract: ContractInputs
    market: MarketInputs
    liquidity: LiquidityInputs
    exposure: ExposureInputs
    paused: bool = False


class RuleResult(BaseModel):
    id: str
    name: str
    triggered: bool
    floor: str  # decision floor if triggered
    observed: Optional[str] = None
    threshold: Optional[str] = None
    message: str = ""


class Component(BaseModel):
    name: str
    score: float
    weight: float
    contribution: float
    drivers: list[str]


class Assessment(BaseModel):
    request_id: str
    decision: str
    model_recommendation: str
    policy_override: bool
    risk_score: float
    liquidity_score: float
    volatility_state: str
    model_confidence: float
    risk_increasing: bool
    components: list[Component]
    rules: list[RuleResult]
    headline: str
    explanation: dict
    model_version: str = MODEL_VERSION
    policy_version: str = ""


def _clip(x: float) -> float:
    return float(max(0.0, min(100.0, x)))


def _z(v: Optional[float]) -> float:
    return 0.0 if v is None else float(v)


def is_risk_increasing(existing_qty: float, side: str, qty: float) -> bool:
    signed = qty if side == "buy" else -qty
    reduces = existing_qty != 0 and (existing_qty > 0) != (signed > 0) and abs(signed) <= abs(existing_qty)
    return not reduces


def decide(inp: PreflightInputs, cfg: PolicyConfig) -> Assessment:
    """Pure function. Iterates input dicts in sorted order so results are identical after a
    JSON round-trip through the audit store (which canonicalises key order)."""
    m, c, liq, ex = inp.market, inp.contract, inp.liquidity, inp.exposure
    fill = liq.fill
    risk_up = is_risk_increasing(ex.existing_qty, inp.side, inp.quantity)
    comps: list[Component] = []

    def add(name: str, score: float, drivers: list[str]):
        w = getattr(cfg.weights, name)
        comps.append(Component(name=name, score=round(_clip(score), 2), weight=w,
                               contribution=round(_clip(score) * w, 2), drivers=drivers))

    # 1 volatility
    vz = {k: _z(m.z.get(k)) for k in ("rv", "atm_iv", "d_atm_iv")}
    vmax = max(vz.values())
    add("volatility", vmax / 6 * 100, [f"{k} {v:+.1f} robust-sigma" for k, v in vz.items() if abs(v) >= 2] or ["volatility near baseline"])
    # 2 surface
    sz = max(abs(_z(c.residual_z)), abs(_z(m.z.get("rr25"))), abs(_z(m.z.get("d_rr25"))), _z(m.z.get("surface_resid")))
    sdrv = []
    if c.residual_z is not None and abs(c.residual_z) >= 2:
        sdrv.append(f"contract IV {c.residual_pts:+.1f} pts vs fitted smile (z {c.residual_z:+.1f})")
    if abs(_z(m.z.get("rr25"))) >= 2 or abs(_z(m.z.get("d_rr25"))) >= 2:
        sdrv.append(f"25d risk-reversal shift (z {_z(m.z.get('d_rr25')):+.1f})")
    add("surface", sz / 6 * 100, sdrv or ["surface consistent with baseline"])
    # 3 liquidity
    ldrv = []
    lparts = []
    if liq.spread_z is not None:
        lparts.append(max(liq.spread_z, 0) / 6)
        if liq.spread_z >= 2:
            ldrv.append(f"spread {liq.spread_bps:.0f} bps ({liq.spread_z:+.1f} robust-sigma)")
    if liq.depth_z is not None:
        lparts.append(max(-liq.depth_z, 0) / 6)
        if liq.depth_z <= -2:
            ldrv.append(f"top-of-book depth {liq.depth_z:+.1f} robust-sigma")
    if not fill.get("fully_filled", False):
        lparts.append(1.0)
        ldrv.append(f"only {fill.get('filled', 0):g}/{fill.get('requested', 0):g} contracts visible")
    lscore = 100 * (0.6 * max(lparts) + 0.4 * sum(lparts) / len(lparts)) if lparts else 50.0
    add("liquidity", lscore, ldrv or ["spreads and depth near baseline"])
    # 4 execution (slippage of simulated fill vs mid, volatility points)
    slip = fill.get("slippage_vs_mid_volpts")
    slip_bps = fill.get("slippage_vs_mid_bps")
    escore = 100.0 if slip is None else slip / cfg.hard_slippage_volpts * 100
    add("execution", escore, [f"estimated slippage {slip:.2f} vol pts / {slip_bps:.0f} bps vs mid (${fill.get('cost_vs_mid_usd') or 0:,.0f})"]
        if slip is not None else ["no executable VWAP"])
    # 5 greeks: post-trade utilisation of limits
    post = ex.post
    util = {
        "delta": abs(post.get("delta_usd", 0)) / cfg.max_abs_delta_usd,
        "vega": abs(post.get("vega", 0)) / cfg.max_abs_vega,
        "gamma": abs(post.get("gamma_usd_1pct", 0)) / cfg.max_abs_gamma_usd_1pct,
        "stress": (max(-(ex.stress_worst_post or 0), 0)) / cfg.max_stress_loss_usd,
    }
    gscore = max(util.values()) * 100 if risk_up else max(util.values()) * 50
    add("greeks", gscore, [f"post-trade {k} at {v*100:.0f}% of limit" for k, v in util.items() if v >= 0.5] or ["exposure well inside limits"])
    # 6 regime
    sev = {"CALM": 0, "ELEVATED_VOLATILITY": 2, "IV_DISLOCATION": 2, "LIQUIDITY_STRESS": 3, "EXTREME_STRESS": 4, "UNKNOWN_OR_STALE_DATA": 4}[m.state]
    rscore = sev / 4 * 100 + min(len(m.recent_drifts), 4) * 5
    rdrv = [f"market state {m.state}"] + ([f"{len(m.recent_drifts)} recent ADWIN drift(s)"] if m.recent_drifts else [])
    if m.regime:
        rdrv.append(f"closest historical regime #{m.regime['regime']} (posterior {m.regime['posterior']:.2f})")
    add("regime", rscore, rdrv)
    # 7 data quality
    dq = 0.0
    ddrv = []
    if not m.connected:
        dq, ddrv = 100.0, ["feed disconnected"]
    elif m.data_age_s is None or m.data_age_s > cfg.stale_after_seconds:
        dq, ddrv = 100.0, [f"chain data age {m.data_age_s if m.data_age_s is not None else 'unknown'}s"]
    else:
        dq = m.data_age_s / cfg.stale_after_seconds * 40
        missing = [g for g in ("delta", "gamma", "vega", "theta", "mark_iv") if getattr(c, g) is None]
        if missing:
            dq += 40
            ddrv.append(f"contract fields missing: {missing}")
        if ex.limitations:
            dq += 20
            ddrv.append(f"{len(ex.limitations)} portfolio data limitation(s)")
        ddrv = ddrv or [f"data fresh ({m.data_age_s:.1f}s)"]
    add("data_quality", dq, ddrv)
    # 8 model uncertainty
    add("model_uncertainty", (1 - m.model_confidence) * 100,
        [f"confidence {m.model_confidence:.2f}"] + [f"{k} {v:.2f}" for k, v in sorted(m.confidence_components.items()) if v < 0.8])

    score = round(sum(x.contribution for x in comps), 2)
    if score >= cfg.block_score:
        model_rec = "BLOCK" if risk_up else "REVIEW"
    elif score >= cfg.review_score:
        model_rec = "REVIEW"
    else:
        model_rec = "PASS"

    # ---------------- deterministic hard rules
    rules: list[RuleResult] = []

    def rule(rid, name, trig, floor, observed=None, threshold=None, msg=""):
        rules.append(RuleResult(id=rid, name=name, triggered=bool(trig), floor=floor if trig else "PASS",
                                observed=observed, threshold=threshold, message=msg if trig else ""))

    stale = (not m.connected) or m.data_age_s is None or m.data_age_s > cfg.stale_after_seconds
    rule("R1", "Data freshness (fail-closed)", stale, "BLOCK" if risk_up else "REVIEW",
         "disconnected" if not m.connected else f"{m.data_age_s}s", f"<= {cfg.stale_after_seconds}s",
         "Market data stale or disconnected: new risk-increasing orders fail closed; no observations are invented.")
    rule("R2", "Exchange trading status", c.trading_status != "operational", "BLOCK",
         c.trading_status, "operational", "Product is not in normal trading (disruption / auction).")
    for g, key, lim, unit in (("delta", "delta_usd", cfg.max_abs_delta_usd, "USD"),
                              ("vega", "vega", cfg.max_abs_vega, "USD/vol pt"),
                              ("gamma", "gamma_usd_1pct", cfg.max_abs_gamma_usd_1pct, "USD per 1% move")):
        pre_v, post_v = abs(ex.pre.get(key, 0)), abs(post.get(key, 0))
        breach = post_v > lim and post_v > pre_v + 1e-9
        rule(f"R3.{g}", f"Portfolio {g} limit", breach, "BLOCK", f"{post.get(key, 0):,.2f} {unit}", f"|{g}| <= {lim:,g} {unit}",
             f"Post-trade {g} exceeds the configured limit and this trade increases it.")
    sw_pre, sw_post = ex.stress_worst_pre or 0.0, ex.stress_worst_post or 0.0
    rule("R4", "Stress-loss limit", -sw_post > cfg.max_stress_loss_usd and sw_post < sw_pre, "BLOCK",
         f"{sw_post:,.0f} USD", f">= -{cfg.max_stress_loss_usd:,.0f} USD",
         "Worst configured stress scenario (Greek approximation) loses more than the limit after this trade.")
    rule("R5", "Visible depth", not fill.get("fully_filled", False) and cfg.block_on_insufficient_depth,
         "BLOCK" if risk_up else "REVIEW", f"{fill.get('filled', 0):g}/{fill.get('requested', 0):g} visible",
         "order <= visible depth", "Order larger than the visible book; remaining execution price unknown.")
    rule("R6.soft", "Slippage (soft)", slip is not None and slip > cfg.soft_slippage_volpts, "REVIEW",
         f"{slip:.2f} vol pts" if slip is not None else None, f"<= {cfg.soft_slippage_volpts:g} vol pts",
         "Estimated execution cost vs mid is high for this contract.")
    rule("R6.hard", "Slippage (hard)", slip is not None and slip > cfg.hard_slippage_volpts, "BLOCK" if risk_up else "REVIEW",
         f"{slip:.2f} vol pts" if slip is not None else None, f"<= {cfg.hard_slippage_volpts:g} vol pts",
         "Estimated execution cost vs mid exceeds the hard limit.")
    extreme = m.state == "EXTREME_STRESS"
    rule("R7.extreme", "Extreme market stress", extreme and cfg.block_new_risk_in_extreme_stress,
         "BLOCK" if risk_up else "REVIEW", m.state, "not EXTREME_STRESS",
         "Volatility and liquidity stress together; new risk-increasing orders blocked by policy.")
    rule("R7.state", "Abnormal market state", m.state in ("LIQUIDITY_STRESS", "ELEVATED_VOLATILITY", "IV_DISLOCATION"),
         "REVIEW", m.state, "CALM (EXTREME handled by R7.extreme)", "Conditions changed vs history; trader assessment required.")
    rule("R8", "Contract IV dislocation", c.residual_z is not None and abs(c.residual_z) > cfg.contract_dislocation_z,
         "REVIEW", f"z {c.residual_z:+.1f}" if c.residual_z is not None else None, f"|z| <= {cfg.contract_dislocation_z}",
         "Contract implied vol deviates from its fitted smile: possible stale quote or local dislocation.")
    rule("R9", "Model confidence", m.model_confidence < cfg.min_model_confidence, "REVIEW",
         f"{m.model_confidence:.2f}", f">= {cfg.min_model_confidence}", "Models have limited evidence; human review required.")
    rule("R10", "Gating paused by operator", inp.paused, "REVIEW", "paused" if inp.paused else "active", "active",
         "AEGIS gating is paused: no automated PASS is issued.")

    floor = max((r.floor for r in rules if r.triggered), key=lambda d: DECISION_RANK[d], default="PASS")
    final = max(model_rec, floor, key=lambda d: DECISION_RANK[d])
    override = DECISION_RANK[floor] > DECISION_RANK[model_rec]

    trig = [r for r in rules if r.triggered]
    top = sorted(comps, key=lambda x: -x.contribution)[:3]
    if trig:
        lead = "; ".join(r.name for r in trig if r.floor == final) or "; ".join(r.name for r in trig)
    else:
        lead = "conditions within configured limits"
    headline = f"{final} - {lead}"
    explanation = {
        "what_changed": [
            {"feature": k, "value": m.feature_values.get(k), "baseline_median": m.baseline_medians.get(k), "robust_z": v}
            for k, v in sorted(m.z.items()) if v is not None and abs(v) >= 2
        ],
        "when": [d for d in m.recent_drifts],
        "data_sources": {"chain": f"{m.source} as of {m.as_of}", "order_book": liq.book_source,
                         "data_age_s": m.data_age_s},
        "models": {
            "robust_z_baseline": "rolling median/MAD on past data (gated: only CALM data updates the baseline)",
            "adwin_drifts": len(m.recent_drifts),
            "isolation_forest_novelty_pct": m.novelty_pct,
            "historical_regime_gmm": m.regime,
            "surface_model": "SVI / quadratic per expiry",
        },
        "thresholds_crossed": [r.model_dump() for r in trig],
        "greeks_impact": {"pre": ex.pre, "incremental": ex.incremental, "post": post,
                          "stress_worst_pre_usd": ex.stress_worst_pre, "stress_worst_post_usd": ex.stress_worst_post},
        "top_score_drivers": [{"component": x.name, "contribution": x.contribution, "drivers": x.drivers} for x in top],
        "rationale": (
            f"Risk indicator {score:.0f}/100 -> model recommendation {model_rec}. "
            + (f"Deterministic policy raised the decision to {final}. " if override else "")
            + ("Trade reduces existing exposure, so market-condition rules cap at REVIEW. " if not risk_up else "")
            + "The score is an ordinal risk indicator, not a probability of loss. A human operator retains control."
        ),
    }
    liq_comp = next(x for x in comps if x.name == "liquidity")
    return Assessment(
        request_id=inp.request_id, decision=final, model_recommendation=model_rec, policy_override=override,
        risk_score=score, liquidity_score=liq_comp.score, volatility_state=m.state,
        model_confidence=m.model_confidence, risk_increasing=risk_up, components=comps, rules=rules,
        headline=headline, explanation=explanation, policy_version=cfg.version_hash(),
    )
