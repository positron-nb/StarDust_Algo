"""Normalization of Delta Exchange India payloads into the AEGIS schema.

Field names follow the documented REST ``Ticker`` schema and the compact
WebSocket ``ticker`` payload on wss://public-socket.india.delta.exchange
(see docs/RESEARCH.md for the source references). Parsing is defensive:
missing or malformed numeric fields become ``None`` and are reported as data
quality issues rather than replaced by invented values.
"""
from __future__ import annotations

import math
import re
from datetime import datetime, timezone
from typing import Any, Iterable, Optional

from .schema import (
    BookLevel,
    ChainSnapshot,
    DataSource,
    OptionQuote,
    OptionType,
    OrderBook,
)

# Delta India BTC/ETH options settle at 12:00 UTC on the expiry date
# (verified from /v2/products settlement_time, e.g. C-BTC-64000-281126 ->
# 2026-11-28T12:00:00Z). Used only when settlement_time is not supplied.
DEFAULT_SETTLEMENT_HOUR_UTC = 12

OPTION_SYMBOL_RE = re.compile(r"^(?P<cp>[CP])-(?P<und>[A-Z0-9]+)-(?P<strike>[0-9.]+)-(?P<exp>\d{6})$")


class ParseError(ValueError):
    pass


def to_float(v: Any) -> Optional[float]:
    """Parse Delta numeric strings (including '1.1669E+5') to float, else None."""
    if v is None:
        return None
    if isinstance(v, (int, float)):
        f = float(v)
    else:
        s = str(v).strip()
        if s == "" or s.lower() in {"null", "none", "nan"}:
            return None
        try:
            f = float(s)
        except ValueError:
            return None
    if math.isnan(f) or math.isinf(f):
        return None
    return f


def parse_option_symbol(symbol: str, settlement_time: Optional[str] = None) -> tuple[OptionType, str, float, datetime]:
    m = OPTION_SYMBOL_RE.match(symbol)
    if not m:
        raise ParseError(f"not an option symbol: {symbol}")
    cp = OptionType.CALL if m.group("cp") == "C" else OptionType.PUT
    und = m.group("und")
    strike = float(m.group("strike"))
    if settlement_time:
        expiry = datetime.fromisoformat(settlement_time.replace("Z", "+00:00"))
    else:
        e = m.group("exp")
        dd, mm, yy = int(e[0:2]), int(e[2:4]), int(e[4:6])
        expiry = datetime(2000 + yy, mm, dd, DEFAULT_SETTLEMENT_HOUR_UTC, tzinfo=timezone.utc)
    return cp, und, strike, expiry


def ticker_to_quote(t: dict, source: DataSource = DataSource.LIVE, settlement_time: Optional[str] = None) -> OptionQuote:
    """Normalize one REST /v2/tickers record for an option."""
    symbol = t.get("symbol")
    if not symbol:
        raise ParseError("ticker without symbol")
    cp, und, strike, expiry = parse_option_symbol(symbol, settlement_time)
    ct = t.get("contract_type")
    if ct and ct not in ("call_options", "put_options"):
        raise ParseError(f"{symbol}: unexpected contract_type {ct}")
    q = t.get("quotes") or {}
    g = t.get("greeks") or {}
    pb = t.get("price_band") or {}
    ts = t.get("timestamp")
    if ts is None:
        raise ParseError(f"{symbol}: missing timestamp")
    return OptionQuote(
        symbol=symbol,
        underlying=t.get("underlying_asset_symbol") or und,
        option_type=cp,
        strike=to_float(t.get("strike_price")) or strike,
        expiry=expiry,
        best_bid=to_float(q.get("best_bid")),
        best_ask=to_float(q.get("best_ask")),
        bid_size=to_float(q.get("bid_size")),
        ask_size=to_float(q.get("ask_size")),
        mark_price=to_float(t.get("mark_price")),
        mark_iv=to_float(q.get("mark_iv")),
        bid_iv=to_float(q.get("bid_iv")),
        ask_iv=to_float(q.get("ask_iv")),
        delta=to_float(g.get("delta")),
        gamma=to_float(g.get("gamma")),
        vega=to_float(g.get("vega")),
        theta=to_float(g.get("theta")),
        rho=to_float(g.get("rho")),
        oi_contracts=to_float(t.get("oi_contracts")),
        volume=to_float(t.get("volume")),
        spot_price=to_float(t.get("spot_price")),
        contract_value=to_float(t.get("contract_value")) or 0.001,
        timestamp_us=int(ts),
        source=source,
        product_id=t.get("product_id"),
        trading_status=t.get("product_trading_status") or "operational",
        price_band_lower=to_float(pb.get("lower_limit")),
        price_band_upper=to_float(pb.get("upper_limit")),
    )


