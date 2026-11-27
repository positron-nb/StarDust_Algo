"""Resilient read-only WebSocket client for Delta Exchange India public channels.

Implements the documented connection-health protocol of the new public
endpoint (wss://public-socket.india.delta.exchange):
  * send {"type": "enable_heartbeat"} after connecting; server heartbeats every 30 s
  * if no heartbeat/message arrives for 35 s, drop the connection and reconnect
  * the server disconnects idle connections after 60 s
  * 150 connections / 5 min / IP; on HTTP 429 wait 5-10 minutes before reconnecting
Reconnection uses capped exponential backoff with jitter. Subscriptions are
replayed after every reconnect. Only public market-data channels are used.
"""
from __future__ import annotations

import asyncio
import json
import logging
import random
import time
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Awaitable, Callable, Optional

log = logging.getLogger("aegis.delta_ws")

INDIA_PUBLIC_WS = "wss://public-socket.india.delta.exchange"
TESTNET_PUBLIC_WS = "wss://socket-ind-pub.testnet.deltaex.org"

HEARTBEAT_TIMEOUT_S = 35.0
RATE_LIMIT_BACKOFF_S = 300.0


class FeedStatus(str, Enum):
    IDLE = "IDLE"
    CONNECTING = "CONNECTING"
    CONNECTED = "CONNECTED"
    RECONNECTING = "RECONNECTING"
    STOPPED = "STOPPED"


@dataclass
class Subscription:
    name: str
    symbols: Optional[list[str]] = None

    def to_payload(self) -> dict:
        d: dict[str, Any] = {"name": self.name}
        if self.symbols is not None:
            d["symbols"] = self.symbols
        return d


@dataclass
class FeedHealth:
    status: FeedStatus = FeedStatus.IDLE
    connects: int = 0
    reconnects: int = 0
    last_message_monotonic: Optional[float] = None
    last_heartbeat_monotonic: Optional[float] = None
    last_error: Optional[str] = None
    messages: int = 0
    per_channel_last: dict[str, float] = field(default_factory=dict)

    def seconds_since_message(self) -> Optional[float]:
        if self.last_message_monotonic is None:
            return None
        return time.monotonic() - self.last_message_monotonic


ConnectFn = Callable[[str], Awaitable[Any]]
MessageHandler = Callable[[dict], None]


def backoff_delay(attempt: int, base: float = 1.0, cap: float = 60.0, rng: Optional[random.Random] = None) -> float:
    """Capped exponential backoff with full jitter."""
    r = rng or random
    return r.uniform(0, min(cap, base * (2 ** attempt)))


class DeltaPublicWS:
    def __init__(
        self,
        subscriptions: list[Subscription],
        on_message: MessageHandler,
        url: str = INDIA_PUBLIC_WS,
        connect: Optional[ConnectFn] = None,
        heartbeat_timeout: float = HEARTBEAT_TIMEOUT_S,
        max_backoff: float = 60.0,
    ):
        self.url = url
        self.subscriptions = subscriptions
        self.on_message = on_message
        self.heartbeat_timeout = heartbeat_timeout
        self.max_backoff = max_backoff
        self.health = FeedHealth()
        self._connect = connect or self._default_connect
        self._stop = asyncio.Event()
        self._task: Optional[asyncio.Task] = None

    @staticmethod
    async def _default_connect(url: str):
        import websockets

        return await websockets.connect(url, ping_interval=20, ping_timeout=10, max_size=2**23)

    def start(self) -> asyncio.Task:
        self._stop.clear()
        self._task = asyncio.create_task(self.run_forever())
        return self._task

    async def stop(self) -> None:
        self._stop.set()
        self.health.status = FeedStatus.STOPPED
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass

    async def run_forever(self) -> None:
        attempt = 0
        while not self._stop.is_set():
            self.health.status = FeedStatus.CONNECTING if attempt == 0 else FeedStatus.RECONNECTING
            try:
                ws = await self._connect(self.url)
            except Exception as e:  # connection refused, DNS, 429 ...
                self.health.last_error = f"connect failed: {e}"
                delay = RATE_LIMIT_BACKOFF_S if "429" in str(e) else backoff_delay(attempt, cap=self.max_backoff)
                attempt += 1
                log.warning("WS connect failed (%s); retry in %.1fs", e, delay)
                if await self._sleep_or_stop(delay):
                    return
                continue
            self.health.connects += 1
            if attempt > 0:
                self.health.reconnects += 1
            attempt = 0
            try:
                await self._session(ws)
            except Exception as e:
                self.health.last_error = f"session ended: {e}"
                log.warning("WS session ended: %s", e)
            finally:
                try:
                    await ws.close()
                except Exception:
                    pass
            if self._stop.is_set():
                return
            attempt = 1
            if await self._sleep_or_stop(backoff_delay(attempt, cap=self.max_backoff)):
                return

    async def _sleep_or_stop(self, delay: float) -> bool:
        try:
            await asyncio.wait_for(self._stop.wait(), timeout=delay)
            return True
        except asyncio.TimeoutError:
            return False

    async def _session(self, ws) -> None:
        await ws.send(json.dumps({"type": "enable_heartbeat"}))
        await ws.send(
            json.dumps({"type": "subscribe", "payload": {"channels": [s.to_payload() for s in self.subscriptions]}})
        )
        self.health.status = FeedStatus.CONNECTED
        now = time.monotonic()
        self.health.last_heartbeat_monotonic = now
        while not self._stop.is_set():
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=self.heartbeat_timeout)
            except asyncio.TimeoutError:
                raise ConnectionError(f"no message/heartbeat within {self.heartbeat_timeout}s")
            now = time.monotonic()
            self.health.last_message_monotonic = now
            self.health.messages += 1
            try:
                msg = json.loads(raw)
            except (TypeError, ValueError):
                continue
            mtype = msg.get("type")
            if mtype == "heartbeat":
                self.health.last_heartbeat_monotonic = now
                continue
            if mtype in ("subscriptions", "pong"):
                continue
            if mtype == "error":
                self.health.last_error = str(msg)
                continue
            if mtype:
                self.health.per_channel_last[mtype] = now
            try:
                self.on_message(msg)
            except Exception as e:  # never let a handler bug kill the feed
                log.exception("handler error: %s", e)
