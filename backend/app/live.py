"""LIVE mode: read-only public Delta Exchange India market data.

* REST polling of the full option chain per underlying (tickers weight 3 -> 2
  underlyings every 10 s = 180 weight / 5 min, ~1% of the documented quota)
* on-demand L2 order books for preflight (cached 3 s)
* WebSocket (public endpoint) for spot_price + product_updates with heartbeat
  monitoring; disruption events mark products non-operational
Any failure marks the feed disconnected/stale; the policy then fails closed.
No API keys, no private endpoints, no order placement.
"""
from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Optional

from data_connectors.delta_rest import DeltaAPIError, DeltaRestClient
from data_connectors.delta_ws import DeltaPublicWS, Subscription
from data_connectors.schema import ChainSnapshot, OrderBook

log = logging.getLogger("aegis.live")

SPOT_INDEX = {"BTC": ".DEXBTUSD", "ETH": ".DEETHUSD"}


@dataclass
class LiveStatus:
    rest_ok: bool = False
    last_poll: Optional[str] = None
    last_error: Optional[str] = None
    polls: int = 0
    failures: int = 0
    ws_status: str = "IDLE"
    ws_last_heartbeat_age_s: Optional[float] = None
    disrupted_products: dict[str, str] = field(default_factory=dict)
    spot_index: dict[str, float] = field(default_factory=dict)


class LiveFeed:
    def __init__(self, underlyings=("BTC", "ETH"), poll_seconds: float = 10.0):
        self.underlyings = list(underlyings)
        self.poll_seconds = poll_seconds
        self.rest = DeltaRestClient()
        self.status = LiveStatus()
        self.snapshots: dict[str, ChainSnapshot] = {}
        self._book_cache: dict[str, tuple[float, OrderBook]] = {}
        self.ws: Optional[DeltaPublicWS] = None

    # ---------------------------------------------------------------- REST
    def poll_once(self, underlying: str) -> Optional[ChainSnapshot]:
        try:
            snap, warnings = self.rest.chain_snapshot(underlying)
            for sym, st in self.status.disrupted_products.items():
                for q in snap.quotes:
                    if q.symbol == sym:
                        q.trading_status = st
            self.snapshots[underlying] = snap
            self.status.rest_ok = True
            self.status.polls += 1
            self.status.last_poll = datetime.now(timezone.utc).isoformat()
            if warnings:
                self.status.last_error = f"{len(warnings)} tickers failed validation (first: {warnings[0]})"
            return snap
        except (DeltaAPIError, Exception) as e:  # network down, 429, schema change ...
            self.status.rest_ok = False
            self.status.failures += 1
            self.status.last_error = str(e)
            log.warning("live poll failed for %s: %s", underlying, e)
            return None

    def book(self, symbol: str) -> Optional[OrderBook]:
        now = time.monotonic()
        c = self._book_cache.get(symbol)
        if c and now - c[0] < 3.0:
            return c[1]
        try:
            b = self.rest.book(symbol)
            self._book_cache[symbol] = (now, b)
            return b
        except Exception as e:
            self.status.last_error = f"order book {symbol}: {e}"
            return None

    # ---------------------------------------------------------------- WS
    def _on_ws(self, msg: dict) -> None:
        t = msg.get("type")
        if t == "spot_price":
            for u, idx in SPOT_INDEX.items():
                if msg.get("sy") == idx and msg.get("p") is not None:
                    self.status.spot_index[u] = float(msg["p"])
        elif t == "product_updates":
            p = msg.get("product") or {}
            if p.get("symbol"):
                st = p.get("trading_status", "operational")
                if st == "operational":
                    self.status.disrupted_products.pop(p["symbol"], None)
                else:
                    self.status.disrupted_products[p["symbol"]] = st

    def start_ws(self) -> None:
        """Must be called from the running asyncio event loop."""
        subs = [Subscription("spot_price", [SPOT_INDEX[u] for u in self.underlyings]), Subscription("product_updates")]
        ws = DeltaPublicWS(subs, self._on_ws)
        ws.start()  # raises RuntimeError outside an event loop; self.ws stays None so it can be retried
        self.ws = ws

    async def stop(self) -> None:
        if self.ws:
            await self.ws.stop()
        self.rest.close()

    def ws_health(self) -> dict:
        if not self.ws:
            return {"status": "IDLE"}
        h = self.ws.health
        hb = (time.monotonic() - h.last_heartbeat_monotonic) if h.last_heartbeat_monotonic else None
        return {"status": h.status.value, "connects": h.connects, "reconnects": h.reconnects,
                "messages": h.messages, "last_error": h.last_error, "heartbeat_age_s": hb}
