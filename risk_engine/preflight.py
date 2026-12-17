"""Trade preflight: gather a complete, serialisable input snapshot, then decide().

The gathering step is the only impure part (it reads the latest monitor state,
order book and portfolio). Everything it reads is copied into PreflightInputs,
which is stored in the audit log; ``decide`` is then a pure function, so the
decision can be reproduced exactly from the audit record.
"""
from __future__ import annotations

from datetime import datetime
from typing import Optional

from data_connectors.schema import ChainSnapshot, OptionQuote, OrderBook, Position, ProposedTrade
from quant_engine.greeks import aggregate, combine, taylor_pnl
from quant_engine.liquidity import simulate_market_fill
from quant_engine.monitor import MarketMonitor, MonitorOutput
from quant_engine.surface import build_surface
from .config import PolicyConfig
from .policy import (
    Assessment,
    ContractInputs,
    ExposureInputs,
    LiquidityInputs,
    MarketInputs,
    PreflightInputs,
    decide,
)


def default_mock_portfolio(snap: ChainSnapshot, now: datetime) -> list[Position]:
    """Clearly-labelled SIMULATED mock book: short ~25-delta strangle (~2d) + long ~28d ATM straddle.

    Chosen deterministically from the chain by delta so it exists for BTC and ETH.
    """
    exps = [e for e in snap.expiries() if (e - now).total_seconds() / 86400 >= 0.75]
    if not exps:
        return []
    near = min(exps, key=lambda e: abs((e - now).total_seconds() / 86400 - 2))
    far = max(exps)

    def pick(expiry, typ, target):
        cands = [q for q in snap.quotes if q.expiry == expiry and q.option_type.value == typ and q.delta is not None]
        return min(cands, key=lambda q: abs(q.delta - target)).symbol if cands else None

    scale = 1.0 if snap.underlying == "BTC" else 30.0  # similar USD notional for ETH
    legs = [
        (pick(near, "call", 0.25), -3000 * scale),   # short ~25d call  (~2 days)
        (pick(near, "put", -0.25), -3000 * scale),   # short ~25d put   (~2 days)
        (pick(far, "call", 0.50), 1500 * scale),     # long ATM straddle (~28 days) as vega hedge
        (pick(far, "put", -0.50), 1500 * scale),
    ]
    return [Position(s, q) for s, q in legs if s]


def stress_worst(exposure, cfg: PolicyConfig) -> float:
    return min(taylor_pnl(exposure, ds / 100.0, dv, 0.0) for ds in cfg.stress_spot_pct for dv in cfg.stress_iv_pts)


def exposure_dict(e) -> dict[str, float]:
    return {"delta": e.delta, "delta_usd": e.delta_usd, "gamma": e.gamma, "gamma_usd_1pct": e.gamma_usd_1pct,
            "vega": e.vega, "theta": e.theta}


def gather_inputs(
    request_id: str,
    trade: ProposedTrade,
    snap: ChainSnapshot,
    mon: MarketMonitor,
    mout: MonitorOutput,
    positions: list[Position],
    cfg: PolicyConfig,
    now: datetime,
    book: Optional[OrderBook] = None,
    paused: bool = False,
    smiles: Optional[dict] = None,
) -> PreflightInputs:
    """``smiles`` optionally maps expiry -> SmileFit so many candidate trades can share one fit."""
    q: Optional[OptionQuote] = next((x for x in snap.quotes if x.symbol == trade.symbol), None)
    if q is None:
        raise KeyError(f"unknown or unquoted contract {trade.symbol}")
    # contract IV residual vs its fitted smile
    res_pts = res_z = None
    smile = (smiles or {}).get(q.expiry)
    if smile is None and mout.surface is not None:
        smile = next((s for s in mout.surface.smiles if s.expiry == q.expiry), None)
    if smile is None:
        smile = build_surface(snap, now, expiries=[q.expiry]).smiles[0]
    pt = next((p for p in smile.points if p.symbol == q.symbol), None)
    if pt is not None:
        res_pts, res_z = pt.residual_pts, pt.residual_z
    elif smile.method != "none" and q.mark_iv is not None:
        import math

        fit_iv = smile.iv_at(math.log(q.strike / smile.forward))
        if fit_iv:
            res_pts = (q.mark_iv - fit_iv) * 100  # ITM leg: residual only, no z (not in fit set)
    book = book or snap.books.get(q.symbol)
    if book is None:
        fill = {"requested": trade.quantity, "filled": 0.0, "unfilled": trade.quantity, "fully_filled": False,
                "vwap": None, "slippage_vs_mid_bps": None, "warnings": ["NO_ORDER_BOOK"]}
        book_src, book_age = "unavailable", None
    else:
        fe = simulate_market_fill(book, trade.side, trade.quantity, q.contract_value, q.mark_price,
                                  price_band=(q.price_band_lower, q.price_band_upper), vega=q.vega)
        fill = fe.to_dict()
        book_src = f"{book.source.value} L2 ({len(book.bids)}x{len(book.asks)} levels)"
        book_age = now.timestamp() - book.timestamp_us / 1e6 if book.timestamp_us else None
    spread_z, depth_z = mon.contract_z(q)
    pre = aggregate(positions, snap)
    inc = aggregate([Position(trade.symbol, trade.signed_qty)], snap)
    post = combine(pre, inc)
    existing = sum(p.quantity for p in positions if p.symbol == trade.symbol)
    st = mout.state
    return PreflightInputs(
        request_id=request_id,
        symbol=trade.symbol,
        side=trade.side,
        quantity=trade.quantity,
        contract=ContractInputs(
            symbol=q.symbol, option_type=q.option_type.value, strike=q.strike, expiry=q.expiry.isoformat(),
            tte_days=q.tte_years(now) * 365, mark=q.mark_price, mark_iv=q.mark_iv, best_bid=q.best_bid,
            best_ask=q.best_ask, delta=q.delta, gamma=q.gamma, vega=q.vega, theta=q.theta,
            contract_value=q.contract_value, trading_status=q.trading_status, residual_pts=res_pts,
            residual_z=res_z, iv_spread_pts=q.iv_spread_pts,
        ),
        market=MarketInputs(
            underlying=snap.underlying, spot=snap.spot, source=snap.source.value, as_of=snap.as_of.isoformat(),
            state=st.state.value, state_reasons=st.reasons, z=mout.z, feature_values=mout.features,
            baseline_medians=mon.baseline_medians(), data_age_s=mout.data_age_s, connected=mout.connected,
            recent_drifts=[d.to_dict() for d in mout.recent_drifts], novelty_pct=mout.novelty_pct,
            regime=mout.regime, model_confidence=mout.model_confidence,
            confidence_components=mout.confidence_components,
            atm_iv=mout.features.get("atm_iv"), rr25=mout.features.get("rr25"),
        ),
        liquidity=LiquidityInputs(fill=fill, spread_bps=q.spread_bps, spread_z=spread_z, depth_z=depth_z,
                                  book_source=book_src, book_age_s=book_age),
        exposure=ExposureInputs(
            pre=exposure_dict(pre), incremental=exposure_dict(inc), post=exposure_dict(post),
            stress_worst_pre=stress_worst(pre, cfg), stress_worst_post=stress_worst(post, cfg),
            existing_qty=existing, limitations=pre.limitations + inc.limitations,
        ),
        paused=paused,
    )


def run_preflight(*args, cfg: PolicyConfig, **kw) -> tuple[PreflightInputs, Assessment]:
    inputs = gather_inputs(*args, cfg=cfg, **kw)
    return inputs, decide(inputs, cfg)
