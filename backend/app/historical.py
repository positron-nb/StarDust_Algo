"""Historical context from REAL captured Delta data (labelled HISTORICAL).

* realised-vol regimes: GMM (BIC-selected K) over rolling 24h realised and
  Parkinson volatility from the perpetual's 1h candles
* ADWIN change points on the same real series (descriptive, no ground truth)
* walk-forward check that the regime model is only ever fitted on the past
"""
from __future__ import annotations

import math
from functools import lru_cache
from pathlib import Path
from typing import Optional

import numpy as np
import pandas as pd
from river import drift

from data_connectors.csv_import import import_candles
from quant_engine.anomaly import walk_forward_splits
from quant_engine.regime import HistoricalRegimeModel

ROOT = Path(__file__).resolve().parents[2]
CAPTURE = ROOT / "data" / "captured"


def candle_features(df: pd.DataFrame, window: int = 24) -> pd.DataFrame:
    """Annualised rolling realised vol and Parkinson vol (%), from hourly candles."""
    out = df[["timestamp", "open", "high", "low", "close"]].copy()
    r = np.log(out["close"]).diff()
    ann = math.sqrt(365 * 24)
    out["rv"] = r.rolling(window).std() * ann * 100
    hl = np.log(out["high"] / out["low"]) ** 2 / (4 * math.log(2))
    out["parkinson"] = np.sqrt(hl.rolling(window).mean()) * ann * 100
    out["ret_24h"] = np.log(out["close"]).diff(window) * 100
    return out.dropna().reset_index(drop=True)


@lru_cache(maxsize=4)
def historical_context(underlying: str = "BTC") -> dict:
    path = CAPTURE / "candles" / f"{underlying}USD_1h.json"
    if not path.exists():
        return {"available": False, "reason": f"no captured candles at {path}"}
    df = import_candles(path)
    feats = candle_features(df)
    X = feats[["rv", "parkinson"]].to_numpy()
    model = HistoricalRegimeModel(max_k=4).fit(X, ["rv", "parkinson"])
    # walk-forward: refit on expanding past windows, assess the next block (no leakage)
    wf = []
    ts = feats["timestamp"].astype("int64").to_numpy()
    for sp in walk_forward_splits(ts, n_splits=4, min_train=400):
        m = HistoricalRegimeModel(max_k=4).fit(X[sp.train_idx], ["rv", "parkinson"])
        lls = [m.assess(list(x))["loglik_percentile"] for x in X[sp.test_idx]]
        wf.append({
            "train_end": str(feats["timestamp"].iloc[sp.train_idx[-1]]),
            "test_start": str(feats["timestamp"].iloc[sp.test_idx[0]]),
            "test_end": str(feats["timestamp"].iloc[sp.test_idx[-1]]),
            "n_regimes": int(m.gmm.n_components),
            "share_test_novel_pct": float(np.mean(np.array(lls) < 1.0) * 100),
        })
    # ADWIN assumes (roughly) independent observations, so it is run on absolute hourly
    # log-returns (annualised scale), not on the overlapping 24h rolling-vol series,
    # which is strongly autocorrelated and makes ADWIN over-fire.
    absret = (np.abs(np.log(df["close"]).diff()) * math.sqrt(365 * 24) * 100 * math.sqrt(math.pi / 2)).dropna()
    adw = drift.ADWIN(delta=0.002, clock=4, grace_period=48)
    cps = []
    for t, v in zip(df["timestamp"].iloc[absret.index], absret):
        adw.update(float(v))
        if adw.drift_detected:
            cps.append({"timestamp": str(t), "window_mean_vol_proxy": float(adw.estimation)})
    series = [{"t": str(t), "close": float(c), "rv": float(r), "parkinson": float(p)}
              for t, c, r, p in zip(feats["timestamp"], feats["close"], feats["rv"], feats["parkinson"])]
    return {
        "available": True,
        "source": "HISTORICAL",
        "symbol": f"{underlying}USD perpetual, 1h candles (Delta India /v2/history/candles)",
        "from": str(df["timestamp"].iloc[0]),
        "to": str(df["timestamp"].iloc[-1]),
        "n_candles": int(len(df)),
        "rv_percentiles": {p: float(np.percentile(feats["rv"], p)) for p in (5, 25, 50, 75, 95, 99)},
        "regimes": model.regime_profiles,
        "bic": model.bic,
        "adwin_change_points": cps,
        "walk_forward": wf,
        "series": series[:: max(1, len(series) // 500)],
        "_model": model,
    }


def regime_model(underlying: str) -> Optional[HistoricalRegimeModel]:
    ctx = historical_context(underlying)
    return ctx.get("_model") if ctx.get("available") else None


def public_context(underlying: str) -> dict:
    return {k: v for k, v in historical_context(underlying).items() if not k.startswith("_")}
