"""Streaming market monitor: features -> baselines -> drift -> state -> confidence.

Feature set (per underlying, per snapshot):
  rv            realised vol of the underlying (annualised %, rolling 60 obs)
  atm_iv        front-expiry ATM implied vol from the fitted smile (vol %)
  d_atm_iv      change in atm_iv over the last 6 snapshots (vol pts)
  rr25          25-delta risk reversal of the ~7d smile (vol pts)
  d_rr25        change in rr25 over the last 6 snapshots (vol pts)
  spread        median near-ATM bid/ask spread in vol points
  depth         median near-ATM log10(top bid size + top ask size)
  surface_resid 90th pct |market IV - fitted IV| (vol pts) on monitored smiles
  ofi           normalised order-flow imbalance on the front ATM call (CKS 2014)
Baselines are robust (median/MAD) and *gated*: they learn during warm-up and
afterwards only from CALM, fresh observations, so a stress episode cannot
become the new normal without a human resetting the baseline.
"""
from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional

import numpy as np

from data_connectors.schema import ChainSnapshot, OptionQuote
from .anomaly import MultivariateNovelty, RobustBaseline
from .liquidity import OFITracker
from .regime import (
    ADWINBank,
    HistoricalRegimeModel,
    MarketState,
    StateDecision,
    StateThresholds,
    classify_state,
)
from .surface import SurfaceResult, build_surface

FEATURES = ["rv", "atm_iv", "d_atm_iv", "rr25", "d_rr25", "spread", "depth", "surface_resid", "ofi"]
NOVELTY_FEATURES = ["rv", "atm_iv", "d_atm_iv", "rr25", "spread", "depth", "surface_resid"]
# robust-scale floors: avoid infinite z-scores when the calm baseline is nearly constant
SCALE_FLOOR = {"rv": 4.0, "atm_iv": 0.6, "d_atm_iv": 0.3, "rr25": 0.4, "d_rr25": 0.25, "spread": 0.08,
               "depth": 0.05, "surface_resid": 0.15, "ofi": 0.5}
CHANGE_LAG = 6
DRIFT_LOOKBACK = 24


@dataclass
class MonitorOutput:
    step: int
    clock: datetime
    snapshot_ts_us: int
    source: str
    spot: float
    connected: bool
    data_age_s: Optional[float]
    features: dict[str, Optional[float]]
    z: dict[str, Optional[float]]
    state: StateDecision
    new_drifts: list
    recent_drifts: list
    novelty_pct: Optional[float]
    regime: Optional[dict]
    model_confidence: float
    confidence_components: dict[str, float]
    baseline_updated: bool
    surface: Optional[SurfaceResult] = None
    monitored_expiries: list[datetime] = field(default_factory=list)

    def summary(self) -> dict:
        return {
            "step": self.step,
            "clock": self.clock.isoformat(),
            "snapshot_time": datetime.utcfromtimestamp(self.snapshot_ts_us / 1e6).isoformat() + "Z" if self.snapshot_ts_us else None,
            "source": self.source,
            "spot": self.spot,
            "connected": self.connected,
            "data_age_s": self.data_age_s,
            "features": self.features,
            "z": self.z,
            "state": self.state.to_dict(),
            "new_drifts": [d.to_dict() for d in self.new_drifts],
            "recent_drifts": [d.to_dict() for d in self.recent_drifts],
            "novelty_pct": self.novelty_pct,
            "regime": self.regime,
            "model_confidence": self.model_confidence,
            "confidence_components": self.confidence_components,
            "baseline_updated": self.baseline_updated,
        }


