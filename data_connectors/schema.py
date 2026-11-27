"""Normalized market-data schema used by every AEGIS module.

Every record carries a ``source`` label so that the UI and the audit trail can
always tell whether an observation is LIVE (Delta public API, now),
HISTORICAL (captured or imported real data) or SIMULATED (seeded generator).

Unit conventions (verified against live Delta India tickers on 2026-11-27, see
docs/RESEARCH.md section 2.4):
  * Greeks are quoted per 1 unit of underlying (1 BTC / 1 ETH), not per contract.
  * delta: dP/dS (dimensionless, per 1 unit of underlying)
  * gamma: d2P/dS2 per 1 USD move of the underlying
  * vega:  USD per 1 volatility point (1% absolute IV change)
  * theta: USD per calendar day
  * IV fields (mark_iv / bid_iv / ask_iv) are decimals (0.49 == 49%).
  * contract_value converts contracts -> units of underlying (0.001 BTC for BTC options).
"""
from __future__ import annotations

from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from enum import Enum
from typing import Optional


class DataSource(str, Enum):
    LIVE = "LIVE"
    HISTORICAL = "HISTORICAL"
    SIMULATED = "SIMULATED"


class OptionType(str, Enum):
    CALL = "call"
    PUT = "put"


@dataclass
class OptionQuote:
    symbol: str
    underlying: str
    option_type: OptionType
    strike: float
    expiry: datetime  # settlement time, UTC
    best_bid: Optional[float]
    best_ask: Optional[float]
    bid_size: Optional[float]  # contracts
    ask_size: Optional[float]  # contracts
    mark_price: Optional[float]
    mark_iv: Optional[float]
    bid_iv: Optional[float]
    ask_iv: Optional[float]
    delta: Optional[float]
    gamma: Optional[float]
    vega: Optional[float]
    theta: Optional[float]
    rho: Optional[float]
    oi_contracts: Optional[float]
    volume: Optional[float]
    spot_price: Optional[float]
    contract_value: float
    timestamp_us: int
    source: DataSource
    product_id: Optional[int] = None
    trading_status: str = "operational"
    price_band_lower: Optional[float] = None
    price_band_upper: Optional[float] = None

    @property
    def mid(self) -> Optional[float]:
        if self.best_bid is None or self.best_ask is None:
            return None
        if self.best_bid <= 0 or self.best_ask <= 0 or self.best_ask < self.best_bid:
            return None
        return 0.5 * (self.best_bid + self.best_ask)

    @property
    def spread_bps(self) -> Optional[float]:
        m = self.mid
        if m is None or m <= 0:
            return None
        return (self.best_ask - self.best_bid) / m * 1e4  # type: ignore[operator]

    @property
    def iv_spread_pts(self) -> Optional[float]:
        """Bid/ask spread expressed in volatility points."""
        if self.bid_iv is None or self.ask_iv is None:
            return None
        return (self.ask_iv - self.bid_iv) * 100.0

    def tte_years(self, now: datetime) -> float:
        return max((self.expiry - now).total_seconds(), 0.0) / (365.0 * 24 * 3600)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["option_type"] = self.option_type.value
        d["expiry"] = self.expiry.isoformat()
        d["source"] = self.source.value
        d["mid"] = self.mid
        d["spread_bps"] = self.spread_bps
        d["iv_spread_pts"] = self.iv_spread_pts
        return d


@dataclass
class BookLevel:
    price: float
    size: float  # contracts


@dataclass
class OrderBook:
    symbol: str
    bids: list[BookLevel]  # best first (descending price)
    asks: list[BookLevel]  # best first (ascending price)
    timestamp_us: int
    source: DataSource

    def best_bid(self) -> Optional[float]:
        return self.bids[0].price if self.bids else None

    def best_ask(self) -> Optional[float]:
        return self.asks[0].price if self.asks else None

    def mid(self) -> Optional[float]:
        b, a = self.best_bid(), self.best_ask()
        if b is None or a is None or a < b:
            return None
        return 0.5 * (a + b)

    def to_dict(self) -> dict:
        return {
            "symbol": self.symbol,
            "bids": [[l.price, l.size] for l in self.bids],
            "asks": [[l.price, l.size] for l in self.asks],
            "timestamp_us": self.timestamp_us,
            "source": self.source.value,
        }


@dataclass
class ChainSnapshot:
    """A full options chain for one underlying at one point in time."""

    underlying: str
    spot: float
    timestamp_us: int
    source: DataSource
    quotes: list[OptionQuote] = field(default_factory=list)
    books: dict[str, OrderBook] = field(default_factory=dict)
    note: str = ""

    @property
    def as_of(self) -> datetime:
        return datetime.fromtimestamp(self.timestamp_us / 1e6, tz=timezone.utc)

    def expiries(self) -> list[datetime]:
        return sorted({q.expiry for q in self.quotes})


@dataclass
class Position:
    symbol: str
    quantity: float  # signed contracts: + long, - short
    entry_price: Optional[float] = None


@dataclass
class ProposedTrade:
    symbol: str
    side: str  # "buy" | "sell"
    quantity: float  # contracts, positive
    order_type: str = "market"
    limit_price: Optional[float] = None

    @property
    def signed_qty(self) -> float:
        return self.quantity if self.side == "buy" else -self.quantity


def utc_now() -> datetime:
    return datetime.now(timezone.utc)
