# Delta AEGIS — Research Notes

Research carried out on 27 Nov 2026 for the Delta Exchange × Techfest IIT Bombay *Algo Trading Innovation Challenge*.

Every statement is tagged:

| Tag | Meaning |
|---|---|
| **[VERIFIED]** | Checked directly against an official source or a live API response, with the source given |
| **[FINDING]** | Our own measurement on real data, reproducible from this repository |
| **[ASSUMPTION]** | A product or engineering assumption we have not been able to verify |
| **[PROPOSED]** | Functionality we propose (and, unless stated otherwise, built) |
| **[SIMULATED]** | A result produced on seeded synthetic data |

---

## 1. Competition brief (source: problem statement PDF and https://techfest.org/competitions/Algo)

- **[VERIFIED]** Teams pick one or two of the six AlgoHub features (Algo Marketplace, Algo Builder, API Copilot, Trading Bot, APIs, Trade Data). They identify an F&O trader gap and propose an AI-assisted capability. Round 1 is a presentation of at most 6 slides.
- **[VERIFIED]** Delta "is already working on natural-language-based strategy creation, backtesting and trading intelligence". Teams are asked not to centre proposals on those areas.
- **[VERIFIED]** The brief cites SEBI's finding that 87.7% of individual equity-derivatives traders made net losses in FY26. Secondary coverage of SEBI's FY26 study reports aggregate losses of about ₹91,685 crore and finds transaction costs turned roughly 4.4 lakh traders from gross profit into net loss: [Business Today](https://www.businesstoday.in/personal-finance/story/87-7-of-fo-traders-lost-money-in-fy26-despite-sebi-curbs-why-retail-investors-keep-losing-567419-2026-11-14), [Outlook Money](https://www.outlookmoney.com/invest/sebi-futures-options-study-transaction-costs-traders-losses-fy26), [TaxGuru reproduction of the SEBI release](https://taxguru.in/?p=1072039). The primary SEBI PDF is on https://www.sebi.gov.in/. *These figures concern Indian equity F&O. They are not evidence about crypto options on Delta. We use them only as context: retail derivatives traders lose money, and costs matter.*

## 2. Delta Exchange India: what exists today

### 2.1 APIs (https://docs.delta.exchange/, fetched 27 Nov 2026)
- **[VERIFIED]** REST base `https://api.india.delta.exchange`. Public WebSocket `wss://public-socket.india.delta.exchange`. Testnet public socket `wss://socket-ind-pub.testnet.deltaex.org`.
- **[VERIFIED]** The option chain comes from `GET /v2/tickers?contract_types=call_options,put_options&underlying_asset_symbols=BTC&expiry_date=DD-MM-YYYY`. Each ticker includes `greeks` (delta, gamma, rho, theta, vega), `quotes` (best_bid/ask, sizes, bid_iv, ask_iv, mark_iv), `mark_price`, `oi_contracts`, `spot_price`, `price_band`, `product_trading_status` and a microsecond `timestamp`.
- **[VERIFIED]** `GET /v2/l2orderbook/{symbol}` returns `buy`/`sell` levels. The `depth` field can arrive in scientific notation (e.g. `"1.1669E+5"`), so we handle it in `data_connectors/normalize.py` and test it.
- **[VERIFIED]** `GET /v2/history/candles` returns at most 2,000 candles per call at resolutions 1m–1w. Prefixes `MARK:` (mark price), `OI:` (open interest) and `FUNDING:` are supported. **No historical implied-volatility or historical Greeks endpoint is documented.**
- **[VERIFIED]** Rate limits: 20,000 weight per fixed 5-minute window. Tickers, products, orderbook and candles each weigh 3. HTTP 429 returns `X-RATE-LIMIT-RESET` in milliseconds. WebSocket connections are limited to 150 per 5 minutes per IP.
- **[VERIFIED]** Public WebSocket channels: `ticker` (every 5 s; accepts a whole chain as `ASSET-DDMMYY`), `ob_l1` (100 ms), `ob_l2` (top 15 levels, 500 ms, at most 100 symbols, no chain subscription), `ob_updates`, `trades`, `mark_price` (2 s, `MARK:` prefix), `candlesticks`, `spot_price`, `spot_30mtwap_price`, `funding_rate` (perpetuals), `product_updates` (disruption and auction events) and `system_status`.
- **[VERIFIED]** The changelog dated 14 Oct 2026 announces that the legacy `l1_orderbook`, `l2_orderbook` and `l2_update` channels are fully deprecated on 31 Oct 2026. AEGIS uses only the new channels.
- **[VERIFIED]** Connection health: send `{"type":"enable_heartbeat"}`. The server sends a heartbeat every 30 s and recommends reconnecting if none arrives within 35 s. Idle connections are dropped after 60 s.
- **[VERIFIED]** The order API already enforces exchange risk checks. Documented rejection codes include `greeks_limits_breached` ("would breach the delta/vega/gamma limits set on the options portfolio"), `risk_limits_breached`, `liquidation_risk_limits_breached`, `portfolio_risk_limits_breached`, `naked_short_restricted`, `order_size_exceed_available` and `immediate_liquidation`. Market Maker Protection (MMP) and a heartbeat-based deadman switch are also documented. **Delta does have risk controls. AEGIS complements them; it does not replace them.**

### 2.2 Live verification of the API (our own requests, 27 Nov 2026 ≈ 08:20–08:50 UTC)
- **[FINDING]** `GET /v2/tickers` for BTC options returned **709** contracts across **7 expiries** (27 Nov to 29 Jan). The ETH chain was also available.
- **[FINDING]** `/v2/products` reports BTC option `settlement_time` as 12:00 UTC on expiry day, `contract_value` = 0.001 BTC, `impact_size` = 200 contracts, and `vol_calculation_method` = "orderbook".
- **[FINDING]** All six WebSocket message formats we use (`ticker`, `ob_l1`, `ob_l2`, `spot_price`, `mark_price`, heartbeat) were captured live and match the documentation. They are stored as test fixtures in `tests/fixtures/ws_samples.json`.
- **[FINDING]** Real L2 books contain stray far-away levels (e.g. bids at 0.1–4.0 under a ~1,450 market). This is why fill simulation walks real levels, respects the exchange price band, and refuses to extrapolate beyond visible depth.
- All raw responses are kept unmodified in `data/captured/` with a manifest (`python -m data_connectors.capture`). They are labelled **HISTORICAL** everywhere.

### 2.3 Greek units: verified empirically
- **[FINDING]** We re-priced all 305 BTC options with |Δ| in 0.1–0.9 and more than one day to expiry, using Black-Scholes with r = 0 at Delta's own `mark_iv` and `spot_price`. Median absolute error against Delta's published Greeks: delta 3.9e-5, vega 7.0e-5 (relative), theta 7.2e-5 (relative), gamma 1.1e-4 (relative). This confirms that **Delta's Greeks are per 1 unit of underlying, vega is USD per vol point, theta is USD per calendar day, and IV is a decimal**. Position Greeks therefore equal contracts × 0.001 × Greek. Regression test: `tests/test_quant_engine.py::test_api_greeks_match_black_scholes_units_on_real_delta_data`.

### 2.4 Options mark price (https://www.delta.exchange/support/solutions?articleId=80001199832)
- **[VERIFIED]** Delta marks option positions at a "fair mark price": the average bid and offer from the book for an *impact size*, constrained to a band of Black-Scholes prices at the model IV ± 25%. Mark price drives unrealised PnL and liquidation decisions for shorts, while realised PnL depends on actual traded prices. **AEGIS therefore never treats mark as executable.** In our simulation, a book-walk estimate predicts the executable price 2.5× better than assuming mark is executable (section 6).

### 2.5 Other AlgoHub features (studied for differentiation)
- **Trading Bot** (https://www.delta.exchange/support/solutions?articleId=80001141030). **[VERIFIED]** It routes TradingView alerts to Delta as market (taker) orders in whole-lot quantities. Options (C-/P-), dated futures and other exchanges' tickers "will not trade on this webhook". It also warns that TradingView signals may be delayed or missed.
- **Algo Builder** (https://www.delta.exchange/support/solutions?articleId=80001203367). **[VERIFIED]** A no-code, desktop-only rule builder for futures and leg-based options strategies (straddles, strangles, spreads, with strikes chosen by delta, premium or ATM distance). It supports backtesting, paper trading, per-trade stop-loss, take-profit and trailing stops, and is capped at 10 concurrent and 50 daily backtests and 5 paper trades. Its own guide says "Live market conditions — liquidity, slippage, and timing — can differ" from backtests and paper trading.
- **API Copilot** (https://www.delta.exchange/support/solutions?articleId=80001181136). **[VERIFIED]** An AI chatbot for API code generation and debugging. Its documented limitations: "does not execute or test your code" and "does not offer real-time trade monitoring".
- **Trade Data.** **[VERIFIED]** The AlgoHub menu describes it as "Download historical tick by tick data". **[ASSUMPTION]** The download page requires a logged-in account (we confirmed the redirect to `/app/login`), so we could not verify its file format, instruments or fields. We did **not** assume it contains historical IV surfaces, Greeks or full depth. The importer (`data_connectors/csv_import.py`) takes a configurable column mapping and validates timestamps, prices, sizes, duplicates and ordering.
- **Other Delta tools in the menu:** "Data Analytics – a dashboard to visualize options data", "Strategy Builder – create and analyse basket orders", and "Demo Trading". We did not audit their full feature sets. We do **not** claim Delta lacks options visualisation.

## 3. Research papers

### 3.1 Bifet & Gavaldà (2007), *Learning from Time-Changing Data with Adaptive Windowing*, SIAM SDM, pp. 443–448, doi:10.1137/1.9781611972771.42
- **Contribution.** ADWIN keeps a variable-length window of recent values and drops the oldest part whenever two sub-windows have significantly different means. A confidence parameter δ bounds false positives and false negatives, and the method needs no preset window size. ADWIN2 compresses the window into exponential buckets, giving O(log W) memory and time.
- **What we implement.** River's `drift.ADWIN` (BSD-3-Clause, v0.27) runs one detector per streaming feature (realised vol, ATM IV, ΔATM IV, risk reversal, spread, depth, surface residual, OFI) with δ = 0.002 (`quant_engine/regime.py`). On real BTC data we also apply ADWIN to absolute hourly returns (`backend/app/historical.py`).
- **Limitations, observed by us.** ADWIN assumes roughly independent observations. **[FINDING]** Applied to the strongly autocorrelated 24-hour rolling realised-vol series of real BTCUSD candles, it fired 48 times in 83 days. Applied to absolute hourly returns, it fired 5 times, including the 15 Nov 2026 volatility spike. ADWIN detects *changes in mean*, not their direction or meaning, so we pair it with transparent state rules.

### 3.2 Prakash, James, Menzies & Francis (2020/2022), *Structural clustering of volatility regimes for dynamic trading strategies*, arXiv:2004.09963, Applied Mathematical Finance 28:236–274
- **Contribution.** The method partitions a series into locally stationary segments by change-point detection, computes distances between segment distributions, and clusters segments into a learned number of volatility regimes. A trading rule then matches the current distribution to past regimes to make online risk-avoidance decisions.
- **What we implement (a simplified variant).** A Gaussian Mixture over rolling 24-hour realised and Parkinson volatility from **real** Delta BTCUSD 1-hour candles, with K selected by BIC (`HistoricalRegimeModel`). It provides (a) "current conditions most resemble historical regime #k" context and (b) a novelty signal (log-likelihood percentile below 1%) that lowers model confidence. **[FINDING]** BIC selected K = 4 regimes with median realised vol of about 12%, 28%, 50% and 95% (Sep–Nov 2026). In walk-forward testing, 42% of the final block (10–27 Nov) was novel relative to the training data. This reflects the genuine November volatility spike, and it is the reason a model must never be trusted blindly.
- **Limitations.** We cluster windows directly, without the paper's distribution-distance segmentation. The paper's evidence comes from equity indices, equities, ETFs and FX, so **it does not prove anything about Delta's crypto options**.

### 3.3 Cont, Kukanov & Stoikov (2014), *The Price Impact of Order Book Events*, J. Financial Econometrics 12(1):47–88, arXiv:1011.6402
- **Contribution.** Over short intervals, price changes are mainly driven by *order-flow imbalance* (OFI) at the best quotes, with a slope inversely proportional to market depth. The relation between price change and trade volume is noisier.
- **What we implement.** The exact single-event OFI increment `e_n` on L1 updates, rolling OFI normalised by average depth (`quant_engine/liquidity.py`, unit-tested on hand-computed cases), book imbalance, and depth-aware fill simulation.
- **Limitations.** The study uses NYSE TAQ data for 50 US stocks. Crypto option books are much thinner and quoted by few market makers, so we use OFI as a *monitored feature* only, not as a calibrated impact model.

### 3.4 Volatility-surface modelling
- **Raw SVI** (Gatheral 2004, *A parsimonious arbitrage-free implied volatility parameterization*, Global Derivatives): w(k) = a + b(ρ(k − m) + √((k − m)² + σ²)). We fit total variance per expiry with weights proportional to 1/(IV spread), using multi-start bounded least squares with an analytic Jacobian. Fits are rejected if the minimum variance is below 0 or the Lee (2004) moment bound b(1+|ρ|) ≤ 4/T is violated. We fall back to a quadratic fit with 3–4 points and refuse to fit below 3. **[FINDING]** On the real 709-contract BTC chain, SVI fitted all 7 expiries with RMSE of 0.16–0.90 vol points.

## 4. Engineering references (studied for patterns; no code copied)

| Repo | License [VERIFIED via GitHub API] | What we took (patterns only) |
|---|---|---|
| [online-ml/river](https://github.com/online-ml/river) | BSD-3-Clause | Used as a **dependency** for ADWIN (`delta`, `clock`, `grace_period` parameters) |
| [nautechsystems/nautilus_trader](https://github.com/nautechsystems/nautilus_trader) | LGPL-3.0 | RiskEngine pattern: a pre-trade check runs before the execution engine, and a failed check yields `OrderDenied` without reaching the venue. AEGIS's preflight follows this "check before routing" shape. No code used. |
| [freqtrade/freqtrade](https://github.com/freqtrade/freqtrade) | GPL-3.0 | "Protections" (StoplossGuard, MaxDrawdown, CooldownPeriod): configurable, time-bounded locks that stop new entries. They inspired AEGIS's configurable policy and emergency pause. No code used (GPL). |
| [hummingbot/hummingbot](https://github.com/hummingbot/hummingbot) | Apache-2.0 | Connector abstraction that standardises REST and WebSocket per exchange. It inspired the split between `data_connectors` (normalised schema) and the engine. No code used. |

## 5. Competitive landscape
See [COMPETITIVE_ANALYSIS.md](COMPETITIVE_ANALYSIS.md).

## 6. Validation summary
See [VALIDATION_REPORT.md](VALIDATION_REPORT.md). All detection and trading metrics there are **[SIMULATED]**.
