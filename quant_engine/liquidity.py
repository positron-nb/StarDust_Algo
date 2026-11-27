"""Module 2 - Liquidity intelligence.

* spread (bps of premium and vol points), depth near touch, order-book imbalance
* order-flow imbalance (OFI) from consecutive L1 updates, following the
  definition in Cont, Kukanov & Stoikov (2014), "The Price Impact of Order Book Events"
* market-order fill simulation by walking the visible book: VWAP, slippage vs mid
  and vs mark, levels consumed. If the order exceeds visible depth the unfilled
  remainder is reported with an uncertainty warning - we never extrapolate a price
  for liquidity we cannot see. Mark price is never treated as executable.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

from data_connectors.schema import OrderBook


@dataclass
class FillEstimate:
    side: str
    requested: float
    filled: float
    unfilled: float
    vwap: Optional[float]
    mid: Optional[float]
    mark: Optional[float]
    slippage_vs_mid_bps: Optional[float]
    slippage_vs_mark_bps: Optional[float]
    slippage_vs_mid_volpts: Optional[float]
    cost_vs_mid_usd: Optional[float]
    levels_consumed: int
    worst_price: Optional[float]
    warnings: list[str] = field(default_factory=list)

    @property
    def fully_filled(self) -> bool:
        return self.unfilled <= 1e-12

    def to_dict(self) -> dict:
        d = self.__dict__.copy()
        d["fully_filled"] = self.fully_filled
        return d


def simulate_market_fill(book: OrderBook, side: str, qty: float, contract_value: float,
                         mark: Optional[float] = None, max_levels: Optional[int] = None,
                         price_band: Optional[tuple[Optional[float], Optional[float]]] = None,
                         vega: Optional[float] = None) -> FillEstimate:
    """Walk the opposite side of the book for a market order of ``qty`` contracts.

    Option prices are per 1 unit of underlying, so USD cost = price * qty * contract_value.
    Slippage is reported in bps of premium and, when ``vega`` (USD per vol pt per unit) is
    given, in volatility points - the natural unit for comparing option execution costs
    across strikes (cheap OTM options always look expensive in bps of premium).
    Levels outside the exchange price band (when supplied) are ignored because orders
    cannot execute there.
    """
    levels = book.asks if side == "buy" else book.bids
    if price_band:
        lo, hi = price_band
        levels = [l for l in levels if (lo is None or l.price >= lo) and (hi is None or l.price <= hi)]
    if max_levels:
        levels = levels[:max_levels]
    mid = book.mid()
    remaining = qty
    notional = 0.0
    filled = 0.0
    consumed = 0
    worst = None
    for lvl in levels:
        if remaining <= 0:
            break
        take = min(remaining, lvl.size)
        notional += take * lvl.price
        filled += take
        remaining -= take
        consumed += 1
        worst = lvl.price
    warnings: list[str] = []
    vwap = notional / filled if filled > 0 else None
    if remaining > 1e-12:
        warnings.append(
            f"INSUFFICIENT_VISIBLE_DEPTH: only {filled:g} of {qty:g} contracts visible; "
            "execution price for the remainder is unknown and is not extrapolated"
        )
    if mid is None:
        warnings.append("NO_TWO_SIDED_MARKET: mid price undefined")
    sgn = 1 if side == "buy" else -1
    slip_mid = (sgn * (vwap - mid) / mid * 1e4) if (vwap and mid) else None
    slip_mark = (sgn * (vwap - mark) / mark * 1e4) if (vwap and mark) else None
    slip_pts = (sgn * (vwap - mid) / vega) if (vwap and mid and vega and vega > 0) else None
    cost_usd = (sgn * (vwap - mid) * filled * contract_value) if (vwap and mid) else None
    return FillEstimate(side, qty, filled, max(remaining, 0.0), vwap, mid, mark, slip_mid, slip_mark,
                        slip_pts, cost_usd, consumed, worst, warnings)


def book_imbalance(book: OrderBook, levels: int = 5) -> Optional[float]:
    """(bid depth - ask depth) / (bid depth + ask depth) over the top N levels, in [-1, 1]."""
    b = sum(l.size for l in book.bids[:levels])
    a = sum(l.size for l in book.asks[:levels])
    if a + b <= 0:
        return None
    return (b - a) / (b + a)


def depth_within(book: OrderBook, pct: float) -> tuple[float, float]:
    """Visible contracts within +/- pct of mid on each side."""
    mid = book.mid()
    if mid is None:
        return 0.0, 0.0
    lo, hi = mid * (1 - pct), mid * (1 + pct)
    return (sum(l.size for l in book.bids if l.price >= lo), sum(l.size for l in book.asks if l.price <= hi))


def ofi_increment(prev: tuple[float, float, float, float], cur: tuple[float, float, float, float]) -> float:
    """Single-event OFI e_n (Cont, Kukanov & Stoikov 2014, eq. for best-quote changes).

    tuples are (bid_price, bid_size, ask_price, ask_size).
    e_n = 1{Pb_n >= Pb_{n-1}} qb_n - 1{Pb_n <= Pb_{n-1}} qb_{n-1}
          - 1{Pa_n <= Pa_{n-1}} qa_n + 1{Pa_n >= Pa_{n-1}} qa_{n-1}
    """
    pb0, qb0, pa0, qa0 = prev
    pb1, qb1, pa1, qa1 = cur
    e = 0.0
    if pb1 >= pb0:
        e += qb1
    if pb1 <= pb0:
        e -= qb0
    if pa1 <= pa0:
        e -= qa1
    if pa1 >= pa0:
        e += qa0
    return e


class OFITracker:
    """Rolling OFI over the last ``window`` L1 updates, normalised by average depth."""

    def __init__(self, window: int = 50):
        self.window = window
        self.prev: Optional[tuple[float, float, float, float]] = None
        self.incs: deque[float] = deque(maxlen=window)
        self.depths: deque[float] = deque(maxlen=window)

    def update(self, bid: float, bid_sz: float, ask: float, ask_sz: float) -> Optional[float]:
        cur = (bid, bid_sz, ask, ask_sz)
        if self.prev is not None:
            self.incs.append(ofi_increment(self.prev, cur))
            self.depths.append(0.5 * (bid_sz + ask_sz))
        self.prev = cur
        return self.value()

    def value(self) -> Optional[float]:
        if not self.incs:
            return None
        d = float(np.mean(self.depths)) or 1.0
        return float(np.sum(self.incs)) / d


@dataclass
class LiquiditySnapshot:
    symbol: str
    mid: Optional[float]
    spread_bps: Optional[float]
    iv_spread_pts: Optional[float]
    top_bid_size: float
    top_ask_size: float
    depth_2pct_bid: float
    depth_2pct_ask: float
    imbalance_5: Optional[float]
    levels_bid: int
    levels_ask: int

    def to_dict(self) -> dict:
        return self.__dict__.copy()


def liquidity_snapshot(book: OrderBook, iv_spread_pts: Optional[float] = None) -> LiquiditySnapshot:
    mid = book.mid()
    spread = None
    if mid and book.best_ask() and book.best_bid():
        spread = (book.best_ask() - book.best_bid()) / mid * 1e4
    db, da = depth_within(book, 0.02)
    return LiquiditySnapshot(
        symbol=book.symbol,
        mid=mid,
        spread_bps=spread,
        iv_spread_pts=iv_spread_pts,
        top_bid_size=book.bids[0].size if book.bids else 0.0,
        top_ask_size=book.asks[0].size if book.asks else 0.0,
        depth_2pct_bid=db,
        depth_2pct_ask=da,
        imbalance_5=book_imbalance(book, 5),
        levels_bid=len(book.bids),
        levels_ask=len(book.asks),
    )


def liquidity_score(spread_z: Optional[float], depth_z: Optional[float], fill: Optional[FillEstimate],
                    slippage_limit_bps: float) -> tuple[float, list[str]]:
    """0 (deep, tight) .. 100 (illiquid). Robust z-scores are versus the historical baseline."""
    parts: list[float] = []
    notes: list[str] = []
    if spread_z is not None:
        parts.append(min(max(spread_z, 0) / 6.0, 1.0))
        if spread_z > 3:
            notes.append(f"spread {spread_z:.1f} robust-sigma wider than baseline")
    if depth_z is not None:
        parts.append(min(max(-depth_z, 0) / 6.0, 1.0))
        if depth_z < -3:
            notes.append(f"visible depth {abs(depth_z):.1f} robust-sigma below baseline")
    if fill is not None:
        if not fill.fully_filled:
            parts.append(1.0)
            notes.append("order larger than visible depth")
        elif fill.slippage_vs_mid_bps is not None:
            parts.append(min(max(fill.slippage_vs_mid_bps, 0) / max(slippage_limit_bps, 1e-9), 1.0))
    if not parts:
        return 50.0, ["insufficient liquidity data"]
    return float(100 * max(parts) * 0.6 + 100 * np.mean(parts) * 0.4), notes
