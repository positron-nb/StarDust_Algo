# Validation Report: Delta AEGIS

> **Every metric in sections 3–5 is SIMULATED.** The scenarios run on a seeded market generator calibrated to a real Delta India snapshot. The same team wrote the scenarios and the detectors, so these results show internal consistency and the *relative* behaviour of three monitoring approaches. **They are not evidence of performance on Delta's live market.** Section 6 lists the checks that use real data.

Reproduce: `python -m replay_engine.evaluate --seeds 8` (≈7 min). Output: `docs/validation_results.json`, which the dashboard shows under *Replay & Validation*. Results were generated on 27 Nov 2026 under policy version `936c9d084796` (the default `PolicyConfig`).

## 1. Systems compared

| System | Definition |
|---|---|
| **A · Unmonitored** | Never raises an alarm and executes every proposed trade. Represents trading on raw API data alone. |
| **B · Static thresholds** | Fixed absolute thresholds on the same 7 market features AEGIS monitors (realised vol, ATM IV, ΔATM IV, ΔRR25, spread, depth, surface residual), plus the same stale-data rule and the same deterministic Greek limits as AEGIS. Thresholds are the 99.5th (or 0.5th) percentile of each feature across 8 *calibration* runs of the normal scenario (seeds 900–907, **disjoint** from test seeds). |
| **C · AEGIS adaptive** | Gated robust baselines, ADWIN, explainable state rules, IsolationForest and GMM inside the full policy engine. Alarm = market state ≠ CALM; trade gate = decision. |

B and C share the Greek limits and stale-data rule on purpose. The comparison therefore isolates **market-condition monitoring**, which is the part AEGIS adds.

## 2. Datasets and methodology

- **Market.** A BTC option chain with 4 expiries (≈1, 2, 7 and 28 days) and 124–132 contracts, using a per-tenor SVI smile and IV spread (median near-ATM 0.77 vol pts). The 10-level L2 book shape (top size ≈ 8,400 contracts) is **calibrated from the real 27 Nov 2026 capture**. Each step is 5 s of market time and each run lasts 360 steps; the first 120 steps are calm warm-up.
- **Background regime.** For every run, base realised volatility is drawn from the **four regimes the GMM found in real Delta BTCUSD data** (12%, 28%, 50%, 95%), with correlated IV level, spread level and depth level. This reflects reality: what is "normal" changes over weeks.
- **Events (ground truth).** Five scenarios: vol shock, liquidity vacuum, skew dislocation, stale/disconnected feed and Greeks breach. Onset is drawn from steps 150–230 and magnitude from ×0.6–1.4, both seeded per run. 8 seeds per scenario, plus 8 normal runs, for 48 runs in total.
- **Truth window** = [onset, onset + duration + ramp). The vol-shock jump remains inside the 60-observation realised-vol lookback after the window closes, so we also report FPR *excluding* the 60 steps after each event (the "settle" zone).
- **No look-ahead.** Baselines and models only ever see past observations. The static thresholds come from separate seeds. Historical walk-forward (section 6) asserts that the training and test periods do not overlap.
- **Simulated trading.** Every 10 steps, a premium seller proposes "sell 1,500 contracts (1.5 BTC) of the ~20Δ ~2-day put/call" (alternating). If the system allows it, entry fills by walking the bid side of the book, and the position is bought back 30 steps (150 s) later by walking the ask side. Trades are evaluated against the fixed mock portfolio; executed trades are not added to it.

## 3. Detection results (step-level and event-level)

### 3.1 Market-anomaly scenarios (vol shock, liquidity vacuum, skew dislocation, stale feed + normal runs; 32 events)

| System | Event recall | Step precision | Step recall | FPR | FPR excl. settle | Median latency | p90 latency |
|---|---|---|---|---|---|---|---|
| A · Unmonitored | 0% | — | 0% | 0% | 0% | — | — |
| B · Static | **100%** | 51.9% | 83.0% | 41.6% | 39.7% | **1 step (5 s)** | 4 steps |
| C · AEGIS | **100%** | **82.9%** | **98.0%** | **10.9%** | **0.0%** | 1.5 steps (7.5 s) | 4 steps |

### 3.2 Per scenario (C · AEGIS vs B · Static)

| Scenario | B event recall / FPR* | C event recall / FPR* | C median latency |
|---|---|---|---|
| Normal (no events) | — / 38.2% | — / **0.0%** | — |
| Vol shock | 100% / 43.5% | 100% / 0.0% | 1 step |
| Liquidity vacuum | 100% / 40.6% | 100% / 0.0% | 1 step |
| Skew dislocation | 100% / 44.0% | 100% / 0.0% | 2 steps |
| Stale / disconnected feed | 100% / 37.9% | 100% / 0.0% | 4 steps (15 s stale threshold) |
| Greeks breach (+3.5% spot trend) | 100% / 44.7% | **50%** / 0.0% | 14 steps |

\*FPR excluding the 60-step settle zone.

### 3.3 By background regime: where fixed thresholds break

| Base RV | Runs | B FPR* | C FPR* | C event recall |
|---|---|---|---|---|
| 12% | 6 | 0.3% | 0.0% | 100% |
| 28% | 6 | 0.2% | 0.0% | 100% |
| 50% | 18 | 1.2% | 0.0% | 86.7% |
| 95% | 18 | **100%** | 0.0% | 86.7% |

