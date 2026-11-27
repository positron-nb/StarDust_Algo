"""Read-only client for Delta Exchange India public REST endpoints.

Only documented public endpoints are used (no authentication, no order
placement). Rate limits (docs: 20,000 weight / 5-minute window, tickers,
products, orderbook and candles weigh 3) are respected with a client-side
weight budget, and HTTP 429 responses honour ``X-RATE-LIMIT-RESET``.
"""
from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from typing import Any, Optional

import httpx

from .normalize import l2_to_book, tickers_to_chain
from .schema import ChainSnapshot, DataSource, OrderBook

log = logging.getLogger("aegis.delta_rest")

INDIA_REST_BASE = "https://api.india.delta.exchange"
TESTNET_REST_BASE = "https://cdn-ind.testnet.deltaex.org"

ENDPOINT_WEIGHT = {
    "/v2/tickers": 3,
    "/v2/products": 3,
    "/v2/l2orderbook": 3,
    "/v2/history/candles": 3,
}
WINDOW_SECONDS = 300
DEFAULT_QUOTA = 20_000


class DeltaAPIError(RuntimeError):
    def __init__(self, message: str, status: Optional[int] = None, retryable: bool = False):
        super().__init__(message)
        self.status = status
        self.retryable = retryable


@dataclass
class WeightBudget:
    """Client-side mirror of Delta's fixed 5-minute weight window."""

    quota: int = DEFAULT_QUOTA
    safety_fraction: float = 0.5  # never use more than half the documented quota
    window_start: float = field(default_factory=time.monotonic)
    used: int = 0

    def consume(self, weight: int) -> None:
        now = time.monotonic()
        if now - self.window_start >= WINDOW_SECONDS:
            self.window_start, self.used = now, 0
        if self.used + weight > self.quota * self.safety_fraction:
            raise DeltaAPIError("client-side rate budget exhausted; backing off", status=429, retryable=True)
        self.used += weight


class DeltaRestClient:
    def __init__(
        self,
        base_url: str = INDIA_REST_BASE,
        timeout: float = 10.0,
        max_retries: int = 3,
        transport: Optional[httpx.BaseTransport] = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.max_retries = max_retries
        self.budget = WeightBudget()
        self._client = httpx.Client(
            base_url=self.base_url,
            timeout=timeout,
            headers={"Accept": "application/json", "User-Agent": "delta-aegis-prototype/0.1 (read-only)"},
            transport=transport,
        )

    def close(self) -> None:
        self._client.close()

    # -- low level ---------------------------------------------------------
    def _get(self, path: str, params: Optional[dict] = None) -> Any:
        weight = next((w for p, w in ENDPOINT_WEIGHT.items() if path.startswith(p)), 1)
        last_err: Optional[Exception] = None
        for attempt in range(self.max_retries):
            self.budget.consume(weight)
            try:
                r = self._client.get(path, params=params)
            except httpx.HTTPError as e:  # network failure, timeout, DNS ...
                last_err = DeltaAPIError(f"network error on {path}: {e}", retryable=True)
                time.sleep(min(2 ** attempt * 0.5, 4))
                continue
            if r.status_code == 429:
                reset_ms = float(r.headers.get("X-RATE-LIMIT-RESET", "1000"))
                last_err = DeltaAPIError("rate limited by Delta (429)", status=429, retryable=True)
                time.sleep(min(reset_ms / 1000.0, 5))
                continue
            if r.status_code >= 500:
                last_err = DeltaAPIError(f"server error {r.status_code} on {path}", status=r.status_code, retryable=True)
                time.sleep(min(2 ** attempt * 0.5, 4))
                continue
            try:
                body = r.json()
            except ValueError:
                raise DeltaAPIError(f"non-JSON response from {path}", status=r.status_code)
            if r.status_code != 200 or not isinstance(body, dict) or body.get("success") is not True:
                err = body.get("error") if isinstance(body, dict) else None
                raise DeltaAPIError(f"API error on {path}: {err or r.status_code}", status=r.status_code)
            if "result" not in body:
                raise DeltaAPIError(f"response from {path} missing 'result'")
            return body
        assert last_err is not None
        raise last_err

    # -- endpoints ---------------------------------------------------------
    def option_tickers(self, underlying: str, expiry_ddmmyyyy: Optional[str] = None) -> list[dict]:
        params = {"contract_types": "call_options,put_options", "underlying_asset_symbols": underlying}
        if expiry_ddmmyyyy:
            params["expiry_date"] = expiry_ddmmyyyy
        res = self._get("/v2/tickers", params)["result"]
        if not isinstance(res, list):
            raise DeltaAPIError("tickers result is not a list")
        return res

    def ticker(self, symbol: str) -> dict:
        return self._get(f"/v2/tickers/{symbol}")["result"]

    def l2_orderbook(self, symbol: str, depth: Optional[int] = None) -> dict:
        params = {"depth": depth} if depth else None
        return self._get(f"/v2/l2orderbook/{symbol}", params)["result"]

    def candles(self, symbol: str, resolution: str, start: int, end: int) -> list[dict]:
        """OHLC candles (max 2000 per call per docs). Supports MARK:, OI:, FUNDING: prefixes."""
        res = self._get(
            "/v2/history/candles",
            {"resolution": resolution, "symbol": symbol, "start": start, "end": end},
        )["result"]
        return sorted(res, key=lambda c: c["time"])

    def option_products(self, underlying: str) -> list[dict]:
        out: list[dict] = []
        after = None
        for _ in range(20):
            params = {"contract_types": "call_options,put_options", "states": "live", "page_size": 500}
            if after:
                params["after"] = after
            body = self._get("/v2/products", params)
            out.extend(p for p in body["result"] if (p.get("underlying_asset") or {}).get("symbol") == underlying)
            after = (body.get("meta") or {}).get("after")
            if not after:
                break
        return out

    # -- normalized helpers -------------------------------------------------
    def chain_snapshot(self, underlying: str) -> tuple[ChainSnapshot, list[str]]:
        tickers = self.option_tickers(underlying)
        return tickers_to_chain(tickers, underlying, DataSource.LIVE)

    def book(self, symbol: str) -> OrderBook:
        return l2_to_book(self.l2_orderbook(symbol), DataSource.LIVE)
