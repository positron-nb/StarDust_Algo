"""Surface, Greeks, liquidity, drift and anomaly-detection tests."""
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pytest

from data_connectors.csv_import import load_captured_chain
from data_connectors.schema import BookLevel, ChainSnapshot, DataSource, OptionQuote, OptionType, OrderBook, Position
from quant_engine.anomaly import MultivariateNovelty, RobustBaseline, walk_forward_splits
from quant_engine.black_scholes import bs_greeks, bs_price, implied_vol
from quant_engine.greeks import aggregate, full_reval_pnl, stress_grid, taylor_pnl
from quant_engine.liquidity import OFITracker, book_imbalance, ofi_increment, simulate_market_fill
from quant_engine.regime import ADWINBank, HistoricalRegimeModel, MarketState, classify_state
from quant_engine.surface import build_surface, fit_smile, svi_w

ROOT = Path(__file__).resolve().parents[1]
NOW = datetime(2026, 11, 27, 9, 0, tzinfo=timezone.utc)


def make_chain(spot=60000.0, days=(2.0, 7.0), params=None, bump=None, n=11, width=0.08) -> ChainSnapshot:
    """Synthetic chain generated from known SVI smiles (r=0) with BS Greeks."""
    params = params or {2.0: (0.0004, 0.02, -0.3, 0.0, 0.05), 7.0: (0.002, 0.04, -0.3, 0.0, 0.08)}
    qs = []
    for d in days:
        exp = NOW + timedelta(days=d)
        T = d / 365
        for K in np.linspace(spot * (1 - width), spot * (1 + width), n):
            K = float(round(K))
            k = math.log(K / spot)
            iv = math.sqrt(svi_w(np.array(params[d]), np.array([k]))[0] / T)
            if bump and abs(K - bump[0]) < 1 and d == bump[1]:
                iv += bump[2]
            for call in (True, False):
                g = bs_greeks(spot, K, T, iv, call)
                half = max(g.vega * 0.4, 0.1)
                qs.append(OptionQuote(f"{'C' if call else 'P'}-BTC-{int(K)}-{exp:%d%m%y}", "BTC",
                                      OptionType.CALL if call else OptionType.PUT, K, exp, g.price - half, g.price + half,
                                      1000, 1000, g.price, iv, iv - 0.004, iv + 0.004, g.delta, g.gamma, g.vega, g.theta, g.rho,
                                      100, None, spot, 0.001, int(NOW.timestamp() * 1e6), DataSource.SIMULATED))
    return ChainSnapshot("BTC", spot, int(NOW.timestamp() * 1e6), DataSource.SIMULATED, qs)


# ------------------------------------------------------------------ Black-Scholes & Greek units
def test_bs_put_call_parity_and_iv_roundtrip():
    S, K, T, s = 60000, 62000, 7 / 365, 0.5
    assert abs(bs_price(S, K, T, s, True) - bs_price(S, K, T, s, False) - (S - K)) < 1e-6
    assert abs(implied_vol(bs_price(S, K, T, s, True), S, K, T, True) - s) < 1e-5
    assert implied_vol(-1, S, K, T, True) is None


def test_api_greeks_match_black_scholes_units_on_real_delta_data():
    """Delta's published Greeks = BS(r=0) per 1 BTC; vega per vol pt, theta per day (RESEARCH.md 2.4)."""
    snap, _ = load_captured_chain(ROOT / "data" / "captured", "BTC")
    errs = []
    for q in snap.quotes:
        T = q.tte_years(snap.as_of)
        if q.mark_iv and q.delta and 0.1 < abs(q.delta) < 0.9 and T > 1 / 365:
            g = bs_greeks(snap.spot, q.strike, T, q.mark_iv, q.option_type == OptionType.CALL)
            errs.append((abs(g.delta - q.delta), abs(g.vega / q.vega - 1), abs(g.theta / q.theta - 1)))
    e = np.median(np.array(errs), axis=0)
    assert len(errs) > 100
    assert e[0] < 2e-3 and e[1] < 1e-2 and e[2] < 1e-2


# ------------------------------------------------------------------ surface
def test_svi_fit_recovers_known_smile():
    snap = make_chain()
    s = fit_smile(snap.quotes, NOW + timedelta(days=7), NOW, snap.spot)
    assert s.method == "svi" and s.rmse_pts < 0.05
    true_atm = math.sqrt(svi_w(np.array((0.002, 0.04, -0.3, 0.0, 0.08)), np.array([0.0]))[0] / (7 / 365))
    assert abs(s.atm_iv - true_atm) < 0.002
    assert s.rr25 is not None and s.rr25 < 0  # negative rho => puts richer
    assert s.forward_method == "put-call parity" and abs(s.forward - snap.spot) < 1


