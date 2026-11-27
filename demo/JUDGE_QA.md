# Judge Q&A Preparation

Short, technically accurate answers. Each points to evidence in the repository.

**1. How is this different from Delta's existing risk checks?**
Delta's order API already rejects orders that breach margin, liquidation-risk or options Greek limits (`greeks_limits_breached`, `risk_limits_breached`, …). Those checks answer *"is this order permitted?"* at submission and return an error code. AEGIS answers *"is it suitable now, compared with history and with my own (typically tighter) policy, and why?"* before the order is built. It brings in surface, liquidity and regime context the exchange checks do not consider, plus an execution-cost estimate and a reproducible explanation. It complements the exchange controls; it does not replace them.

**2. Why is this AI rather than ordinary rule-based analytics?**
The rules are deliberately transparent. The *learning* is in establishing what "normal" means and when it changes. Online ADWIN change detection (Bifet & Gavaldà) gives each feature a bounded false-alarm rate without a fixed window. A Gaussian-mixture regime model is fitted on real Delta history, with BIC choosing K = 4 regimes. An Isolation Forest gives multivariate novelty, and SVI surface fitting provides contract-level dislocation detection. Evidence for why it matters: fixed thresholds alarm on 100% of steps in a turbulent regime, while the adaptive baselines stay at 0% (VALIDATION_REPORT §3.3). We use AI where it adds information and a deterministic policy where accountability matters.

**3. Why APIs and Trade Data?**
An options-intelligence layer needs the live chain, books and events (APIs) and a memory of normal behaviour (Trade Data and candle history). The Trading Bot webhook cannot trade C-/P- option symbols. Algo Builder and API Copilot already cover strategy building and coding help.

**4. How do you handle model drift?**
Drift is the signal we monitor (ADWIN on 9 features). Our own model drift is handled three ways. First, baselines are *gated*: they learn only from fresh, calm observations, so a stress episode cannot silently become the new normal. Second, the GMM flags novelty (log-likelihood below the 1st percentile), which lowers model confidence and forces REVIEW. Third, walk-forward refits use only past data, with no look-ahead (asserted in code and tested).

**5. How do you prevent false alarms?**
Robust median/MAD baselines with scale floors, multi-feature state rules (3σ thresholds), separate ADWIN confirmation, and REVIEW (not BLOCK) for ordinary abnormal states. In simulation the false-positive rate outside the post-event window is 0% versus about 40% for static thresholds (§3.1). Honest caveat: AEGIS keeps "elevated volatility" for up to 5 minutes after a crash because realised vol still contains the jump.

**6. What happens when an API disconnects?**
The WebSocket client re-enables heartbeat on every connect, drops the connection after 35 s of silence, reconnects with capped jittered backoff (300 s after HTTP 429) and replays subscriptions (tested in `tests/test_ws_reconnect.py`). REST failures and stale timestamps put the market state into `UNKNOWN_OR_STALE_DATA`. Rule R1 then **fails closed** for risk-increasing trades, and only REVIEW is allowed for risk-reducing ones. Missing observations are never invented.

**7. Does this predict profits?**
No. AEGIS gives no price predictions and no buy/sell signals. Our own results show it: the worst single trade is identical with and without AEGIS, because it was entered before the shock. AEGIS reduces exposure to abnormal conditions *after they appear*. The risk score is an ordinal indicator, not a probability of loss.

**8. How do you validate the model?**
A reproducible evaluation (`python -m replay_engine.evaluate`): 48 seeded runs, randomised event timing and size, background regimes drawn from real Delta data, and static thresholds calibrated on separate seeds. It compares three systems (unmonitored, static, AEGIS) on precision, recall, false-positive rate, latency, cost-estimation accuracy, Greek-limit catches, stress-window P&L and missed calm trades. We state clearly that it is **simulated** and shares assumptions with the detector. Real-data checks cover Greek units, SVI fits, regimes and walk-forward novelty. The next step is replaying real Trade Data with labelled stress days.

**9. Can it handle different expiries?**
Yes. There is one smile per expiry (SVI when there are at least 5 clean OTM quotes, quadratic for 3–4, none below 3), each with its own parity-implied forward. We check term-structure inversion and calendar arbitrage, and exclude contracts within 2 hours of settlement (12:00 UTC on Delta India). On the real chain it fitted all 7 BTC expiries, from same-day to 63 days.

**10. What happens when historical data is incomplete?**
Delta's public API has no historical IV or Greeks endpoint, which we verified. Baselines therefore build forward in LIVE mode, and model confidence stays low until they are ready. During that time preflights return REVIEW, never an automated PASS. The Trade Data importer validates and reports gaps, duplicates and out-of-order rows rather than filling them.

**11. How would Delta integrate it?**
Phase 1 (built): a sidecar on public APIs, where bots call `POST /api/preflight` before `/v2/orders`. Phase 2: read-only account positions replace the mock portfolio. Phase 3: a Delta-side preflight endpoint and order-ticket panel, plus an Algo Builder condition such as "pause entries while LIQUIDITY_STRESS". These use the existing APIs and Trade Data and increase their engagement.

**12. Are the numbers on your slides real?**
Delta API facts, Greek-unit checks, SVI fits and historical regimes come from real public Delta data captured on 27 Nov 2026 (`data/captured/`). Detection, trading and cost-estimation metrics are simulated and labelled as such. The slide-4 before/after numbers are audit records from the running prototype.

**13. What are the main limitations?**
Simulated ground truth; no historical IV endpoint; Trade Data format unverified (it needs a login); a mock portfolio; thresholds set by judgement rather than optimised on real replay; fees excluded; and a median latency about 2.5 s worse than static thresholds.