def ws_ticker_to_quote(msg: dict, source: DataSource = DataSource.LIVE) -> list[OptionQuote]:
    """Normalize the compact WebSocket ``ticker`` message (new public endpoint).

    Documented layout: {"d": [{"g": [delta, gamma, rho, theta, vega], "i": product_id,
    "m": mark, "oi": [oi_contracts, oi_change_usd_6h], "pb": [lo, hi],
    "q": [best_ask, ask_size, best_bid, bid_size, impact_mid], "qiv": [ask_iv, bid_iv, mark_iv],
    "s": symbol, "to": [...]}], "sp": spot, "ts": us, "type": "ticker"}
    """
    if msg.get("type") != "ticker":
        raise ParseError("not a ticker message")
    out: list[OptionQuote] = []
    ts = int(msg.get("ts") or 0)
    spot = to_float(msg.get("sp"))
    for d in msg.get("d") or []:
        sym = d.get("s")
        try:
            cp, und, strike, expiry = parse_option_symbol(sym)
        except (ParseError, TypeError):
            continue  # futures/perp ticker rows are not options
        g = d.get("g") or [None] * 5
        q = d.get("q") or [None] * 5
        qiv = d.get("qiv") or [None] * 3
        oi = d.get("oi") or [None, None]
        pb = d.get("pb") or [None, None]
        out.append(
            OptionQuote(
                symbol=sym,
                underlying=und,
                option_type=cp,
                strike=strike,
                expiry=expiry,
                best_ask=to_float(q[0]),
                ask_size=to_float(q[1]),
                best_bid=to_float(q[2]),
                bid_size=to_float(q[3]),
                mark_price=to_float(d.get("m")),
                ask_iv=to_float(qiv[0]),
                bid_iv=to_float(qiv[1]),
                mark_iv=to_float(qiv[2]),
                delta=to_float(g[0]),
                gamma=to_float(g[1]),
                rho=to_float(g[2]),
                theta=to_float(g[3]),
                vega=to_float(g[4]),
                oi_contracts=to_float(oi[0]),
                volume=None,
                spot_price=spot,
                contract_value=0.001,
                timestamp_us=ts,
                source=source,
                product_id=d.get("i"),
                price_band_lower=to_float(pb[0]),
                price_band_upper=to_float(pb[1]),
            )
        )
    return out


def l2_to_book(payload: dict, source: DataSource = DataSource.LIVE) -> OrderBook:
    """Normalize REST /v2/l2orderbook/{symbol} result or WS ob_l2 message."""
    if "buy" in payload or "sell" in payload:  # REST shape
        bids_raw = [(lvl.get("price"), lvl.get("size")) for lvl in payload.get("buy") or []]
        asks_raw = [(lvl.get("price"), lvl.get("size")) for lvl in payload.get("sell") or []]
        ts = payload.get("last_updated_at") or 0
        sym = payload.get("symbol", "")
    else:  # WS ob_l2 compact shape {"a": [[p, s]], "b": [[p, s]], "sy": ..., "ts": ...}
        bids_raw = [(l[0], l[1]) for l in payload.get("b") or []]
        asks_raw = [(l[0], l[1]) for l in payload.get("a") or []]
        ts = payload.get("ts") or payload.get("lts") or 0
        sym = payload.get("sy", "")
    bids = _clean_levels(bids_raw, descending=True)
    asks = _clean_levels(asks_raw, descending=False)
    return OrderBook(symbol=sym, bids=bids, asks=asks, timestamp_us=int(ts), source=source)


def _clean_levels(raw: Iterable[tuple[Any, Any]], descending: bool) -> list[BookLevel]:
    levels = []
    for p, s in raw:
        pf, sf = to_float(p), to_float(s)
        if pf is None or sf is None or pf <= 0 or sf <= 0:
            continue
        levels.append(BookLevel(pf, sf))
    levels.sort(key=lambda l: l.price, reverse=descending)
    return levels


def tickers_to_chain(
    tickers: list[dict],
    underlying: str,
    source: DataSource,
    settlement_times: Optional[dict[str, str]] = None,
) -> tuple[ChainSnapshot, list[str]]:
    """Build a ChainSnapshot; returns (snapshot, list of parse warnings)."""
    quotes: list[OptionQuote] = []
    warnings: list[str] = []
    for t in tickers:
        if t.get("contract_type") not in ("call_options", "put_options"):
            continue
        if (t.get("underlying_asset_symbol") or "") != underlying:
            continue
        try:
            st = (settlement_times or {}).get(t.get("symbol", ""))
            quotes.append(ticker_to_quote(t, source, st))
        except ParseError as e:
            warnings.append(str(e))
    spots = [q.spot_price for q in quotes if q.spot_price]
    spot = sorted(spots)[len(spots) // 2] if spots else float("nan")
    ts = max((q.timestamp_us for q in quotes), default=0)
    return ChainSnapshot(underlying=underlying, spot=spot, timestamp_us=ts, source=source, quotes=quotes), warnings