def test_surface_refuses_to_fit_too_few_points_and_falls_back():
    snap = make_chain(n=3, width=0.02)  # few OTM points per expiry
    s = fit_smile(snap.quotes, NOW + timedelta(days=7), NOW, snap.spot)
    assert s.method in ("quadratic", "none")
    tiny = ChainSnapshot("BTC", 60000, snap.timestamp_us, DataSource.SIMULATED, snap.quotes[:2])
    s2 = fit_smile(tiny.quotes, tiny.quotes[0].expiry, NOW, 60000)
    assert s2.method == "none" and s2.warnings


def test_local_dislocation_detected_and_located():
    bump_strike = float(round(np.linspace(60000 * 0.92, 60000 * 1.08, 11)[3]))
    snap = make_chain(bump=(bump_strike, 7.0, 0.06))
    surf = build_surface(snap, NOW)
    syms = {d["symbol"] for d in surf.dislocations}
    assert any(f"-{int(bump_strike)}-" in s for s in syms)
    assert len(syms) <= 2


def test_real_delta_surface_fits_every_expiry_without_extrapolation():
    snap, _ = load_captured_chain(ROOT / "data" / "captured", "BTC")
    surf = build_surface(snap)
    fitted = [s for s in surf.smiles if s.method == "svi"]
    assert len(fitted) >= 5
    assert all(s.rmse_pts < 1.5 for s in fitted)
    for s, row in zip(surf.smiles, surf.grid["iv_pct"]):
        for m_, v in zip(surf.grid["moneyness"], row):
            if v is not None:
                assert s.k_min - 0.011 <= math.log(m_) <= s.k_max + 0.011


def test_calendar_arbitrage_check_flags_inverted_total_variance():
    p = {2.0: (0.004, 0.02, -0.3, 0.0, 0.05), 7.0: (0.0005, 0.01, -0.3, 0.0, 0.05)}  # far w < near w
    surf = build_surface(make_chain(params=p), NOW)
    assert surf.calendar_violations


# ------------------------------------------------------------------ Greeks aggregation & stress
def test_position_greeks_use_contract_value_and_sign():
    snap = make_chain()
    q = snap.quotes[5]
    e = aggregate([Position(q.symbol, -2000)], snap)
    assert e.delta == pytest.approx(-2000 * 0.001 * q.delta)
    assert e.vega == pytest.approx(-2000 * 0.001 * q.vega)
    assert e.gamma_usd_1pct == pytest.approx(0.5 * e.gamma * (0.01 * snap.spot) ** 2)
    missing = aggregate([Position("C-BTC-1-010101", 5)], snap)
    assert missing.limitations and missing.delta == 0


def test_taylor_approximation_close_to_full_reprice_for_small_shocks():
    snap = make_chain()
    pos = [Position(snap.quotes[7].symbol, -1000), Position(snap.quotes[30].symbol, 500)]
    e = aggregate(pos, snap)
    approx = taylor_pnl(e, 0.005, 1.0, 0.0)
    full = full_reval_pnl(pos, snap, 0.005, 1.0, 0.0, NOW)
    assert abs(approx - full) < 0.05 * max(abs(full), 1)
    g = stress_grid(pos, snap, NOW)
    assert len(g["cells"]) == 25 and g["worst"]["pnl_greek_approx"] == min(c["pnl_greek_approx"] for c in g["cells"])


# ------------------------------------------------------------------ liquidity
def _book():
    return OrderBook("X", [BookLevel(100, 10), BookLevel(99, 20)], [BookLevel(101, 5), BookLevel(102, 10), BookLevel(105, 100)], 0, DataSource.SIMULATED)


def test_vwap_slippage_hand_computed():
    f = simulate_market_fill(_book(), "buy", 12, 0.001, mark=100.5, vega=2.0)
    assert f.vwap == pytest.approx((5 * 101 + 7 * 102) / 12)
    assert f.slippage_vs_mid_bps == pytest.approx((f.vwap - 100.5) / 100.5 * 1e4)
    assert f.slippage_vs_mid_volpts == pytest.approx((f.vwap - 100.5) / 2.0)
    assert f.levels_consumed == 2 and f.fully_filled


def test_insufficient_depth_reported_not_extrapolated():
    f = simulate_market_fill(_book(), "sell", 50, 0.001)
    assert not f.fully_filled and f.unfilled == 20 and f.filled == 30
    assert any("INSUFFICIENT_VISIBLE_DEPTH" in w for w in f.warnings)
    banded = simulate_market_fill(_book(), "buy", 50, 0.001, price_band=(None, 102))
    assert banded.filled == 15  # level at 105 is outside the exchange price band


