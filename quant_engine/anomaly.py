"""Module 5 - Historical baseline & anomaly detection.

* RobustBaseline: rolling median / MAD robust z-scores over strictly past data.
  Updates can be gated (only CALM observations update the baseline) so that a
  persistent stress episode does not silently become the new "normal".
* MultivariateNovelty: scikit-learn IsolationForest fitted only on baseline
  (past) feature vectors; current score expressed as a percentile of the
  training scores. Deterministic (fixed random_state).
* walk_forward_splits: time-ordered train/test splits with an assertion that no
  test timestamp precedes any training timestamp (look-ahead guard).
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Iterator, Optional, Sequence

import numpy as np
from sklearn.ensemble import IsolationForest

MAD_SCALE = 1.4826


class RobustBaseline:
    def __init__(self, maxlen: int = 2000, min_obs: int = 30, scale_floor: float = 1e-9):
        self.values: deque[float] = deque(maxlen=maxlen)
        self.min_obs = min_obs
        self.scale_floor = scale_floor

    def update(self, x: Optional[float]) -> None:
        if x is not None and np.isfinite(x):
            self.values.append(float(x))

    @property
    def ready(self) -> bool:
        return len(self.values) >= self.min_obs

    def stats(self) -> tuple[Optional[float], Optional[float]]:
        if not self.values:
            return None, None
        arr = np.fromiter(self.values, float)
        med = float(np.median(arr))
        mad = float(MAD_SCALE * np.median(np.abs(arr - med)))
        return med, max(mad, self.scale_floor)

    def z(self, x: Optional[float]) -> Optional[float]:
        if x is None or not self.ready or not np.isfinite(x):
            return None
        med, scale = self.stats()
        return (x - med) / scale  # type: ignore[operator]

    def percentile(self, x: Optional[float]) -> Optional[float]:
        if x is None or not self.values:
            return None
        arr = np.fromiter(self.values, float)
        return float((arr < x).mean() * 100)

    def to_dict(self) -> dict:
        med, scale = self.stats()
        return {"n": len(self.values), "median": med, "robust_scale": scale, "ready": self.ready}


class MultivariateNovelty:
    def __init__(self, min_obs: int = 60, refit_every: int = 100, maxlen: int = 3000, seed: int = 7):
        self.rows: deque[np.ndarray] = deque(maxlen=maxlen)
        self.min_obs = min_obs
        self.refit_every = refit_every
        self.seed = seed
        self.model: Optional[IsolationForest] = None
        self.train_scores: Optional[np.ndarray] = None
        self._since_fit = 0
        self.center: Optional[np.ndarray] = None
        self.scale: Optional[np.ndarray] = None

    def add_baseline(self, row: Sequence[float]) -> None:
        r = np.asarray(row, float)
        if np.all(np.isfinite(r)):
            self.rows.append(r)
            self._since_fit += 1
            if len(self.rows) >= self.min_obs and (self.model is None or self._since_fit >= self.refit_every):
                self.fit()

    def fit(self) -> None:
        X = np.vstack(self.rows)
        self.center = np.median(X, axis=0)
        self.scale = np.maximum(MAD_SCALE * np.median(np.abs(X - self.center), axis=0), 1e-9)
        Xs = (X - self.center) / self.scale
        self.model = IsolationForest(n_estimators=150, contamination="auto", random_state=self.seed).fit(Xs)
        self.train_scores = self.model.score_samples(Xs)
        self._since_fit = 0

    def novelty_percentile(self, row: Sequence[float]) -> Optional[float]:
        """Share (%) of baseline observations that look MORE normal than ``row``. 99 = very unusual."""
        if self.model is None or self.train_scores is None:
            return None
        r = np.asarray(row, float)
        if not np.all(np.isfinite(r)):
            return None
        s = self.model.score_samples(((r - self.center) / self.scale).reshape(1, -1))[0]
        return float((self.train_scores > s).mean() * 100)


@dataclass
class Split:
    train_idx: np.ndarray
    test_idx: np.ndarray


def walk_forward_splits(timestamps: Sequence, n_splits: int = 4, min_train: int = 100,
                        gap: int = 0) -> Iterator[Split]:
    """Expanding-window walk-forward splits on time-ordered data (no shuffling)."""
    ts = np.asarray(timestamps)
    if not np.all(ts[1:] >= ts[:-1]):
        raise ValueError("timestamps must be sorted ascending for walk-forward validation")
    n = len(ts)
    if n < min_train + n_splits:
        raise ValueError("not enough observations for the requested splits")
    test_size = (n - min_train) // n_splits
    for i in range(n_splits):
        train_end = min_train + i * test_size
        test_start = train_end + gap
        test_end = n if i == n_splits - 1 else test_start + test_size
        tr = np.arange(0, train_end)
        te = np.arange(test_start, test_end)
        if len(te) == 0:
            continue
        assert ts[tr].max() <= ts[te].min(), "look-ahead leakage: training data after test start"
        yield Split(tr, te)
