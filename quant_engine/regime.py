"""Module 3 - Online regime-change detection and market-state classification.

Three complementary layers, chosen for what each does well:
  1. ADWIN (Bifet & Gavalda, 2007) via River - one detector per streaming feature.
     Answers *when* the distribution of a feature changed, with a false-positive
     bound controlled by ``delta``; needs no labels and adapts its window.
  2. Transparent state rules on robust z-scores (vs. the historical baseline) -
     answers *what kind* of change it is, in terms a trader can verify:
     CALM, ELEVATED_VOLATILITY, LIQUIDITY_STRESS, IV_DISLOCATION, EXTREME_STRESS,
     UNKNOWN_OR_STALE_DATA.
  3. Gaussian Mixture regime model fitted on historical feature windows (in the
     spirit of Prakash et al., "Structural clustering of volatility regimes"),
     with the number of regimes chosen by BIC. Used for historical context
     ("current conditions most resemble historical regime #2") and as a
     novelty signal that lowers model confidence. It never lowers a rule-based
     severity.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Optional

import numpy as np
from river import drift
from sklearn.mixture import GaussianMixture


class MarketState(str, Enum):
    CALM = "CALM"
    ELEVATED_VOLATILITY = "ELEVATED_VOLATILITY"
    LIQUIDITY_STRESS = "LIQUIDITY_STRESS"
    IV_DISLOCATION = "IV_DISLOCATION"
    EXTREME_STRESS = "EXTREME_STRESS"
    UNKNOWN_OR_STALE_DATA = "UNKNOWN_OR_STALE_DATA"


STATE_SEVERITY = {
    MarketState.CALM: 0,
    MarketState.ELEVATED_VOLATILITY: 2,
    MarketState.IV_DISLOCATION: 2,
    MarketState.LIQUIDITY_STRESS: 3,
    MarketState.EXTREME_STRESS: 4,
    MarketState.UNKNOWN_OR_STALE_DATA: 4,
}


@dataclass
class DriftEvent:
    step: int
    timestamp_us: int
    feature: str
    value: float
    window_mean: float
    window_width: float

    def to_dict(self) -> dict:
        return self.__dict__.copy()


class ADWINBank:
    """One River ADWIN detector per feature."""

    def __init__(self, features: list[str], delta: float = 0.002, clock: int = 4, grace_period: int = 30,
                 min_window_length: int = 5):
        self.params = dict(delta=delta, clock=clock, grace_period=grace_period, min_window_length=min_window_length)
        self.detectors = {f: drift.ADWIN(**self.params) for f in features}
        self.events: list[DriftEvent] = []

    def update(self, step: int, ts_us: int, values: dict[str, Optional[float]]) -> list[DriftEvent]:
        new = []
        for f, det in self.detectors.items():
            v = values.get(f)
            if v is None or not np.isfinite(v):
                continue
            det.update(float(v))
            if det.drift_detected:
                ev = DriftEvent(step, ts_us, f, float(v), float(det.estimation), float(det.width))
                new.append(ev)
        self.events.extend(new)
        return new

    def recent(self, step: int, lookback: int) -> list[DriftEvent]:
        return [e for e in self.events if step - e.step <= lookback]


@dataclass
class StateDecision:
    state: MarketState
    reasons: list[str] = field(default_factory=list)
    evidence: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {"state": self.state.value, "severity": STATE_SEVERITY[self.state], "reasons": self.reasons,
                "evidence": self.evidence}


@dataclass
class StateThresholds:
    vol_z: float = 3.0
    extreme_vol_z: float = 6.0
    liq_z: float = 3.0
    extreme_liq_z: float = 6.0
    dislocation_z: float = 3.5
    skew_z: float = 3.5
    stale_seconds: float = 15.0


def classify_state(z: dict[str, Optional[float]], data_age_s: Optional[float], connected: bool,
                   recent_drifts: list[DriftEvent], th: StateThresholds = StateThresholds()) -> StateDecision:
    """Deterministic, explainable mapping from robust z-scores to a named market state."""
    reasons: list[str] = []
    ev = {k: (round(v, 2) if v is not None else None) for k, v in z.items()}
    if not connected:
        return StateDecision(MarketState.UNKNOWN_OR_STALE_DATA, ["market data feed disconnected"], ev)
    if data_age_s is None or data_age_s > th.stale_seconds:
        age = "unknown" if data_age_s is None else f"{data_age_s:.0f}s"
        return StateDecision(MarketState.UNKNOWN_OR_STALE_DATA, [f"market data stale (age {age} > {th.stale_seconds:.0f}s)"], ev)

    def zz(key: str) -> float:
        v = z.get(key)
        return v if v is not None else 0.0

    vol_signal = max(zz("rv"), zz("atm_iv"), zz("d_atm_iv"))
    liq_signal = max(zz("spread"), -zz("depth"))
    disl_signal = max(zz("surface_resid"), abs(zz("rr25")), abs(zz("d_rr25")))
    drift_feats = sorted({e.feature for e in recent_drifts})
    if drift_feats:
        reasons.append(f"ADWIN distribution change in: {', '.join(drift_feats)}")
    if vol_signal >= th.extreme_vol_z and liq_signal >= th.liq_z or liq_signal >= th.extreme_liq_z and vol_signal >= th.vol_z:
        reasons.insert(0, f"volatility ({vol_signal:.1f} sigma) and liquidity ({liq_signal:.1f} sigma) stress together")
        return StateDecision(MarketState.EXTREME_STRESS, reasons, ev)
    if liq_signal >= th.liq_z:
        reasons.insert(0, f"liquidity deterioration {liq_signal:.1f} robust-sigma vs baseline")
        return StateDecision(MarketState.LIQUIDITY_STRESS, reasons, ev)
    if disl_signal >= th.dislocation_z:
        reasons.insert(0, f"surface/skew dislocation {disl_signal:.1f} robust-sigma vs baseline")
        return StateDecision(MarketState.IV_DISLOCATION, reasons, ev)
    if vol_signal >= th.vol_z:
        reasons.insert(0, f"volatility elevated {vol_signal:.1f} robust-sigma vs baseline")
        return StateDecision(MarketState.ELEVATED_VOLATILITY, reasons, ev)
    reasons.insert(0, "all monitored features within baseline ranges")
    return StateDecision(MarketState.CALM, reasons, ev)


class HistoricalRegimeModel:
    """GMM over historical feature windows; K chosen by BIC in [1, max_k]."""

    def __init__(self, max_k: int = 4, seed: int = 11):
        self.max_k = max_k
        self.seed = seed
        self.gmm: Optional[GaussianMixture] = None
        self.center = None
        self.scale = None
        self.train_ll: Optional[np.ndarray] = None
        self.feature_names: list[str] = []
        self.regime_profiles: list[dict] = []
        self.bic: dict[int, float] = {}

    def fit(self, X: np.ndarray, feature_names: list[str]) -> "HistoricalRegimeModel":
        X = np.asarray(X, float)
        X = X[np.all(np.isfinite(X), axis=1)]
        if len(X) < 30:
            raise ValueError("need >= 30 historical windows to fit regimes")
        self.feature_names = feature_names
        self.center = np.median(X, axis=0)
        self.scale = np.maximum(1.4826 * np.median(np.abs(X - self.center), axis=0), 1e-9)
        Xs = (X - self.center) / self.scale
        best = None
        for k in range(1, self.max_k + 1):
            g = GaussianMixture(n_components=k, covariance_type="full", random_state=self.seed, n_init=3, reg_covar=1e-4).fit(Xs)
            b = g.bic(Xs)
            self.bic[k] = float(b)
            if best is None or b < best[0]:
                best = (b, g)
        self.gmm = best[1]
        self.train_ll = self.gmm.score_samples(Xs)
        labels = self.gmm.predict(Xs)
        # order regimes by first feature (e.g. realised vol) so ids are interpretable
        order = np.argsort(self.gmm.means_[:, 0])
        self._rank = {int(c): int(r) for r, c in enumerate(order)}
        self.regime_profiles = []
        for c in order:
            members = X[labels == c]
            self.regime_profiles.append({
                "regime": self._rank[int(c)],
                "share": float(len(members) / len(X)),
                "median": {n: float(v) for n, v in zip(feature_names, np.median(members, axis=0))} if len(members) else {},
            })
        return self

    def assess(self, row: list[float]) -> Optional[dict]:
        if self.gmm is None:
            return None
        r = np.asarray(row, float)
        if not np.all(np.isfinite(r)):
            return None
        xs = ((r - self.center) / self.scale).reshape(1, -1)
        post = self.gmm.predict_proba(xs)[0]
        ll = float(self.gmm.score_samples(xs)[0])
        c = int(np.argmax(post))
        pct = float((self.train_ll < ll).mean() * 100)
        return {
            "regime": self._rank[c],
            "posterior": float(post[c]),
            "loglik_percentile": pct,
            "novel": pct < 1.0,
            "n_regimes": int(self.gmm.n_components),
        }
