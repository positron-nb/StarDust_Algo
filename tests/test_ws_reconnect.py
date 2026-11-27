"""WebSocket client: subscription, heartbeat timeout, reconnection with backoff, handler isolation."""
import asyncio
import json
import random

import pytest

from data_connectors.delta_ws import DeltaPublicWS, FeedStatus, Subscription, backoff_delay


class FakeWS:
    def __init__(self, messages, then="hang"):
        self.sent = []
        self.messages = list(messages)
        self.then = then
        self.closed = False

    async def send(self, m):
        self.sent.append(json.loads(m))

    async def recv(self):
        if self.messages:
            await asyncio.sleep(0)
            return self.messages.pop(0)
        if self.then == "hang":
            await asyncio.sleep(3600)
        raise ConnectionError("closed by server")

    async def close(self):
        self.closed = True


def test_backoff_is_capped_and_jittered():
    rng = random.Random(1)
    ds = [backoff_delay(a, base=1, cap=8, rng=rng) for a in range(10)]
    assert all(0 <= d <= 8 for d in ds)


@pytest.mark.asyncio
async def test_reconnects_after_connect_failure_and_heartbeat_timeout():
    received = []
    attempts = {"n": 0}
    sockets = []

    async def connect(url):
        attempts["n"] += 1
        if attempts["n"] == 1:
            raise OSError("connection refused")
        if attempts["n"] == 2:  # connects, sends a heartbeat, then goes silent -> heartbeat timeout
            ws = FakeWS([json.dumps({"type": "heartbeat"})], then="hang")
        else:
            ws = FakeWS([json.dumps({"type": "ob_l1", "sy": "BTCUSD", "ap": "1", "bp": "0.9"})], then="hang")
        sockets.append(ws)
        return ws

    client = DeltaPublicWS([Subscription("ob_l1", ["BTCUSD"]), Subscription("product_updates")], received.append,
                           connect=connect, heartbeat_timeout=0.2, max_backoff=0.05)
    client.start()
    for _ in range(100):
        await asyncio.sleep(0.05)
        if received:
            break
    await client.stop()
    assert received and received[0]["type"] == "ob_l1"
    assert attempts["n"] >= 3 and client.health.reconnects >= 1
    # every session re-enables heartbeat and replays the subscriptions
    for ws in sockets:
        assert ws.sent[0] == {"type": "enable_heartbeat"}
        assert ws.sent[1]["type"] == "subscribe"
        assert [c["name"] for c in ws.sent[1]["payload"]["channels"]] == ["ob_l1", "product_updates"]
    assert client.health.status == FeedStatus.STOPPED


@pytest.mark.asyncio
async def test_handler_exception_does_not_kill_feed():
    got = []

    def handler(m):
        got.append(m)
        if len(got) == 1:
            raise ValueError("bug in handler")

    async def connect(url):
        return FakeWS([json.dumps({"type": "trades", "n": 1}), "not json", json.dumps({"type": "trades", "n": 2})], then="hang")

    c = DeltaPublicWS([Subscription("trades", ["BTCUSD"])], handler, connect=connect, heartbeat_timeout=5)
    c.start()
    for _ in range(40):
        await asyncio.sleep(0.02)
        if len(got) >= 2:
            break
    await c.stop()
    assert [m["n"] for m in got] == [1, 2]
