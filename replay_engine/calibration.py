"""Calibrate the simulator from a real captured Delta snapshot (HISTORICAL).

Extracts, from data/captured (raw public API responses):
  * SVI parameters per tenor (fitted by quant_engine.surface)
  * median near-ATM IV bid/ask spread (vol points)
  * order-book shape: median top-of-book size, level count, level spacing in
    units of the touch spread
Falls back to documented defaults if the capture is missing. The calibration
record always states its provenance.
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

import numpy as np

from data_connectors.csv_import import load_captured_chain
from quant_engine.surface import build_surface

ROOT = Path(__file__).resolve().parents[1]
CAPTURE_DIR = ROOT / "data" / "captured"

DEFAULT_CAL = {
    "provenance": "DEFAULT (no capture found) - generic parameters, not from Delta data",
    "spot": 62000.0,
    "tenors": [
        {"tte_days": 1.0, "svi": {"a": 0.0000, "b": 0.0040, "rho": -0.10, "m": 0.0, "sigma": 0.020}},
        {"tte_days": 7.0, "svi": {"a": 0.0010, "b": 0.0150, "rho": -0.25, "m": 0.0, "sigma": 0.060}},
        {"tte_days": 28.0, "svi": {"a": 0.0050, "b": 0.0400, "rho": -0.30, "m": 0.0, "sigma": 0.100}},
    ],
    "iv_spread_pts": 1.6,
    "top_size": 8000.0,
    "levels": 10,
    "level_gap_in_spreads": 0.35,
    "size_growth": 0.12,
}


@lru_cache(maxsize=4)
def calibrate(underlying: str = "BTC") -> dict:
    if not (CAPTURE_DIR / "manifest.json").exists():
        return DEFAULT_CAL
    snap, manifest = load_captured_chain(CAPTURE_DIR, underlying)
    surf = build_surface(snap)
    tenors = [
        {"tte_days": s.tte * 365, "svi": s.params, "atm_iv": s.atm_iv, "rmse_pts": s.rmse_pts,
         "k_min": s.k_min, "k_max": s.k_max}
        for s in surf.smiles if s.method == "svi" and s.tte * 365 >= 0.9
    ]
    near = [q for q in snap.quotes if q.delta is not None and 0.25 <= abs(q.delta) <= 0.75
            and q.iv_spread_pts is not None and q.bid_iv and q.bid_iv > 0.05 and q.tte_years(snap.as_of) * 365 >= 0.9]
    iv_spread = float(np.median([q.iv_spread_pts for q in near])) if near else DEFAULT_CAL["iv_spread_pts"]
    tops, nlev, gaps, growth = [], [], [], []
    for b in snap.books.values():
        if len(b.bids) < 3 or len(b.asks) < 3 or b.mid() is None:
            continue
        spread = b.asks[0].price - b.bids[0].price
        if spread <= 0:
            continue
        tops.append(0.5 * (b.bids[0].size + b.asks[0].size))
        near_asks = [l for l in b.asks if l.price <= b.mid() * 1.2]
        nlev.append(len(near_asks))
        if len(near_asks) >= 3:
            gaps.append(np.median(np.diff([l.price for l in near_asks])) / spread)
            sz = np.array([l.size for l in near_asks])
            growth.append(np.median(sz[1:] / sz[:-1]) - 1)
    cal = {
        "provenance": f"Calibrated from HISTORICAL capture {manifest['base_url']} at {manifest['captured_at']}",
        "spot": float(snap.spot),
        "tenors": tenors or DEFAULT_CAL["tenors"],
        "iv_spread_pts": iv_spread,
        "top_size": float(np.median(tops)) if tops else DEFAULT_CAL["top_size"],
        "levels": int(np.median(nlev)) if nlev else DEFAULT_CAL["levels"],
        "level_gap_in_spreads": float(np.clip(np.median(gaps), 0.1, 2.0)) if gaps else DEFAULT_CAL["level_gap_in_spreads"],
        "size_growth": float(np.clip(np.median(growth), -0.3, 0.5)) if growth else DEFAULT_CAL["size_growth"],
    }
    return cal


if __name__ == "__main__":
    print(json.dumps(calibrate("BTC"), indent=2, default=float))