class MarketMonitor:
    def __init__(self, underlying: str = "BTC", warmup: int = 120, thresholds: StateThresholds = StateThresholds(),
                 historical_model: Optional[HistoricalRegimeModel] = None, adwin_delta: float = 0.002):
        self.underlying = underlying
        self.warmup = warmup
        self.th = thresholds
        self.baselines = {f: RobustBaseline(maxlen=1500, min_obs=40, scale_floor=SCALE_FLOOR[f]) for f in FEATURES}
        self.contract_spread: dict[str, RobustBaseline] = {}
        self.contract_depth: dict[str, RobustBaseline] = {}
        self.novelty = MultivariateNovelty(min_obs=80, refit_every=200)
        self.adwin = ADWINBank(FEATURES, delta=adwin_delta)
        self.hist = historical_model
        self.spots: deque[tuple[float, float]] = deque(maxlen=61)
        self.atm_hist: deque[float] = deque(maxlen=CHANGE_LAG + 1)
        self.rr_hist: deque[float] = deque(maxlen=CHANGE_LAG + 1)
        self.ofi = OFITracker(window=40)
        self.prev_params: dict = {}
        self.last_snapshot_ts: Optional[int] = None
        self.step = 0
        self.history: deque[dict] = deque(maxlen=720)
        self.last: Optional[MonitorOutput] = None

    # -------------------------------------------------------------- features
    def _monitored_expiries(self, snap: ChainSnapshot, now: datetime) -> list[datetime]:
        exps = [e for e in snap.expiries() if (e - now).total_seconds() / 86400 >= 0.75]
        if not exps:
            return []
        front = exps[0]
        week = min(exps, key=lambda e: abs((e - now).total_seconds() / 86400 - 7))
        return sorted({front, week})

    @staticmethod
    def _near_atm(snap: ChainSnapshot, expiries: list[datetime]) -> list[OptionQuote]:
        return [q for q in snap.quotes if q.expiry in expiries and q.delta is not None and 0.2 <= abs(q.delta) <= 0.8]

    def compute_features(self, snap: ChainSnapshot, now: datetime, fresh: bool) -> tuple[dict, Optional[SurfaceResult], list[datetime]]:
        feats: dict[str, Optional[float]] = {f: None for f in FEATURES}
        exps = self._monitored_expiries(snap, now)
        surf = None
        if exps:
            surf = build_surface(snap, now, self.prev_params, exps)
            for s in surf.smiles:
                if s.method == "svi":
                    self.prev_params[s.expiry] = s.params
        if fresh:
            self.spots.append((snap.timestamp_us / 1e6, snap.spot))
        if len(self.spots) >= 20:
            arr = np.array(self.spots)
            dts = np.diff(arr[:, 0])
            rets = np.diff(np.log(arr[:, 1]))
            ok = dts > 0
            if ok.sum() >= 10:
                feats["rv"] = float(np.std(rets[ok]) * math.sqrt(365 * 86400 / np.mean(dts[ok])) * 100)
        if surf:
            front = surf.smiles[0]
            if front.atm_iv is not None:
                feats["atm_iv"] = front.atm_iv * 100
                if fresh:
                    self.atm_hist.append(feats["atm_iv"])
                if len(self.atm_hist) > CHANGE_LAG:
                    feats["d_atm_iv"] = self.atm_hist[-1] - self.atm_hist[0]
            wk = surf.smiles[-1]
            rr = wk.rr25 if wk.rr25 is not None else front.rr25
            if rr is not None:
                feats["rr25"] = rr * 100
                if fresh:
                    self.rr_hist.append(feats["rr25"])
                if len(self.rr_hist) > CHANGE_LAG:
                    feats["d_rr25"] = self.rr_hist[-1] - self.rr_hist[0]
            res = [abs(p.residual_pts) for s in surf.smiles for p in s.points if p.residual_pts is not None]
            if res:
                feats["surface_resid"] = float(np.percentile(res, 90))
        near = self._near_atm(snap, exps)
        sp = [q.iv_spread_pts for q in near if q.iv_spread_pts is not None and q.iv_spread_pts > 0]
        if sp:
            feats["spread"] = float(np.median(sp))
        dp = [math.log10(q.bid_size + q.ask_size) for q in near if q.bid_size and q.ask_size]
        if dp:
            feats["depth"] = float(np.median(dp))
        if exps and fresh:
            calls = [q for q in snap.quotes if q.expiry == exps[0] and q.option_type.value == "call" and q.best_bid and q.best_ask]
            if calls:
                atm = min(calls, key=lambda q: abs(q.strike - snap.spot))
                v = self.ofi.update(atm.best_bid, atm.bid_size or 0, atm.best_ask, atm.ask_size or 0)
                feats["ofi"] = v
        elif self.ofi.value() is not None:
            feats["ofi"] = self.ofi.value()
        return feats, surf, exps

    # -------------------------------------------------------------- main
    def ingest(self, snap: ChainSnapshot, now: datetime, connected: bool = True) -> MonitorOutput:
        self.step += 1
        data_age = (now.timestamp() - snap.timestamp_us / 1e6) if snap.timestamp_us else None
        fresh = connected and snap.timestamp_us != self.last_snapshot_ts
        self.last_snapshot_ts = snap.timestamp_us
        feats, surf, exps = self.compute_features(snap, now, fresh)
        z = {f: self.baselines[f].z(feats[f]) for f in FEATURES}
        new_drifts = self.adwin.update(self.step, snap.timestamp_us, feats) if fresh else []
        recent = self.adwin.recent(self.step, DRIFT_LOOKBACK)
        nov_row = [feats[f] for f in NOVELTY_FEATURES]
        novelty = None if any(v is None for v in nov_row) else self.novelty.novelty_percentile(nov_row)
        state = classify_state(z, data_age, connected, recent, self.th)
        regime = self.hist.assess([feats["rv"], feats["rv"]]) if (self.hist and feats["rv"] is not None) else None
        # gated baseline learning
        in_warmup = self.step <= self.warmup
        learn = fresh and (in_warmup or state.state == MarketState.CALM)
        if learn:
            for f in FEATURES:
                self.baselines[f].update(feats[f])
            if novelty is not None or all(v is not None for v in nov_row):
                self.novelty.add_baseline(nov_row)
            for q in snap.quotes:
                if q.iv_spread_pts is not None:
                    self.contract_spread.setdefault(q.symbol, RobustBaseline(maxlen=600, min_obs=30, scale_floor=0.08)).update(q.iv_spread_pts)
                if q.bid_size and q.ask_size:
                    self.contract_depth.setdefault(q.symbol, RobustBaseline(maxlen=600, min_obs=30, scale_floor=0.05)).update(
                        math.log10(q.bid_size + q.ask_size))
        # model confidence
        comp = {
            "baseline_coverage": min(1.0, min(len(self.baselines["atm_iv"].values), len(self.baselines["spread"].values))
                                     / max(self.warmup, 40)),
            "surface_fit": surf.fit_quality if surf else 0.0,
            "feature_completeness": sum(v is not None for v in feats.values()) / len(FEATURES),
            "data_freshness": 1.0 if (connected and data_age is not None and data_age <= self.th.stale_seconds) else 0.0,
            "historical_familiarity": 0.75 if (regime and regime.get("novel")) else 1.0,
        }
        conf = float(np.clip(np.prod(list(comp.values())), 0, 1))
        out = MonitorOutput(self.step, now, snap.timestamp_us, snap.source.value, snap.spot, connected, data_age,
                            feats, z, state, new_drifts, recent, novelty, regime, conf, comp, learn, surf, exps)
        self.last = out
        self.history.append({
            "step": self.step, "clock": now.isoformat(), "spot": snap.spot, "source": snap.source.value,
            "state": state.state.value, "features": feats, "z": z, "novelty_pct": novelty,
            "drifts": [d.feature for d in new_drifts], "confidence": conf, "data_age_s": data_age,
            "connected": connected, "baseline_updated": learn,
        })
        return out

    def contract_z(self, q: OptionQuote) -> tuple[Optional[float], Optional[float]]:
        sb = self.contract_spread.get(q.symbol)
        db = self.contract_depth.get(q.symbol)
        sz = sb.z(q.iv_spread_pts) if sb else None
        dz = db.z(math.log10(q.bid_size + q.ask_size)) if (db and q.bid_size and q.ask_size) else None
        return sz, dz

    def baseline_medians(self) -> dict[str, Optional[float]]:
        return {f: b.stats()[0] for f, b in self.baselines.items()}
