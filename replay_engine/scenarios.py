"""Built-in, documented replay scenarios with ground-truth anomaly windows.

Each scenario = calm warm-up (baseline learning) + zero or more parameterised
events. An event ramps in linearly over ``ramp`` steps, holds for ``duration``
steps and ramps out over ``ramp`` steps. Its ground-truth anomaly window is
[onset, onset + duration + ramp). Magnitudes are expressed in trader units
(vol points, multipliers on spread/depth, % spot move) so they are auditable.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Optional

import numpy as np

TOTAL_STEPS = 360  # 30 minutes of market time at 5 s per step
WARMUP_STEPS = 120


@dataclass(frozen=True)
class Event:
    kind: str
    onset: int
    ramp: int
    duration: int
    magnitude: float = 1.0
    label: str = ""

    @property
    def window(self) -> tuple[int, int]:
        return self.onset, self.onset + self.duration + self.ramp


@dataclass(frozen=True)
class ScenarioSpec:
    key: str
    title: str
    description: str
    events: tuple[Event, ...] = ()
    total_steps: int = TOTAL_STEPS
    warmup: int = WARMUP_STEPS

    def shifted(self, start: int) -> "ScenarioSpec":
        return replace(self, events=tuple(replace(e, onset=e.onset + start) for e in self.events))

    def truth_windows(self) -> list[tuple[str, int, int]]:
        return [(e.label or e.kind, *e.window) for e in self.events]

    def to_dict(self) -> dict:
        return {
            "key": self.key, "title": self.title, "description": self.description,
            "total_steps": self.total_steps, "warmup": self.warmup,
            "events": [{"kind": e.kind, "onset": e.onset, "ramp": e.ramp, "duration": e.duration,
                        "magnitude": e.magnitude, "label": e.label, "window": e.window} for e in self.events],
        }


def _envelope(e: Event, step: int) -> float:
    if step < e.onset:
        return 0.0
    t = step - e.onset
    if t < e.ramp:
        return (t + 1) / e.ramp
    if t < e.ramp + e.duration:
        return 1.0
    t2 = t - e.ramp - e.duration
    if t2 < e.ramp:
        return 1.0 - (t2 + 1) / e.ramp
    return 0.0


def active_effects(spec: ScenarioSpec, step: int) -> dict:
    eff: dict = {"labels": []}
    for e in spec.events:
        env = _envelope(e, step)
        if env <= 0 and e.kind != "stale_feed":
            continue
        m = e.magnitude
        in_ramp_up = e.onset <= step < e.onset + e.ramp
        if e.kind == "vol_shock":
            if in_ramp_up:
                eff["spot_drift"] = eff.get("spot_drift", 0.0) - 0.035 * m / e.ramp
            eff["rv_mult"] = eff.get("rv_mult", 1.0) * (1 + 2.0 * m * env)
            eff["atm_shift_pts"] = eff.get("atm_shift_pts", 0.0) + 9.0 * m * env
            eff["front_extra_pts"] = eff.get("front_extra_pts", 0.0) + 8.0 * m * env
            eff["spread_mult"] = eff.get("spread_mult", 1.0) * (1 + 1.8 * m * env)
            eff["depth_mult"] = eff.get("depth_mult", 1.0) * max(1 - 0.6 * m * env, 0.05)
        elif e.kind == "liquidity_vacuum":
            eff["spread_mult"] = eff.get("spread_mult", 1.0) * (1 + 4.0 * m * env)
            eff["depth_mult"] = eff.get("depth_mult", 1.0) * max(1 - 0.85 * m * env, 0.03)
            eff["atm_shift_pts"] = eff.get("atm_shift_pts", 0.0) + 1.0 * m * env
        elif e.kind == "skew_dislocation":
            eff["skew_shift"] = eff.get("skew_shift", 0.0) - 9.0 * m * env
            eff.setdefault("bumps", []).extend([
                {"moneyness": mny, "tenor_idx": 1, "pts": 6.0 * m * env} for mny in (0.97, 1.02)
            ])
        elif e.kind == "stale_feed":
            if e.onset <= step < e.onset + e.duration:
                eff["stale"] = True
                eff["labels"].append(e.label or e.kind)
            # disconnect for the middle third of the stale window
            third = e.duration // 3
            if e.onset + third <= step < e.onset + 2 * third:
                eff["disconnected"] = True
            continue
        elif e.kind == "spot_trend":
            if e.onset <= step < e.onset + e.ramp:
                eff["spot_drift"] = eff.get("spot_drift", 0.0) + 0.035 * m / e.ramp
            eff["atm_shift_pts"] = eff.get("atm_shift_pts", 0.0) + 1.5 * m * env
        lo, hi = e.window
        if lo <= step < hi:
            eff["labels"].append(e.label or e.kind)
    return eff


SCENARIOS: dict[str, ScenarioSpec] = {
    "normal": ScenarioSpec("normal", "Normal market conditions",
                           "Calm BTC options market calibrated to a real Delta snapshot. No events: measures false alarms."),
    "vol_shock": ScenarioSpec("vol_shock", "Sudden volatility shock",
                              "Spot falls ~3.5% in 30 s, realised vol triples, front ATM IV +17 pts, spreads x2.8, depth -60%.",
                              (Event("vol_shock", 180, 6, 120, 1.0, "vol_shock"),)),
    "liquidity_vacuum": ScenarioSpec("liquidity_vacuum", "Options liquidity vacuum",
                                     "Market makers pull quotes: spreads x5, visible depth -85%, IV almost unchanged.",
                                     (Event("liquidity_vacuum", 180, 4, 100, 1.0, "liquidity_vacuum"),)),
    "skew_dislocation": ScenarioSpec("skew_dislocation", "IV skew dislocation",
                                     "Put wing richens ~9 pts per 10% OTM and two near-ATM 2-day puts/calls dislocate +6 pts vs smile.",
                                     (Event("skew_dislocation", 180, 10, 120, 1.0, "skew_dislocation"),)),
    "stale_feed": ScenarioSpec("stale_feed", "Stale / disconnected market data",
                               "Feed freezes for 60 steps (5 min); the WebSocket disconnects for the middle 20 steps.",
                               (Event("stale_feed", 200, 1, 60, 1.0, "stale_feed"),)),
    "greeks_breach": ScenarioSpec("greeks_breach", "Portfolio Greeks limit breach",
                                  "Spot grinds +3.5% toward the short call strikes of the mock short strangle; gamma/delta build up.",
                                  (Event("spot_trend", 150, 120, 200, 1.0, "spot_trend"),)),
}

INJECTABLE: dict[str, ScenarioSpec] = {
    "vol_shock": ScenarioSpec("inject_vol_shock", "Injected volatility shock", "",
                              (Event("vol_shock", 0, 6, 120, 1.0, "vol_shock"),)),
    "liquidity_vacuum": ScenarioSpec("inject_liquidity_vacuum", "Injected liquidity vacuum", "",
                                     (Event("liquidity_vacuum", 0, 4, 100, 1.0, "liquidity_vacuum"),)),
    "skew_dislocation": ScenarioSpec("inject_skew", "Injected skew dislocation", "",
                                     (Event("skew_dislocation", 0, 10, 120, 1.0, "skew_dislocation"),)),
    "stale_feed": ScenarioSpec("inject_stale", "Injected stale feed", "",
                               (Event("stale_feed", 0, 1, 60, 1.0, "stale_feed"),)),
}


def randomized(spec: ScenarioSpec, seed: int, onset_range=(150, 230), mag_range=(0.6, 1.4)) -> ScenarioSpec:
    """Randomise onset and magnitude (seeded) for evaluation runs."""
    if not spec.events:
        return spec
    rng = np.random.default_rng(10_000 + seed)
    evs = []
    for e in spec.events:
        evs.append(replace(e, onset=int(rng.integers(*onset_range)), magnitude=float(rng.uniform(*mag_range))))
    return replace(spec, events=tuple(evs))