def test_book_imbalance_and_ofi():
    assert book_imbalance(_book(), 2) == pytest.approx((30 - 15) / 45)
    # bid up with new size, ask unchanged: e = qb1 - 0 - qa1 + qa0 = 7
    assert ofi_increment((100, 5, 101, 4), (100.5, 7, 101, 4)) == pytest.approx(7)
    # ask down (aggressive offer): e = qb1 - qb0 - qa1 = 5 - 5 - 6 = -6
    assert ofi_increment((100, 5, 101, 4), (100, 5, 100.8, 6)) == pytest.approx(-6)
    t = OFITracker(window=3)
    assert t.update(100, 5, 101, 4) is None
    assert t.update(100.5, 7, 101, 4) is not None


# ------------------------------------------------------------------ drift & anomaly
def test_adwin_detects_mean_shift_not_stationary_noise():
    rng = np.random.default_rng(0)
    bank = ADWINBank(["x"], delta=0.002)
    for i in range(400):
        bank.update(i, i, {"x": float(rng.normal(0, 1))})
    stationary_events = len(bank.events)
    for i in range(400, 600):
        bank.update(i, i, {"x": float(rng.normal(4, 1))})
    shift_events = [e for e in bank.events if e.step >= 400]
    assert stationary_events == 0
    assert shift_events and shift_events[0].step < 450


def test_robust_baseline_and_mad_floor():
    b = RobustBaseline(min_obs=5, scale_floor=0.5)
    assert b.z(10) is None
    for v in [1, 1, 1, 1, 1, 1]:
        b.update(v)
    assert b.z(2) == pytest.approx(2.0)  # MAD=0 -> floor 0.5 prevents infinite z
    b.update(float("nan"))
    assert len(b.values) == 6


def test_isolation_forest_flags_outlier_and_is_deterministic():
    rng = np.random.default_rng(1)
    m1, m2 = MultivariateNovelty(min_obs=50, refit_every=1000, seed=3), MultivariateNovelty(min_obs=50, refit_every=1000, seed=3)
    for _ in range(200):
        row = rng.normal(0, 1, 3)
        m1.add_baseline(row)
        m2.add_baseline(row)
    assert m1.novelty_percentile([0, 0, 0]) < 60
    # Isolation-forest path lengths saturate for far outliers (the most extreme training points also
    # isolate in very few splits), so a gross outlier lands in the top tail, not necessarily the top 1%.
    assert m1.novelty_percentile([8, -8, 8]) >= 95
    assert m1.novelty_percentile([8, -8, 8]) > m1.novelty_percentile([1, -1, 1])
    assert m1.novelty_percentile([8, -8, 8]) == m2.novelty_percentile([8, -8, 8])


def test_walk_forward_has_no_lookahead_and_requires_sorted_time():
    ts = np.arange(500)
    splits = list(walk_forward_splits(ts, n_splits=4, min_train=100))
    assert len(splits) == 4
    for s in splits:
        assert ts[s.train_idx].max() < ts[s.test_idx].min()
    with pytest.raises(ValueError):
        list(walk_forward_splits(np.array([3, 1, 2] * 100), n_splits=2, min_train=50))


def test_state_rules_and_stale_handling():
    calm = classify_state({"rv": 0.5, "spread": 0.2}, 2.0, True, [])
    assert calm.state == MarketState.CALM
    assert classify_state({"spread": 4.0}, 2.0, True, []).state == MarketState.LIQUIDITY_STRESS
    assert classify_state({"rv": 7.0, "spread": 4.0}, 2.0, True, []).state == MarketState.EXTREME_STRESS
    assert classify_state({"surface_resid": 5.0}, 2.0, True, []).state == MarketState.IV_DISLOCATION
    assert classify_state({"atm_iv": 3.5}, 2.0, True, []).state == MarketState.ELEVATED_VOLATILITY
    assert classify_state({}, 60.0, True, []).state == MarketState.UNKNOWN_OR_STALE_DATA
    assert classify_state({}, 1.0, False, []).state == MarketState.UNKNOWN_OR_STALE_DATA
    assert classify_state({}, None, True, []).state == MarketState.UNKNOWN_OR_STALE_DATA


def test_historical_gmm_selects_regimes_and_flags_novelty():
    rng = np.random.default_rng(2)
    X = np.vstack([rng.normal([20, 20], 2, (200, 2)), rng.normal([80, 80], 5, (200, 2))])
    m = HistoricalRegimeModel(max_k=4).fit(X, ["rv", "pk"])
    assert m.gmm.n_components >= 2
    lo, hi = m.assess([20, 20]), m.assess([80, 80])
    assert lo["regime"] < hi["regime"]  # regimes ordered by first feature
    assert m.assess([400, 400])["novel"] is True
