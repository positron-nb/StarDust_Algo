"""Capture a reproducible HISTORICAL snapshot from Delta Exchange India public APIs.

Usage:  python -m data_connectors.capture --out data/captured

Saves raw, unmodified API responses (tickers, near-ATM L2 books, candles) plus a
manifest with the capture timestamp and endpoints, so analyses are reproducible
offline. No authentication is used and no orders are sent.
"""
from __future__ import annotations

import argparse
import json
import time
from datetime import datetime, timezone
from pathlib import Path

from .delta_rest import INDIA_REST_BASE, DeltaRestClient


def capture(out: Path, underlyings=("BTC", "ETH"), books_per_underlying: int = 24) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    (out / "books").mkdir(exist_ok=True)
    (out / "candles").mkdir(exist_ok=True)
    c = DeltaRestClient()
    manifest: dict = {
        "base_url": INDIA_REST_BASE,
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "label": "HISTORICAL (captured from live public API; raw responses, unmodified)",
        "files": [],
        "settlement_times": {},
    }
    now = int(time.time())
    for und in underlyings:
        tick = c._get("/v2/tickers", {"contract_types": "call_options,put_options", "underlying_asset_symbols": und})
        (out / f"tickers_{und}.json").write_text(json.dumps(tick))
        manifest["files"].append(f"tickers_{und}.json")
        prods = c.option_products(und)
        manifest["settlement_times"][und] = {p["symbol"]: p["settlement_time"] for p in prods}
        # choose liquid near-ATM contracts across the three nearest expiries
        res = [t for t in tick["result"] if t.get("quotes", {}).get("best_bid") and t.get("quotes", {}).get("best_ask")]
        spot = float(res[0]["spot_price"]) if res else 0
        exps = sorted({t["symbol"].split("-")[-1] for t in res}, key=lambda e: (e[4:6], e[2:4], e[0:2]))[:3]
        chosen = []
        for e in exps:
            cands = sorted((t for t in res if t["symbol"].endswith(e)), key=lambda t: abs(float(t["strike_price"]) - spot))
            chosen += [t["symbol"] for t in cands[: books_per_underlying // 3]]
        for sym in chosen:
            body = c._get(f"/v2/l2orderbook/{sym}")
            (out / "books" / f"{sym}.json").write_text(json.dumps(body))
            manifest["files"].append(f"books/{sym}.json")
        perp = f"{und}USD"
        for res_, span in (("1h", 2000 * 3600), ("5m", 2000 * 300)):
            body = c._get("/v2/history/candles", {"resolution": res_, "symbol": perp, "start": now - span, "end": now})
            fn = f"candles/{perp}_{res_}.json"
            (out / fn).write_text(json.dumps(body))
            manifest["files"].append(fn)
        for sym in chosen[:2]:
            body = c._get("/v2/history/candles", {"resolution": "5m", "symbol": f"MARK:{sym}", "start": now - 2 * 86400, "end": now})
            fn = f"candles/MARK_{sym}_5m.json"
            (out / fn).write_text(json.dumps(body))
            manifest["files"].append(fn)
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2))
    c.close()
    return manifest


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data/captured")
    a = ap.parse_args()
    m = capture(Path(a.out))
    print(f"captured {len(m['files'])} files at {m['captured_at']}")
