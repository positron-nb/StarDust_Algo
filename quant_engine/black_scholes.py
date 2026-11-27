"""Black-Scholes (r = q = 0 by default) pricing and Greeks in Delta's quoting units.

Used for (a) independent verification of API Greeks, (b) full-revaluation
stress tests that are compared against the Greek (Taylor) approximation, and
(c) the seeded scenario simulator. It is NOT Delta's mark-price model: Delta
marks options from the order book within a band around a proprietary IV model
(see docs/RESEARCH.md 2.5).

Units match the API: vega per 1 vol point, theta per calendar day, gamma per
1 USD, all per 1 unit of underlying.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.stats import norm

SECONDS_PER_YEAR = 365.0 * 24 * 3600


@dataclass(frozen=True)
class BSGreeks:
    price: float
    delta: float
    gamma: float
    vega: float  # per 1 vol point
    theta: float  # per calendar day
    rho: float  # per 1% rate change


def _d1d2(S: float, K: float, T: float, sigma: float, r: float) -> tuple[float, float]:
    vs = sigma * math.sqrt(T)
    d1 = (math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / vs
    return d1, d1 - vs


def bs_price(S: float, K: float, T: float, sigma: float, is_call: bool, r: float = 0.0) -> float:
    if T <= 0 or sigma <= 0:
        return max(S - K, 0.0) if is_call else max(K - S, 0.0)
    d1, d2 = _d1d2(S, K, T, sigma, r)
    df = math.exp(-r * T)
    if is_call:
        return S * norm.cdf(d1) - K * df * norm.cdf(d2)
    return K * df * norm.cdf(-d2) - S * norm.cdf(-d1)


def bs_greeks(S: float, K: float, T: float, sigma: float, is_call: bool, r: float = 0.0) -> BSGreeks:
    price = bs_price(S, K, T, sigma, is_call, r)
    if T <= 0 or sigma <= 0:
        intrinsic_delta = (1.0 if S > K else 0.0) if is_call else (-1.0 if S < K else 0.0)
        return BSGreeks(price, intrinsic_delta, 0.0, 0.0, 0.0, 0.0)
    d1, d2 = _d1d2(S, K, T, sigma, r)
    pdf = norm.pdf(d1)
    sqT = math.sqrt(T)
    df = math.exp(-r * T)
    delta = norm.cdf(d1) if is_call else norm.cdf(d1) - 1.0
    gamma = pdf / (S * sigma * sqT)
    vega = S * pdf * sqT / 100.0
    if is_call:
        theta_y = -S * pdf * sigma / (2 * sqT) - r * K * df * norm.cdf(d2)
        rho = K * T * df * norm.cdf(d2) / 100.0
    else:
        theta_y = -S * pdf * sigma / (2 * sqT) + r * K * df * norm.cdf(-d2)
        rho = -K * T * df * norm.cdf(-d2) / 100.0
    return BSGreeks(price, delta, gamma, vega, theta_y / 365.0, rho)


def implied_vol(price: float, S: float, K: float, T: float, is_call: bool, r: float = 0.0,
                lo: float = 1e-4, hi: float = 5.0, tol: float = 1e-7) -> float | None:
    """Bisection IV solver; returns None when the price violates no-arbitrage bounds."""
    if T <= 0 or price <= 0:
        return None
    intrinsic = max(S - K, 0.0) if is_call else max(K - S, 0.0)
    upper = S if is_call else K
    if price < intrinsic - 1e-9 or price > upper:
        return None
    f_lo = bs_price(S, K, T, lo, is_call, r) - price
    f_hi = bs_price(S, K, T, hi, is_call, r) - price
    if f_lo * f_hi > 0:
        return None
    for _ in range(200):
        mid = 0.5 * (lo + hi)
        f_mid = bs_price(S, K, T, mid, is_call, r) - price
        if abs(f_mid) < tol:
            return mid
        if f_lo * f_mid < 0:
            hi, f_hi = mid, f_mid
        else:
            lo, f_lo = mid, f_mid
    return 0.5 * (lo + hi)


def bs_price_vec(S: np.ndarray, K: np.ndarray, T: np.ndarray, sigma: np.ndarray, is_call: np.ndarray) -> np.ndarray:
    """Vectorised r=0 price, used by the simulator."""
    S, K, T, sigma = (np.asarray(x, dtype=float) for x in (S, K, T, sigma))
    T = np.maximum(T, 1e-10)
    sigma = np.maximum(sigma, 1e-6)
    vs = sigma * np.sqrt(T)
    d1 = (np.log(S / K) + 0.5 * sigma**2 * T) / vs
    d2 = d1 - vs
    call = S * norm.cdf(d1) - K * norm.cdf(d2)
    put = K * norm.cdf(-d2) - S * norm.cdf(-d1)
    return np.where(is_call, call, put)
