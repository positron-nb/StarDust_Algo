"""Historical data importers (Trade Data CSV, OHLC candles, captured chain snapshots).

Delta's Trade Data download page requires an authenticated account; its exact
file layout could not be verified for this prototype (see docs/RESEARCH.md
2.6). The tick importer therefore accepts a configurable column mapping and
validates the result instead of assuming a schema. Everything loaded here is
labelled HISTORICAL.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

import numpy as np
import pandas as pd

from .normalize import l2_to_book, tickers_to_chain
from .schema import ChainSnapshot, DataSource

DEFAULT_TICK_COLUMNS = {
    "timestamp": ["timestamp", "time", "ts", "created_at"],
    "symbol": ["symbol", "product_symbol", "sy"],
    "price": ["price", "p"],
    "size": ["size", "qty", "quantity", "s"],
    "side": ["side", "buyer_role", "r"],
}


@dataclass
class ImportReport:
    rows_in: int = 0
    rows_out: int = 0
    dropped_invalid: int = 0
    dropped_duplicates: int = 0
    out_of_order_fixed: int = 0
    issues: list[str] = field(default_factory=list)
    source: str = DataSource.HISTORICAL.value

    def to_dict(self) -> dict:
        return self.__dict__.copy()


def _resolve(df: pd.DataFrame, mapping: Optional[dict[str, str]]) -> dict[str, Optional[str]]:
    cols = {c.lower(): c for c in df.columns}
    out: dict[str, Optional[str]] = {}
    for key, candidates in DEFAULT_TICK_COLUMNS.items():
        if mapping and key in mapping:
            out[key] = mapping[key] if mapping[key] in df.columns else None
            continue
        out[key] = next((cols[c] for c in candidates if c in cols), None)
    return out


def _parse_time(series: pd.Series) -> pd.Series:
    """Accept ISO-8601 strings or epoch seconds / milliseconds / microseconds."""
    if np.issubdtype(series.dtype, np.number):
        v = series.astype("float64")
        med = float(np.nanmedian(v)) if len(v) else 0.0
        unit = "us" if med > 1e14 else "ms" if med > 1e11 else "s"
        return pd.to_datetime(v, unit=unit, utc=True, errors="coerce")
    return pd.to_datetime(series, utc=True, errors="coerce", format="ISO8601")


def import_trades_csv(path: str | Path, mapping: Optional[dict[str, str]] = None) -> tuple[pd.DataFrame, ImportReport]:
    df = pd.read_csv(path)
    rep = ImportReport(rows_in=len(df))
    cols = _resolve(df, mapping)
    missing = [k for k in ("timestamp", "price", "size") if cols[k] is None]
    if missing:
        raise ValueError(f"required columns not found: {missing}; columns present: {list(df.columns)}")
    out = pd.DataFrame(
        {
            "timestamp": _parse_time(df[cols["timestamp"]]),
            "symbol": df[cols["symbol"]].astype(str) if cols["symbol"] else "UNKNOWN",
            "price": pd.to_numeric(df[cols["price"]], errors="coerce"),
            "size": pd.to_numeric(df[cols["size"]], errors="coerce"),
        }
    )
    if cols["side"]:
        out["side"] = df[cols["side"]].astype(str).str.lower()
    valid = out["timestamp"].notna() & (out["price"] > 0) & (out["size"] > 0)
    rep.dropped_invalid = int((~valid).sum())
    out = out[valid]
    if not out["timestamp"].is_monotonic_increasing:
        rep.out_of_order_fixed = int((out["timestamp"].diff().dt.total_seconds() < 0).sum())
        out = out.sort_values("timestamp", kind="stable")
    before = len(out)
    out = out.drop_duplicates()
    rep.dropped_duplicates = before - len(out)
    rep.rows_out = len(out)
    if rep.dropped_invalid:
        rep.issues.append(f"{rep.dropped_invalid} rows had missing/invalid timestamp, price or size")
    out["source"] = DataSource.HISTORICAL.value
    return out.reset_index(drop=True), rep


def import_candles(path_or_records: str | Path | list[dict]) -> pd.DataFrame:
    """Load OHLC candles from a CSV/JSON file or the raw /v2/history/candles result."""
    if isinstance(path_or_records, list):
        df = pd.DataFrame(path_or_records)
    else:
        p = Path(path_or_records)
        if p.suffix == ".json":
            body = json.loads(p.read_text())
            df = pd.DataFrame(body["result"] if isinstance(body, dict) and "result" in body else body)
        else:
            df = pd.read_csv(p)
    need = {"time", "open", "high", "low", "close"}
    if not need.issubset(df.columns):
        raise ValueError(f"candles need columns {need}, got {list(df.columns)}")
    df = df.copy()
    df["timestamp"] = _parse_time(df["time"])
    for c in ("open", "high", "low", "close"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df = df.dropna(subset=["timestamp", "close"]).sort_values("timestamp").drop_duplicates("timestamp")
    df["source"] = DataSource.HISTORICAL.value
    return df.reset_index(drop=True)


def load_captured_chain(directory: str | Path, underlying: str = "BTC") -> tuple[ChainSnapshot, dict]:
    """Load a chain + order books captured from the live public API by capture.py."""
    d = Path(directory)
    manifest = json.loads((d / "manifest.json").read_text())
    tick = json.loads((d / f"tickers_{underlying}.json").read_text())
    settle = manifest.get("settlement_times", {}).get(underlying, {})
    snap, _warn = tickers_to_chain(tick["result"], underlying, DataSource.HISTORICAL, settle)
    snap.note = f"Captured from {manifest['base_url']} at {manifest['captured_at']}"
    books_dir = d / "books"
    if books_dir.exists():
        for f in books_dir.glob(f"*-{underlying}-*.json"):
            body = json.loads(f.read_text())
            b = l2_to_book(body["result"], DataSource.HISTORICAL)
            snap.books[b.symbol] = b
    return snap, manifest