**Reading.** Static thresholds work well *inside the regime they were tuned for*. When the background regime is turbulent, a perfectly ordinary market crosses the fixed realised-vol and spread thresholds all the time, and B alarms on 100% of steps. AEGIS learns "normal" per market state, so it stays quiet in calm conditions and still fires within 1–2 steps of a real event. Its two misses at 50% and 95% RV are both Greeks-breach runs (below).

### 3.4 Honest negatives
- **Latency.** AEGIS is about 0.5 steps (≈2.5 s) slower than static thresholds at the median, because it needs a few observations for the robust z-score to cross 3σ.
- **Greeks breach.** A steady +3.5% spot trend over 10 minutes is *not* a market anomaly in AEGIS's design, so the market state flagged only 4/8 runs. The portfolio risk was still caught: **178 of 178 proposed trades that would breach a Greek limit were BLOCKED** (by both B and C, which share those rules). Detection of slow trends belongs to the exposure rules, not to the anomaly detector.
- **Post-event persistence.** 10.9% strict FPR, all of it in the settle zone. After a crash, realised volatility (60-observation window) stays elevated, so AEGIS keeps reporting ELEVATED_VOLATILITY for up to 5 minutes. We consider this defensible but report it.
- **Isolation-Forest saturation.** For far outliers, IsoForest path lengths saturate: a gross outlier ranks in the top ~5% of novelty, not necessarily the top 1% (`tests/test_quant_engine.py`). That is why IsoForest feeds a score component and is never used as a hard rule.

## 4. Simulated execution outcomes (48 runs, 960 proposals)

| System | Executed | Trades in stress windows | Stress-window P&L | Stress CVaR 5% (per trade) | Calm trades skipped | …of which profitable |
|---|---|---|---|---|---|---|
| A · Unmonitored | 929 | 411 | −$16,575 | −$323 | 0 | 0 |
| B · Static | 328 | 91 | −$898 | −$230 | **281** | 36 |
| C · AEGIS (execute on PASS) | 484 | 70 | −$2,012 | −$297 | 104 | 9 |
| C · AEGIS (execute PASS + REVIEW) | 642 | 195 | −$6,203 | −$275 | 71 | 6 |

- Gating cuts stress-window exposure sharply: from 411 trades (A) to 70 (C, PASS only), and stress-window losses fall by about 88%.
- **B's lower stress loss comes from over-blocking.** It skipped 281 calm trades (2.7× more than AEGIS), almost entirely in the turbulent regime where it alarms constantly. AEGIS skipped 104.
- **Per-trade tail risk barely changes.** CVaR is −$297 vs −$323, and the worst trade (−$1,985) is identical across all systems, because it was entered *before* the shock began. AEGIS does not predict, and it cannot protect a trade opened before conditions change.
- **Every system's total P&L is negative.** Selling and buying back 150 s later pays the bid/ask spread twice, and the simulator has no volatility risk premium. This is a gating test, not a strategy evaluation.
- 31 of 960 proposals could not be entered because the order exceeded visible depth. They were counted and **never priced by extrapolation**.

## 5. Execution-cost estimation accuracy

| Estimator of the executable sell price 5 s later | MAE (vol points), n = 929 |
|---|---|
| **AEGIS book-walk VWAP** | **0.336** |
| Assume the mark price is executable | 0.829 |

The book-walk estimate is about 2.5× more accurate. This supports AEGIS's rule of never treating mark as executable (Delta's own documentation distinguishes mark from traded prices).

## 6. Checks on REAL data (HISTORICAL captures from Delta's public API)

| Check | Result |
|---|---|
| Greek units: Delta API Greeks vs our BS(r=0) on 305 BTC options | median error: delta 3.9e-5, vega 7.0e-5 rel, theta 7.2e-5 rel, gamma 1.1e-4 rel |
| SVI surface on the real 709-contract BTC chain (7 expiries) | all expiries fitted, RMSE 0.16–0.90 vol pts, put-call-parity forward on every expiry, no calendar-arbitrage violations, 2 contract-level dislocations flagged (both on the Jan expiry near the call/put switch at the forward) |
| Historical regimes: GMM on rolling 24h RV of BTCUSD 1h candles (5 Sep – 27 Nov 2026, 2,000 candles) | BIC selects K = 4 (median RV ≈ 12 / 28 / 50 / 95%) |
| Walk-forward novelty (expanding window, 4 blocks) | share of each later block that is novel: 10.7%, 0.8%, 14.5%, **41.6%** (10–27 Nov volatility spike) |
| ADWIN on |hourly returns| | 5 change points in 83 days, including 15 Nov 2026 |

No ground truth exists for the real data, so these checks are descriptive. They show the models run on Delta's actual data, with sensible output.

## 7. Limitations and what would make this conclusive
1. **Synthetic ground truth.** The decisive next step is replaying *real* Delta Trade Data (tick trades and L2, if available) through the monitor, with independently labelled stress episodes. Without that, no claim about live performance is justified.
2. **No historical IV surface in public APIs.** Baselines for IV features must be built forward in LIVE mode, or from Trade Data if it contains quotes.
3. **Thresholds (3σ state rules, score bands) were set by judgment, not optimised.** They should be calibrated on real replay with a cost-weighted objective (missed stress vs missed opportunity).
4. **Fees are not included** in cost estimates.
5. **One seed set.** Confidence intervals across more seeds are future work. With 8 seeds per scenario, the event-recall numbers have wide uncertainty.
