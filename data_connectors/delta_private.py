"""Authenticated Delta Exchange India client (positions + order placement), server-side only.

Signing (docs.delta.exchange, "Signing a Message"): hex HMAC-SHA256 with the API secret over
    method + timestamp + requestPath + queryString + body
with headers api-key, signature, timestamp, User-Agent. Signatures are valid for 5 seconds.
Keys only work from whitelisted Indian IPs.

Safety:
* credentials come only from environment variables (DELTA_API_KEY / DELTA_API_SECRET) and never leave the server;
* ORDER_MODE defaults to "dry_run": the exact signed request is built and returned but not sent;
* "live" must be set explicitly in .env by the account owner; the API layer also refuses BLOCK decisions.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import time
from dataclasses import dataclass
from typing import Optional

import httpx

from .delta_rest import INDIA_REST_BASE, DeltaAPIError


def sign(secret: str, method: str, timestamp: str, path: str, query: str = "", body: str = "") -> str:
    return hmac.new(secret.encode(), (method + timestamp + path + query + body).encode(), hashlib.sha256).hexdigest()


@dataclass
class PrivateConfig:
    api_key: Optional[str]
    api_secret: Optional[str]
    base_url: str
    order_mode: str  # dry_run | live

    @property
    def configured(self) -> bool:
        return bool(self.api_key and self.api_secret)

    @classmethod
    def from_env(cls) -> "PrivateConfig":
        mode = os.environ.get("AEGIS_ORDER_MODE", "dry_run").strip().lower()
        return cls(os.environ.get("DELTA_API_KEY") or None, os.environ.get("DELTA_API_SECRET") or None,
                   os.environ.get("DELTA_BASE_URL", INDIA_REST_BASE).rstrip("/"),
                   mode if mode in ("dry_run", "live") else "dry_run")

    def public(self) -> dict:
        return {"configured": self.configured, "order_mode": self.order_mode, "base_url": self.base_url,
                "key_hint": (self.api_key[:4] + "…") if self.api_key else None}


class DeltaPrivateClient:
    def __init__(self, cfg: PrivateConfig, transport: Optional[httpx.BaseTransport] = None):
        self.cfg = cfg
        self._client = httpx.Client(base_url=cfg.base_url, timeout=10.0, transport=transport)

    def _headers(self, method: str, path: str, query: str = "", body: str = "") -> dict:
        if not self.cfg.configured:
            raise DeltaAPIError("Delta API key not configured (set DELTA_API_KEY and DELTA_API_SECRET in .env)")
        ts = str(int(time.time()))
        return {"api-key": self.cfg.api_key, "timestamp": ts, "signature": sign(self.cfg.api_secret, method, ts, path, query, body),
                "User-Agent": "delta-aegis-python", "Content-Type": "application/json", "Accept": "application/json"}

    def _send(self, method: str, path: str, body: str = "") -> dict:
        r = self._client.request(method, path, content=body or None, headers=self._headers(method, path, "", body))
        try:
            data = r.json()
        except ValueError:
            raise DeltaAPIError(f"non-JSON response from {path} (HTTP {r.status_code})", status=r.status_code)
        if r.status_code != 200 or not data.get("success"):
            raise DeltaAPIError(f"Delta rejected {method} {path}: {data.get('error') or r.status_code}", status=r.status_code)
        return data

    def positions(self) -> list[dict]:
        """Open margined positions: [{'product_symbol', 'size' (signed contracts), 'entry_price', ...}]."""
        return self._send("GET", "/v2/positions/margined")["result"]

    def place_order(self, order: dict) -> dict:
        """Place (live) or rehearse (dry_run) a /v2/orders request. Returns what was sent / would be sent."""
        body = json.dumps(order, separators=(",", ":"))
        if self.cfg.order_mode != "live":
            preview = {"method": "POST", "url": self.cfg.base_url + "/v2/orders", "body": order,
                       "signed": self.cfg.configured,
                       "headers": ["api-key", "timestamp", "signature", "User-Agent", "Content-Type"]}
            msg = ("Dry run: the signed order was built but not sent. Set AEGIS_ORDER_MODE=live in .env to send."
                   if self.cfg.configured else
                   "Dry run: the order was built but not sent (no Delta API key on this server, so it is not signed).")
            return {"sent": False, "mode": "dry_run", "request": preview, "message": msg}
        data = self._send("POST", "/v2/orders", body)
        return {"sent": True, "mode": "live", "result": data.get("result")}

    def close(self) -> None:
        self._client.close()
