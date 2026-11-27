"""Deterministic, seeded options-market simulator (all output labelled SIMULATED).

The base market (smiles, IV spreads, book shape, spot) is calibrated from a real
captured Delta India snapshot (replay_engine.calibration). Scenario events then
apply documented, parameterised perturbations. Same (scenario, seed, overrides)
-> identical stream, so every demo and evaluation run is reproducible.

Model per step (dt seconds of market time):
  spot:   S_{t+1} = S_t * exp(sigma_rv * sqrt(dt/yr) * eps - 0.5 sigma_rv^2 dt/yr) * jump_t
  IV:     iv(k, T) = base_smile(k, T) + atm_shift(T) + skew_shift * k + local bumps + noise
  quotes: mark = BS(r=0) at iv;  bid/ask = mark -/+ 0.5 * vega * iv_spread_pts * spread_mult
  book:   L levels per side, gap = level_gap * touch spread, sizes ~ top_size * depth_mult * lognormal
Greeks are BS(r=0) in Delta's units (verified to match Delta's API Greeks).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Optional

import numpy as np

from data_connectors.schema import (
    BookLevel,
    ChainSnapshot,
    DataSource,
    OptionQuote,
    OptionType,
    OrderBook,
)
from scipy.special import ndtr

from quant_engine.surface import svi_w
from .calibration import calibrate
from .scenarios import ScenarioSpec, active_effects

SIM_TENORS_DAYS = (1.13, 2.13, 7.13, 28.13)
# (strike step as fraction of spot, half-width as fraction of spot) per tenor; steps rounded to "nice" numbers
STRIKE_LAYOUT = {1.13: (0.0065, 0.05), 2.13: (0.008, 0.06), 7.13: (0.016, 0.12), 28.13: (0.032, 0.20)}


def nice_step(x: float) -> float:
    e = 10 ** math.floor(math.log10(x))
    for m in (1, 2, 2.5, 5, 10):
        if x <= m * e * 1.25:
            return m * e
    return 10 * e
SIM_EPOCH = datetime(2026, 11, 27, 9, 0, tzinfo=timezone.utc)
YEAR_S = 365.0 * 24 * 3600


@dataclass
class SimContract:
    symbol: str
    strike: float
    expiry: datetime
    is_call: bool
    tenor_idx: int
    noise_seed: float


@dataclass
class SimState:
    step: int
    clock: datetime
    snapshot: ChainSnapshot
    connected: bool
    feed_timestamp: datetime
    effects: dict
    truth_labels: list[str] = field(default_factory=list)


class MarketSimulator:
    def __init__(self, spec: ScenarioSpec, seed: int = 42, underlying: str = "BTC", dt_seconds: float = 5.0,
                 base_rv: float = 0.42, iv_level_pts: float = 0.0, spread_level: float = 1.0, depth_level: float = 1.0):
        """``base_rv`` / ``iv_level_pts`` / ``spread_level`` / ``depth_level`` set the background regime
        (evaluation draws these from regimes observed in real Delta data)."""
        self.spec = spec
        self.seed = seed
        self.underlying = underlying
        self.dt = dt_seconds
        self.rng = np.random.default_rng(seed)
        cal = calibrate(underlying)
        self.cal = cal
        self.spot0 = round(cal["spot"], 2)
        self.spot = self.spot0
        self.base_rv = base_rv
        self.iv_level_pts = iv_level_pts
        self.spread_level = spread_level
        self.depth_level = depth_level
        # choose calibrated tenors nearest to the simulated tenors
        cal_t = cal["tenors"]
        self.smiles = []
        for td in SIM_TENORS_DAYS:
            best = min(cal_t, key=lambda t: abs(t["tte_days"] - td))
            self.smiles.append(best)
        self.contracts: list[SimContract] = []
        for i, td in enumerate(SIM_TENORS_DAYS):
            expiry = SIM_EPOCH + timedelta(days=td)
            expiry = expiry.replace(hour=12, minute=0, second=0, microsecond=0)
            step_pct, width = STRIKE_LAYOUT[td]
            step_k = nice_step(self.spot0 * step_pct)
            lo = math.floor(self.spot0 * (1 - width) / step_k) * step_k
            hi = math.ceil(self.spot0 * (1 + width) / step_k) * step_k
            for K in np.arange(lo, hi + step_k, step_k):
                for is_call in (True, False):
                    d = expiry.strftime("%d%m%y")
                    ks = f"{K:g}" if K != int(K) else str(int(K))
                    sym = f"{'C' if is_call else 'P'}-{underlying}-{ks}-{d}"
                    self.contracts.append(SimContract(sym, float(K), expiry, is_call, i, float(self.rng.normal())))
        self.step_n = 0
        self.clock = SIM_EPOCH
        self.feed_ts = SIM_EPOCH
        self.last_snapshot: Optional[ChainSnapshot] = None
        self.manual_effects: list[tuple[int, ScenarioSpec]] = []
        self._bump_cache: dict = {}

    # ------------------------------------------------------------ smiles
    def base_iv(self, tenor_idx: int, k: float) -> float:
        t = self.smiles[tenor_idx]
        p = t["svi"]
        kmin, kmax = t.get("k_min", -0.1), t.get("k_max", 0.1)
        kc = min(max(k, kmin), kmax)  # flat extrapolation outside the observed range
        T = t["tte_days"] / 365.0
        w = float(svi_w(np.array([p["a"], p["b"], p["rho"], p["m"], p["sigma"]]), np.array([kc]))[0])
        return math.sqrt(max(w, 1e-8) / T)

    def _bump_strike(self, tenor_idx: int, moneyness: float) -> float:
        """Strike (fixed at t0) nearest to spot0 * moneyness within a tenor."""
        key = (tenor_idx, moneyness)
        if key not in self._bump_cache:
            ks = sorted({c.strike for c in self.contracts if c.tenor_idx == tenor_idx})
            self._bump_cache[key] = min(ks, key=lambda K: abs(K - self.spot0 * moneyness))
        return self._bump_cache[key]

    def inject(self, spec: ScenarioSpec) -> None:
        """Add a scenario effect starting at the current step (judge demo 'inject shock')."""
        self.manual_effects.append((self.step_n, spec))

    # ------------------------------------------------------------ stepping
    def _effects(self) -> dict:
        eff = active_effects(self.spec, self.step_n)
        for start, sp in self.manual_effects:
            e2 = active_effects(sp.shifted(start), self.step_n)
            for k, v in e2.items():
                if k in ("spread_mult", "depth_mult", "rv_mult"):
                    eff[k] = eff.get(k, 1.0) * v
                elif k in ("stale", "disconnected"):
                    eff[k] = eff.get(k, False) or v
                elif k == "labels":
                    eff[k] = sorted(set(eff.get(k, [])) | set(v))
                elif k == "bumps":
                    eff[k] = eff.get(k, []) + v
                else:
                    eff[k] = eff.get(k, 0.0) + v
        return eff

    def step(self) -> SimState:
        eff = self._effects()
        rng = self.rng
        dtau = self.dt / YEAR_S
        rv = self.base_rv * eff.get("rv_mult", 1.0)
        ret = rv * math.sqrt(dtau) * rng.normal() - 0.5 * rv * rv * dtau + eff.get("spot_drift", 0.0)
        self.spot = self.spot * math.exp(ret)
        self.clock = self.clock + timedelta(seconds=self.dt)
        stale = eff.get("stale", False)
        disconnected = eff.get("disconnected", False)
        if not stale and not disconnected:
            self.feed_ts = self.clock
            snap = self._build_snapshot(eff)
            self.last_snapshot = snap
        else:
            snap = self.last_snapshot or self._build_snapshot(eff)
        self.step_n += 1
        return SimState(self.step_n, self.clock, snap, not disconnected, self.feed_ts, eff, eff.get("labels", []))

    def _arrays(self):
        if not hasattr(self, "_arr"):
            K = np.array([c.strike for c in self.contracts])
            ten = np.array([c.tenor_idx for c in self.contracts])
            call = np.array([c.is_call for c in self.contracts])
            exp_s = np.array([c.expiry.timestamp() for c in self.contracts])
            noise = np.array([c.noise_seed for c in self.contracts])
            self._arr = (K, ten, call, exp_s, noise)
        return self._arr

    def _base_iv_vec(self, ten: np.ndarray, k: np.ndarray) -> np.ndarray:
        out = np.empty_like(k)
        for i, t in enumerate(self.smiles):
            m = ten == i
            if not m.any():
                continue
            p = t["svi"]
            kc = np.clip(k[m], t.get("k_min", -0.1), t.get("k_max", 0.1))
            w = svi_w(np.array([p["a"], p["b"], p["rho"], p["m"], p["sigma"]]), kc)
            out[m] = np.sqrt(np.maximum(w, 1e-8) / (t["tte_days"] / 365.0))
        return out

    def _build_snapshot(self, eff: dict) -> ChainSnapshot:
        rng = self.rng
        S = self.spot
        ts_us = int(self.clock.timestamp() * 1e6)
        K, ten, call, exp_s, noise = self._arrays()
        n = len(K)
        T = np.maximum(exp_s - self.clock.timestamp(), 0) / YEAR_S
        k = np.log(K / S)
        iv = self._base_iv_vec(ten, k)
        tenor_w = 1.0 / (1 + ten)  # shocks hit the front of the curve hardest
        iv = iv + (self.iv_level_pts + eff.get("atm_shift_pts", 0.0) + eff.get("front_extra_pts", 0.0) * tenor_w) / 100.0
        iv = iv + eff.get("skew_shift", 0.0) * np.minimum(k, 0.0) / 100.0 * 10.0
        for b in eff.get("bumps", []):
            for ti in ([b["tenor_idx"]] if b.get("tenor_idx") is not None else range(len(self.smiles))):
                hit = (ten == ti) & (np.abs(K - self._bump_strike(ti, b["moneyness"])) < 1)
                iv = iv + np.where(hit, b["pts"] / 100.0, 0.0)
        iv = np.maximum(iv + rng.normal(0, 0.0015, n), 0.05)
        Ts = np.maximum(T, 1e-10)
        sq = np.sqrt(Ts)
        d1 = (-k + 0.5 * iv**2 * Ts) / (iv * sq)
        d2 = d1 - iv * sq
        pdf = np.exp(-0.5 * d1**2) / math.sqrt(2 * math.pi)
        cdf1, cdf2 = ndtr(d1), ndtr(d2)
        price = np.where(call, S * cdf1 - K * cdf2, K * (1 - cdf2) - S * (1 - cdf1))
        delta = np.where(call, cdf1, cdf1 - 1.0)
        gamma = pdf / (S * iv * sq)
        vega = S * pdf * sq / 100.0
        theta = -S * pdf * iv / (2 * sq) / 365.0
        rho = np.where(call, K * Ts * cdf2, -K * Ts * (1 - cdf2)) / 100.0
        tick = 0.1
        spread_mult = eff.get("spread_mult", 1.0) * self.spread_level
        depth_mult = eff.get("depth_mult", 1.0) * self.depth_level
        iv_spread = self.cal["iv_spread_pts"] * spread_mult * (1 + 0.15 * np.abs(noise))
        half = np.maximum(0.5 * vega * iv_spread, tick)
        top = self.cal["top_size"] * depth_mult * np.exp(rng.normal(0, 0.3, n)) * (0.5 + 0.5 * np.exp(-np.abs(k) * 8))
        lv = self.cal["levels"]
        growth = (1 + self.cal["size_growth"]) ** np.arange(lv)
        size_noise = np.exp(rng.normal(0, 0.2, (n, 2, lv)))
        mark_a = np.round(price, 4)
        bid_a = np.maximum(np.round(mark_a - half, 1), tick)
        ask_a = np.round(mark_a + half, 1)
        gap_a = np.maximum(self.cal["level_gap_in_spreads"] * (ask_a - bid_a), tick)
        j = np.arange(lv)
        bid_px = np.round(bid_a[:, None] - j[None, :] * gap_a[:, None], 1)
        ask_px = np.round(ask_a[:, None] + j[None, :] * gap_a[:, None], 1)
        bid_sz = np.round(top[:, None] * growth[None, :] * size_noise[:, 0, :])
        ask_sz = np.round(top[:, None] * growth[None, :] * size_noise[:, 1, :])
        bid_iv_a = np.maximum(iv - (mark_a - bid_a) / np.maximum(vega, 1e-9) / 100, 0.01)
        ask_iv_a = iv + (ask_a - mark_a) / np.maximum(vega, 1e-9) / 100
        oi_a = np.floor(2000 * np.exp(-np.abs(k) * 10) + 50)
        quotable = (T > 0) & (price >= 5 * tick)
        L = lambda a: a.tolist()
        mark_l, iv_l, d_l, g_l, v_l, th_l, rh_l = map(L, (mark_a, iv, delta, gamma, vega, theta, rho))
        bidiv_l, askiv_l, oi_l = L(bid_iv_a), L(ask_iv_a), L(oi_a)
        bpx, apx, bsz, asz = L(bid_px), L(ask_px), L(bid_sz), L(ask_sz)
        quotes: list[OptionQuote] = []
        books: dict[str, OrderBook] = {}
        for i, c in enumerate(self.contracts):
            if not quotable[i]:
                continue  # expired or sub-tick premium: not quoted
            bids = [BookLevel(p_, s_) for p_, s_ in zip(bpx[i], bsz[i]) if p_ > tick and s_ > 0]
            asks = [BookLevel(p_, s_) for p_, s_ in zip(apx[i], asz[i]) if s_ > 0]
            quotes.append(OptionQuote(
                symbol=c.symbol, underlying=self.underlying,
                option_type=OptionType.CALL if c.is_call else OptionType.PUT,
                strike=c.strike, expiry=c.expiry,
                best_bid=bids[0].price if bids else None, best_ask=asks[0].price if asks else None,
                bid_size=bids[0].size if bids else None, ask_size=asks[0].size if asks else None,
                mark_price=mark_l[i], mark_iv=iv_l[i],
                bid_iv=bidiv_l[i] if bids else None, ask_iv=askiv_l[i],
                delta=d_l[i], gamma=g_l[i], vega=v_l[i], theta=th_l[i], rho=rh_l[i],
                oi_contracts=oi_l[i], volume=None, spot_price=S, contract_value=0.001, timestamp_us=ts_us,
                source=DataSource.SIMULATED,
            ))
            books[c.symbol] = OrderBook(c.symbol, bids, asks, ts_us, DataSource.SIMULATED)
        return ChainSnapshot(self.underlying, S, ts_us, DataSource.SIMULATED, quotes, books,
                             note=f"SIMULATED scenario '{self.spec.key}' seed {self.seed}; {self.cal['provenance']}")
