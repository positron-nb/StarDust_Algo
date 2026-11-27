"""Risk score and deterministic policy decisions (pure function tests)."""
import pytest
from pydantic import ValidationError

from risk_engine.config import ComponentWeights, PolicyConfig
from risk_engine.policy import (
    ContractInputs,
    ExposureInputs,
    LiquidityInputs,
    MarketInputs,
    PreflightInputs,
    decide,
    is_risk_increasing,
)


def inputs(**over) -> PreflightInputs:
    base = dict(
        request_id="t1", symbol="P-BTC-60000-291126", side="sell", quantity=1500,
        contract=ContractInputs(symbol="P-BTC-60000-291126", option_type="put", strike=60000, expiry="2026-11-29T12:00:00+00:00",
                                tte_days=2.1, mark=200, mark_iv=0.42, best_bid=195, best_ask=205, delta=-0.2, gamma=1e-4,
                                vega=12, theta=-150, contract_value=0.001, residual_pts=0.1, residual_z=0.3, iv_spread_pts=0.8),
        market=MarketInputs(underlying="BTC", spot=61700, source="SIMULATED", as_of="2026-11-27T09:00:00+00:00", state="CALM",
                            z={"rv": 0.2, "atm_iv": 0.1, "spread": 0.3, "depth": -0.2}, data_age_s=1.0, model_confidence=0.9),
        liquidity=LiquidityInputs(fill={"requested": 1500, "filled": 1500, "fully_filled": True, "vwap": 196,
                                        "slippage_vs_mid_volpts": 0.4, "slippage_vs_mid_bps": 200, "cost_vs_mid_usd": 6},
                                  spread_bps=500, spread_z=0.2, depth_z=0.1, book_source="SIMULATED L2"),
        exposure=ExposureInputs(pre={"delta_usd": 1000, "vega": 100, "gamma_usd_1pct": -150},
                                incremental={"delta_usd": 18000, "vega": -18, "gamma_usd_1pct": -40},
                                post={"delta_usd": 19000, "vega": 82, "gamma_usd_1pct": -190},
                                stress_worst_pre=-1800, stress_worst_post=-2100),
    )
    for k, v in over.items():
        if isinstance(v, dict) and k in ("market", "liquidity", "contract", "exposure"):
            base[k] = base[k].model_copy(update=v)
        else:
            base[k] = v
    return PreflightInputs(**base)


CFG = PolicyConfig()


def test_calm_trade_passes_and_score_is_weighted_sum():
    a = decide(inputs(), CFG)
    assert a.decision == "PASS"
    assert a.risk_score == pytest.approx(sum(c.contribution for c in a.components), abs=0.05)
    assert {c.name for c in a.components} == set(ComponentWeights().model_dump())
    assert not any(r.triggered for r in a.rules)


def test_stale_data_fails_closed_for_new_risk_but_only_reviews_risk_reduction():
    a = decide(inputs(market={"data_age_s": 40.0}), CFG)
    assert a.decision == "BLOCK" and any(r.id == "R1" and r.triggered for r in a.rules)
    reducing = inputs(side="buy", quantity=1000, market={"connected": False},
                      exposure={"existing_qty": -3000})
    b = decide(reducing, CFG)
    assert not b.risk_increasing and b.decision == "REVIEW"


def test_greek_limit_blocks_only_when_trade_increases_breach():
    worse = inputs(exposure={"post": {"delta_usd": 90000, "vega": 50, "gamma_usd_1pct": -100}})
    assert decide(worse, CFG).decision == "BLOCK"
    better = inputs(exposure={"pre": {"delta_usd": 120000, "vega": 50, "gamma_usd_1pct": -100},
                              "post": {"delta_usd": 90000, "vega": 50, "gamma_usd_1pct": -100}})
    assert not any(r.id == "R3.delta" and r.triggered for r in decide(better, CFG).rules)


def test_policy_overrides_benign_model_recommendation():
    a = decide(inputs(liquidity={"fill": {"requested": 1500, "filled": 400, "fully_filled": False, "vwap": 196,
                                          "slippage_vs_mid_volpts": 0.4, "slippage_vs_mid_bps": 200}}), CFG)
    assert a.model_recommendation in ("PASS", "REVIEW")
    assert a.decision == "BLOCK" and a.policy_override


def test_extreme_stress_blocks_new_risk_and_states_review():
    assert decide(inputs(market={"state": "EXTREME_STRESS"}), CFG).decision == "BLOCK"
    assert decide(inputs(market={"state": "LIQUIDITY_STRESS"}), CFG).decision == "REVIEW"
    assert decide(inputs(contract={"residual_z": 5.0, "residual_pts": 4.0}), CFG).decision == "REVIEW"


def test_slippage_soft_and_hard_limits():
    soft = inputs(liquidity={"fill": {"requested": 1500, "filled": 1500, "fully_filled": True, "slippage_vs_mid_volpts": 1.5,
                                      "slippage_vs_mid_bps": 700}})
    hard = inputs(liquidity={"fill": {"requested": 1500, "filled": 1500, "fully_filled": True, "slippage_vs_mid_volpts": 3.5,
                                      "slippage_vs_mid_bps": 1700}})
    assert decide(soft, CFG).decision == "REVIEW"
    assert decide(hard, CFG).decision == "BLOCK"


def test_pause_and_low_confidence_never_auto_pass():
    assert decide(inputs(paused=True), CFG).decision == "REVIEW"
    assert decide(inputs(market={"model_confidence": 0.2}), CFG).decision == "REVIEW"


def test_non_operational_product_blocked():
    assert decide(inputs(contract={"trading_status": "disrupted_cancel_only"}), CFG).decision == "BLOCK"


def test_decision_is_deterministic_and_json_roundtrip_stable():
    i = inputs(market={"z": {"spread": 3.1, "rv": 2.5, "atm_iv": 2.2}})
    a1 = decide(i, CFG).model_dump()
    a2 = decide(PreflightInputs.model_validate_json(i.model_dump_json()), PolicyConfig(**CFG.model_dump())).model_dump()
    assert a1 == a2


def test_config_validation():
    with pytest.raises(ValidationError):
        PolicyConfig(review_score=80, block_score=70)
    with pytest.raises(ValidationError):
        PolicyConfig(weights=ComponentWeights(volatility=0.9))
    assert PolicyConfig().version_hash() != PolicyConfig(max_abs_vega=401).version_hash()


def test_risk_increasing_classification():
    assert is_risk_increasing(0, "sell", 10)
    assert not is_risk_increasing(-100, "buy", 50)
    assert is_risk_increasing(-100, "buy", 150)  # flips the position: adds new risk
    assert is_risk_increasing(100, "buy", 10)
