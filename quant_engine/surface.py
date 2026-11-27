"""Module 1 - Options volatility surface engine.

Per expiry ("smile"):
  * forward F implied from put-call parity on near-ATM mids (r = 0), falling back to spot
  * OTM contracts only (puts K < F, calls K >= F), |delta| in [0.02, 0.98], valid mark IV
  * raw SVI fit of total implied variance w(k) = a + b(rho(k-m) + sqrt((k-m)^2 + sigma^2))
    (Gatheral, 2004) when >= 5 clean points; robust quadratic fallback for 3-4 points;
    no fit below 3 points (we never force a surface onto too little data)
  * parameter sanity: b >= 0, |rho| < 1, sigma > 0, min variance >= 0, Lee bound b(1+|rho|) <= 4/T
  * residuals (market - fit, vol points) with cross-sectional MAD z-scores -> local dislocations
  * 25-delta risk reversal / butterfly, evaluated only inside the observed k-range (no extrapolation)
Across expiries: ATM term structure, inversion flag, calendar-arbitrage check on total variance.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional

import numpy as np
from scipy.optimize import least_squares
from scipy.stats import norm

from data_connectors.schema import ChainSnapshot, OptionQuote, OptionType

MIN_TTE_YEARS = 2.0 / (365 * 24)  # exclude the final 2 hours before settlement from fits
MIN_SVI_POINTS = 5
MIN_QUAD_POINTS = 3
RESIDUAL_Z_THRESHOLD = 3.5
RESIDUAL_MIN_PTS = 2.0
MAD_FLOOR_PTS = 0.5


@dataclass
class SmilePoint:
    symbol: str
    strike: float
    k: float
    option_type: str
    iv_market: float
    iv_fit: Optional[float] = None
    residual_pts: Optional[float] = None
    residual_z: Optional[float] = None
    weight: float = 1.0
    dislocated: bool = False


@dataclass
class SmileFit:
    expiry: datetime
    tte: float
    forward: float
    forward_method: str
    method: str  # svi | quadratic | none
    params: dict
    n_points: int
    rmse_pts: Optional[float]
    atm_iv: Optional[float]
    rr25: Optional[float]
    bf25: Optional[float]
    k_min: Optional[float]
    k_max: Optional[float]
    points: list[SmilePoint] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def iv_at(self, k: float) -> Optional[float]:
        if self.method == "none" or self.tte <= 0:
            return None
        w = total_variance(self.method, self.params, np.array([k]))[0]
        if not np.isfinite(w) or w <= 0:
            return None
        return math.sqrt(w / self.tte)

    def to_dict(self) -> dict:
        return {
            "expiry": self.expiry.isoformat(),
            "tte_days": self.tte * 365,
            "forward": self.forward,
            "forward_method": self.forward_method,
            "method": self.method,
            "params": self.params,
            "n_points": self.n_points,
            "rmse_pts": self.rmse_pts,
            "atm_iv": self.atm_iv,
            "rr25": self.rr25,
            "bf25": self.bf25,
            "k_min": self.k_min,
            "k_max": self.k_max,
            "points": [p.__dict__ for p in self.points],
            "warnings": self.warnings,
        }


@dataclass
class SurfaceResult:
    underlying: str
    spot: float
    as_of: str
    source: str
    smiles: list[SmileFit]
    term_structure: list[dict]
    term_inverted: bool
    calendar_violations: list[dict]
    grid: dict
    dislocations: list[dict]
    fit_quality: float  # 0..1, used as model confidence input

    def smile_for(self, expiry: datetime) -> Optional[SmileFit]:
        return next((s for s in self.smiles if s.expiry == expiry), None)

    def to_dict(self) -> dict:
        return {
            "underlying": self.underlying,
            "spot": self.spot,
            "as_of": self.as_of,
            "source": self.source,
            "smiles": [s.to_dict() for s in self.smiles],
            "term_structure": self.term_structure,
            "term_inverted": self.term_inverted,
            "calendar_violations": self.calendar_violations,
            "grid": self.grid,
            "dislocations": self.dislocations,
            "fit_quality": self.fit_quality,
        }


# ---------------------------------------------------------------- models
def svi_w(params: np.ndarray, k: np.ndarray) -> np.ndarray:
    a, b, rho, m, sig = params
    return a + b * (rho * (k - m) + np.sqrt((k - m) ** 2 + sig**2))


def svi_jac(params: np.ndarray, k: np.ndarray) -> np.ndarray:
    a, b, rho, m, sig = params
    km = k - m
    r = np.sqrt(km**2 + sig**2)
    return np.column_stack([np.ones_like(k), rho * km + r, b * km, b * (-rho - km / r), b * sig / r])


def total_variance(method: str, params: dict, k: np.ndarray) -> np.ndarray:
    if method == "svi":
        return svi_w(np.array([params["a"], params["b"], params["rho"], params["m"], params["sigma"]]), k)
    if method == "quadratic":
        return params["c0"] + params["c1"] * k + params["c2"] * k**2
    return np.full_like(k, np.nan, dtype=float)


def _fit_svi(k: np.ndarray, w: np.ndarray, wt: np.ndarray, T: float,
             prev: Optional[dict] = None) -> tuple[Optional[dict], list[str]]:
    warns: list[str] = []
    wmax = float(np.max(w)) * 2 + 1e-6
    lb = [-wmax, 1e-6, -0.999, float(k.min()) - 0.5, 1e-4]
    ub = [wmax, 5.0, 0.999, float(k.max()) + 0.5, 2.0]
    starts = [
        [float(w.min()) * 0.9, 0.1, -0.3, 0.0, 0.1],
        [float(w.min()) * 0.5, 0.3, 0.0, float(k[np.argmin(w)]), 0.2],
        [float(w.min()) * 0.95, 0.05, -0.7, -0.05, 0.05],
    ]
    if prev:  # warm start from the previous fit of the same expiry (streaming use)
        starts = [[prev["a"], prev["b"], prev["rho"], prev["m"], prev["sigma"]]]
    best = None
    sw = np.sqrt(wt)
    for x0 in starts:
        x0 = np.clip(x0, lb, ub)
        try:
            r = least_squares(lambda p: sw * (svi_w(p, k) - w), x0, jac=lambda p: sw[:, None] * svi_jac(p, k),
                              bounds=(lb, ub), method="trf", max_nfev=4000)
        except ValueError:
            continue
        if best is None or r.cost < best.cost:
            best = r
    if best is None:
        if prev:
            return _fit_svi(k, w, wt, T, None)
        return None, ["SVI optimizer failed"]
    if prev and np.sqrt(2 * best.cost / len(k)) > 0.1 * float(np.median(w)):
        return _fit_svi(k, w, wt, T, None)  # warm start landed badly: full multi-start
    a, b, rho, m, sig = best.x
    if a + b * sig * math.sqrt(1 - rho**2) < 0:
        warns.append("SVI min total variance < 0; rejected")
        return None, warns
    if b * (1 + abs(rho)) > 4.0 / max(T, 1e-9):
        warns.append("SVI violates Lee moment bound b(1+|rho|) <= 4/T; rejected")
        return None, warns
    return {"a": a, "b": b, "rho": rho, "m": m, "sigma": sig}, warns


def _fit_quadratic(k: np.ndarray, w: np.ndarray, wt: np.ndarray) -> dict:
    W = np.diag(wt)
    X = np.vstack([np.ones_like(k), k, k**2]).T
    beta = np.linalg.lstsq(np.sqrt(W) @ X, np.sqrt(W) @ w, rcond=None)[0]
    return {"c0": float(beta[0]), "c1": float(beta[1]), "c2": float(beta[2])}


# ---------------------------------------------------------------- helpers
def implied_forward(quotes: list[OptionQuote], spot: float) -> tuple[float, str]:
    """F = K + C_mid - P_mid (r=0) on the 3 strikes nearest spot having both mids."""
    by_k: dict[float, dict[str, OptionQuote]] = {}
    for q in quotes:
        by_k.setdefault(q.strike, {})[q.option_type.value] = q
    cands = []
    for K, legs in by_k.items():
        c, p = legs.get("call"), legs.get("put")
        if c and p and c.mid and p.mid:
            cands.append((abs(K - spot), K + c.mid - p.mid))
    cands.sort()
    if len(cands) >= 1:
        vals = [f for _, f in cands[:3]]
        F = float(np.median(vals))
        if spot > 0 and abs(F / spot - 1) < 0.05:
            return F, "put-call parity"
    return spot, "spot (parity unavailable)"


def mad_z(x: np.ndarray, floor: float) -> np.ndarray:
    med = np.median(x)
    mad = 1.4826 * np.median(np.abs(x - med))
    return (x - med) / max(mad, floor)


def _delta_k(method: str, params: dict, T: float, ks: np.ndarray, call: bool) -> np.ndarray:
    w = total_variance(method, params, ks)
    w = np.maximum(w, 1e-12)
    d1 = (-ks + 0.5 * w) / np.sqrt(w)
    return norm.cdf(d1) if call else norm.cdf(d1) - 1.0


def _iv_at_delta(fit: SmileFit, target: float, call: bool) -> Optional[float]:
    if fit.method == "none" or fit.k_min is None:
        return None
    ks = np.linspace(fit.k_min, fit.k_max, 400)
    d = _delta_k(fit.method, fit.params, fit.tte, ks, call)
    i = int(np.argmin(np.abs(d - target)))
    if abs(d[i] - target) > 0.03:  # target delta lies outside the observed strikes
        return None
    return fit.iv_at(float(ks[i]))


# ---------------------------------------------------------------- main
def fit_smile(quotes: list[OptionQuote], expiry: datetime, now: datetime, spot: float,
              prev: Optional[dict] = None) -> SmileFit:
    exp_q = [q for q in quotes if q.expiry == expiry]
    T = max((expiry - now).total_seconds(), 0.0) / (365.0 * 24 * 3600)
    F, fmethod = implied_forward(exp_q, spot)
    fit = SmileFit(expiry, T, F, fmethod, "none", {}, 0, None, None, None, None, None, None)
    if T < MIN_TTE_YEARS:
        fit.warnings.append("expiry within 2h of settlement: excluded from surface fit")
        return fit
    pts: list[SmilePoint] = []
    for q in exp_q:
        otm = (q.option_type == OptionType.PUT and q.strike < F) or (q.option_type == OptionType.CALL and q.strike >= F)
        if not otm or q.mark_iv is None or not (0.05 <= q.mark_iv <= 3.0):
            continue
        if q.delta is None or not (0.02 <= abs(q.delta) <= 0.98):
            continue
        if q.trading_status != "operational":
            continue
        wt = 1.0
        if q.iv_spread_pts is not None and q.bid_iv and q.bid_iv > 0.02 and q.iv_spread_pts > 0:
            wt = 1.0 / max(q.iv_spread_pts, 0.5)  # tighter markets carry more weight
        pts.append(SmilePoint(q.symbol, q.strike, math.log(q.strike / F), q.option_type.value, q.mark_iv, weight=wt))
    pts.sort(key=lambda p: p.k)
    fit.points = pts
    fit.n_points = len(pts)
    if len(pts) < MIN_QUAD_POINTS:
        fit.warnings.append(f"only {len(pts)} clean OTM quotes: no smile fitted")
        return fit
    k = np.array([p.k for p in pts])
    w = np.array([p.iv_market**2 * T for p in pts])
    wt = np.array([p.weight for p in pts])
    wt = wt / wt.mean()
    params = None
    if len(pts) >= MIN_SVI_POINTS:
        params, warns = _fit_svi(k, w, wt, T, prev)
        fit.warnings += warns
        if params:
            fit.method = "svi"
    if params is None:
        params = _fit_quadratic(k, w, wt)
        fit.method = "quadratic"
        if len(pts) >= MIN_SVI_POINTS:
            fit.warnings.append("fell back to quadratic total-variance fit")
    fit.params = params
    fit.k_min, fit.k_max = float(k.min()), float(k.max())
    w_fit = total_variance(fit.method, params, k)
    iv_fit = np.sqrt(np.maximum(w_fit, 1e-12) / T)
    res = (np.array([p.iv_market for p in pts]) - iv_fit) * 100
    z = mad_z(res, MAD_FLOOR_PTS)
    for p, f, r, zz in zip(pts, iv_fit, res, z):
        p.iv_fit, p.residual_pts, p.residual_z = float(f), float(r), float(zz)
        p.dislocated = bool(abs(zz) > RESIDUAL_Z_THRESHOLD and abs(r) > RESIDUAL_MIN_PTS)
    fit.rmse_pts = float(np.sqrt(np.mean(res**2)))
    if fit.k_min <= 0 <= fit.k_max:
        fit.atm_iv = fit.iv_at(0.0)
    else:
        fit.atm_iv = float(pts[int(np.argmin(np.abs(k)))].iv_market)
        fit.warnings.append("ATM outside quoted range; nearest strike IV used")
    c25 = _iv_at_delta(fit, 0.25, True)
    p25 = _iv_at_delta(fit, -0.25, False)
    if c25 is not None and p25 is not None:
        fit.rr25 = c25 - p25
        if fit.atm_iv is not None:
            fit.bf25 = 0.5 * (c25 + p25) - fit.atm_iv
    return fit


def build_surface(snap: ChainSnapshot, now: Optional[datetime] = None,
                  prev_params: Optional[dict] = None, expiries: Optional[list[datetime]] = None) -> SurfaceResult:
    """Fit all (or the given) expiries. ``prev_params`` maps expiry -> SVI params for warm starts."""
    now = now or snap.as_of
    prev_params = prev_params or {}
    exps = expiries if expiries is not None else snap.expiries()
    smiles = [fit_smile(snap.quotes, e, now, snap.spot, prev_params.get(e)) for e in exps]
    fitted = [s for s in smiles if s.method != "none"]
    term = [
        {"expiry": s.expiry.isoformat(), "tte_days": s.tte * 365, "atm_iv": s.atm_iv, "rr25": s.rr25, "bf25": s.bf25}
        for s in fitted
        if s.atm_iv is not None
    ]
    inverted = len(term) >= 2 and term[0]["atm_iv"] - term[1]["atm_iv"] > 0.02
    # calendar arbitrage: total variance must not decrease with maturity at fixed k
    cal = []
    for s1, s2 in zip(fitted, fitted[1:]):
        lo, hi = max(s1.k_min, s2.k_min), min(s1.k_max, s2.k_max)
        if lo >= hi:
            continue
        ks = np.linspace(lo, hi, 25)
        w1 = total_variance(s1.method, s1.params, ks)
        w2 = total_variance(s2.method, s2.params, ks)
        bad = ks[w2 < w1 - 1e-5]
        if len(bad):
            cal.append({"near": s1.expiry.isoformat(), "far": s2.expiry.isoformat(), "k_from": float(bad.min()), "k_to": float(bad.max())})
    # heatmap grid: moneyness (K/F) x expiry; only inside each smile's observed range
    mny = np.round(np.arange(0.80, 1.2001, 0.025), 3)
    grid_iv = []
    for s in smiles:
        row = []
        for m_ in mny:
            kk = math.log(m_)
            if s.method != "none" and s.k_min - 0.01 <= kk <= s.k_max + 0.01:
                v = s.iv_at(kk)
                row.append(round(v * 100, 2) if v else None)
            else:
                row.append(None)
        grid_iv.append(row)
    disloc = [
        {"symbol": p.symbol, "expiry": s.expiry.isoformat(), "strike": p.strike, "iv_market": p.iv_market,
         "iv_fit": p.iv_fit, "residual_pts": p.residual_pts, "residual_z": p.residual_z}
        for s in smiles for p in s.points if p.dislocated
    ]
    rmses = [s.rmse_pts for s in fitted if s.rmse_pts is not None]
    coverage = len(fitted) / max(len(smiles), 1)
    fit_quality = float(coverage * (1.0 / (1.0 + (np.median(rmses) / 2.0) if rmses else 1.0))) if fitted else 0.0
    return SurfaceResult(
        underlying=snap.underlying,
        spot=snap.spot,
        as_of=now.isoformat(),
        source=snap.source.value,
        smiles=smiles,
        term_structure=term,
        term_inverted=bool(inverted),
        calendar_violations=cal,
        grid={"moneyness": mny.tolist(), "expiries": [s.expiry.isoformat() for s in smiles], "iv_pct": grid_iv},
        dislocations=disloc,
        fit_quality=fit_quality,
    )
