"""Module 4 - Options Greeks & exposure engine.

Position Greeks = signed contracts x contract_value x per-underlying Greek
(Delta API Greeks are per 1 BTC/ETH - verified, see RESEARCH.md 2.4).

Stress P&L uses the clearly-labelled second-order Greek approximation
    dP ~= Delta*dS + 0.5*Gamma*dS^2 + Vega*dIV + Theta*dt
with dS in USD, dIV in volatility points, dt in days. It is an approximation,
not an exact pricing or exchange-margin calculation. For transparency, each
scenario is also fully re-priced with Black-Scholes (r=0) at the shocked
spot/IV so the approximation error is visible.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Optional

from data_connectors.schema import ChainSnapshot, OptionQuote, Position
from .black_scholes import bs_price

DEFAULT_SPOT_SHOCKS = (-0.02, -0.01, 0.0, 0.01, 0.02)
DEFAULT_IV_SHOCKS_PTS = (-10.0, -5.0, 0.0, 5.0, 10.0)


@dataclass
class ExposureLine:
    symbol: str
    quantity: float
    underlying_units: float
    delta: float
    gamma: float
    vega: float
    theta: float
    mark: Optional[float]
    iv: Optional[float]
    missing: list[str] = field(default_factory=list)


@dataclass
class Exposure:
    spot: float
    delta: float = 0.0  # underlying units (BTC)
    gamma: float = 0.0  # per USD
    vega: float = 0.0  # USD per vol pt
    theta: float = 0.0  # USD per day
    lines: list[ExposureLine] = field(default_factory=list)
    limitations: list[str] = field(default_factory=list)

    @property
    def delta_usd(self) -> float:
        return self.delta * self.spot

    @property
    def gamma_usd_1pct(self) -> float:
        """P&L convexity term for a 1% spot move: 0.5 * Gamma * (0.01 S)^2."""
        return 0.5 * self.gamma * (0.01 * self.spot) ** 2

    def summary(self) -> dict:
        return {
            "spot": self.spot,
            "delta": self.delta,
            "delta_usd": self.delta_usd,
            "gamma": self.gamma,
            "gamma_usd_1pct": self.gamma_usd_1pct,
            "vega": self.vega,
            "theta": self.theta,
            "limitations": self.limitations,
        }

    def to_dict(self) -> dict:
        d = self.summary()
        d["lines"] = [l.__dict__ for l in self.lines]
        return d


def aggregate(positions: list[Position], snap: ChainSnapshot) -> Exposure:
    quotes = {q.symbol: q for q in snap.quotes}
    exp = Exposure(spot=snap.spot)
    for p in positions:
        q = quotes.get(p.symbol)
        if q is None:
            exp.limitations.append(f"{p.symbol}: no market data - excluded from aggregation")
            continue
        units = p.quantity * q.contract_value
        missing = [g for g in ("delta", "gamma", "vega", "theta") if getattr(q, g) is None]
        line = ExposureLine(
            p.symbol, p.quantity, units,
            (q.delta or 0.0) * units, (q.gamma or 0.0) * units, (q.vega or 0.0) * units, (q.theta or 0.0) * units,
            q.mark_price, q.mark_iv, missing,
        )
        if missing:
            exp.limitations.append(f"{p.symbol}: API greeks missing {missing}; treated as unavailable (0) - review")
        exp.lines.append(line)
        exp.delta += line.delta
        exp.gamma += line.gamma
        exp.vega += line.vega
        exp.theta += line.theta
    return exp


def combine(a: Exposure, b: Exposure) -> Exposure:
    return Exposure(a.spot, a.delta + b.delta, a.gamma + b.gamma, a.vega + b.vega, a.theta + b.theta,
                    a.lines + b.lines, a.limitations + b.limitations)


def taylor_pnl(e: Exposure, ds_pct: float, div_pts: float, dt_days: float) -> float:
    dS = e.spot * ds_pct
    return e.delta * dS + 0.5 * e.gamma * dS * dS + e.vega * div_pts + e.theta * dt_days


def full_reval_pnl(positions: list[Position], snap: ChainSnapshot, ds_pct: float, div_pts: float,
                   dt_days: float, now: datetime) -> Optional[float]:
    quotes = {q.symbol: q for q in snap.quotes}
    total = 0.0
    S1 = snap.spot * (1 + ds_pct)
    t1 = now + timedelta(days=dt_days)
    for p in positions:
        q: Optional[OptionQuote] = quotes.get(p.symbol)
        if q is None or q.mark_iv is None:
            return None
        call = q.option_type.value == "call"
        T0, T1 = q.tte_years(now), q.tte_years(t1)
        v0 = bs_price(snap.spot, q.strike, T0, q.mark_iv, call)
        v1 = bs_price(S1, q.strike, T1, max(q.mark_iv + div_pts / 100, 0.01), call)
        total += (v1 - v0) * p.quantity * q.contract_value
    return total


def stress_grid(positions: list[Position], snap: ChainSnapshot, now: datetime,
                spot_shocks=DEFAULT_SPOT_SHOCKS, iv_shocks=DEFAULT_IV_SHOCKS_PTS, dt_days: float = 0.0) -> dict:
    e = aggregate(positions, snap)
    cells = []
    worst = None
    for ds in spot_shocks:
        for dv in iv_shocks:
            approx = taylor_pnl(e, ds, dv, dt_days)
            full = full_reval_pnl(positions, snap, ds, dv, dt_days, now)
            cell = {"ds_pct": ds * 100, "div_pts": dv, "dt_days": dt_days, "pnl_greek_approx": approx,
                    "pnl_full_reval": full, "approx_error": (approx - full) if full is not None else None}
            cells.append(cell)
            if worst is None or approx < worst["pnl_greek_approx"]:
                worst = cell
    theta_only = [{"dt_days": d, "pnl": taylor_pnl(e, 0, 0, d)} for d in (1, 3, 7)]
    return {
        "method": "second-order Greek approximation dP = D*dS + 0.5*G*dS^2 + V*dIV + Th*dt (dS USD, dIV vol pts, dt days); "
                  "full Black-Scholes (r=0) re-pricing shown for comparison. Not an exchange margin calculation.",
        "exposure": e.summary(),
        "cells": cells,
        "worst": worst,
        "time_decay": theta_only,
    }
