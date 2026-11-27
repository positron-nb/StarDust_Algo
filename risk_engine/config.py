"""User-configurable AEGIS risk policy. Every change is versioned and audited."""
from __future__ import annotations

import hashlib
import json

from pydantic import BaseModel, Field, model_validator


class ComponentWeights(BaseModel):
    volatility: float = 0.15
    surface: float = 0.10
    liquidity: float = 0.20
    execution: float = 0.15
    greeks: float = 0.20
    regime: float = 0.10
    data_quality: float = 0.05
    model_uncertainty: float = 0.05

    @model_validator(mode="after")
    def _sum_to_one(self):
        s = sum(self.model_dump().values())
        if not 0.99 <= s <= 1.01:
            raise ValueError(f"component weights must sum to 1 (got {s:.3f})")
        return self


class PolicyConfig(BaseModel):
    # Greek / exposure limits (portfolio level, after the proposed trade)
    # (USD-denominated so the same policy is meaningful for BTC and ETH)
    max_abs_delta_usd: float = Field(60000.0, gt=0, description="max |net delta| x spot, USD")
    max_abs_vega: float = Field(400.0, gt=0, description="max |net vega|, USD per vol point")
    max_abs_gamma_usd_1pct: float = Field(250.0, gt=0, description="max |0.5 x Gamma x (1% spot)^2|, USD")
    max_stress_loss_usd: float = Field(5000.0, gt=0, description="max loss in the worst configured stress cell, USD")
    # execution (slippage of the simulated fill vs mid, in implied-volatility points)
    soft_slippage_volpts: float = Field(1.0, gt=0, description="REVIEW above this slippage vs mid (vol pts)")
    hard_slippage_volpts: float = Field(3.0, gt=0, description="BLOCK above this slippage vs mid (vol pts)")
    block_on_insufficient_depth: bool = True
    # data
    stale_after_seconds: float = Field(15.0, gt=0)
    min_model_confidence: float = Field(0.45, ge=0, le=1)
    # market state
    block_new_risk_in_extreme_stress: bool = True
    contract_dislocation_z: float = Field(3.5, gt=0)
    # score bands
    review_score: float = Field(40.0, ge=0, le=100)
    block_score: float = Field(70.0, ge=0, le=100)
    weights: ComponentWeights = Field(default_factory=ComponentWeights)
    # stress grid used for the stress-loss limit
    stress_spot_pct: list[float] = Field(default_factory=lambda: [-2.0, -1.0, 0.0, 1.0, 2.0])
    stress_iv_pts: list[float] = Field(default_factory=lambda: [-10.0, -5.0, 0.0, 5.0, 10.0])

    @model_validator(mode="after")
    def _bands(self):
        if self.block_score <= self.review_score:
            raise ValueError("block_score must exceed review_score")
        if self.hard_slippage_volpts <= self.soft_slippage_volpts:
            raise ValueError("hard_slippage_volpts must exceed soft_slippage_volpts")
        return self

    def version_hash(self) -> str:
        return hashlib.sha256(json.dumps(self.model_dump(), sort_keys=True).encode()).hexdigest()[:12]
