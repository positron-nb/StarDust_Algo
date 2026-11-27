# Competitive & Product-Feature Analysis

Status tags: **[VERIFIED]** checked in an official source (linked) · **[REPORTED]** from secondary or vendor-marketing sources · **[NOT VERIFIED]** we could not confirm it · **[GAP-HYPOTHESIS]** an inferred gap that needs user research to confirm.

We do not claim any capability is absent just because we could not find it in public documentation.

## 1. Delta Exchange India today

| Capability | Delta today | Source |
|---|---|---|
| Real-time options chain with Greeks, bid/ask IV, mark IV, OI | **Yes**, via REST tickers and WebSocket `ticker` | [VERIFIED] [API docs](https://docs.delta.exchange/), live responses captured in `data/captured/` |
| L1/L2 order books, trades, mark price, spot index, product disruption events | **Yes** (`ob_l1`, `ob_l2`, `trades`, `mark_price`, `spot_price`, `product_updates`) | [VERIFIED] API docs |
| Historical OHLC, mark-price, OI and funding candles | **Yes**, at most 2,000 per call | [VERIFIED] API docs |
| Historical implied-volatility surface or historical Greeks via API | **Not documented** | [VERIFIED] absence in the docs; the Trade Data contents behind login are [NOT VERIFIED] |
| Exchange-side pre-trade risk checks (margin, liquidation risk, Greek limits on options portfolio, naked-short limits, position size) | **Yes**: orders are rejected with `greeks_limits_breached`, `risk_limits_breached`, etc. | [VERIFIED] API docs, "Place order errors" |
| Market Maker Protection, heartbeat deadman switch | **Yes** | [VERIFIED] API docs |
| Options mark-price band (model IV ± 25%) | **Yes** | [VERIFIED] [support article](https://www.delta.exchange/support/solutions?articleId=80001199832) |
| Rule-based strategy builder with backtest, paper trade, stop-loss, take-profit and trailing stop | **Yes**, Algo Builder (desktop) | [VERIFIED] [Algo Builder guide](https://www.delta.exchange/support/solutions?articleId=80001203367) |
| AI help for API code and debugging | **Yes**, API Copilot; "does not offer real-time trade monitoring" | [VERIFIED] [API Copilot guide](https://www.delta.exchange/support/solutions?articleId=80001181136) |
| TradingView webhook automation | **Yes**, Trading Bot; market orders only, whole lots, **no C-/P- options** | [VERIFIED] [Trading Bot guide](https://www.delta.exchange/support/solutions?articleId=80001141030) |
| Options data visualisation dashboard, basket strategy builder | Menu lists "Data Analytics" and "Strategy Builder" | [VERIFIED] these exist; their detailed features are [NOT VERIFIED] |
| Natural-language strategy creation, backtesting, "trading intelligence" | **In development** at Delta | [VERIFIED] competition brief |

## 2. Other platforms

| Platform | Relevant capability | Source / status |
|---|---|---|
| **Deribit** | `private/simulate_portfolio` and `private/simulate` compute portfolio-margin requirements, Greeks and a risk matrix for hypothetical positions before trading. The Position Builder UI shows combined Greeks. | [VERIFIED] [Deribit API](https://docs.deribit.com/api-reference/account-management/private-simulate_portfolio), [Position Builder](https://support.deribit.com/hc/en-us/articles/31238900906781-Position-Builder) |
| **Kraken** | Futures API endpoint to calculate portfolio margin, PnL and Greeks | [REPORTED] [Kraken docs](https://docs.kraken.com/api/docs/futures-api/trading/simulate-portfolio) |
| **Robinhood Legend / Cortex** | Cortex: AI assistant that builds custom indicators and scans from natural language. It "cannot give buy or sell recommendations", cannot assist with multi-leg options, and its digests exclude options. Legend "Simulated Returns" stress-tests options strategies over price, time and volatility. | [VERIFIED] [Cortex support](https://robinhood.com/us/en/support/articles/cortex/), [Cortex Digests](https://robinhood.com/us/en/support/articles/cortex-digests); [REPORTED] HOOD Summit 2025 coverage |
| **Laevitas, Block Scholes, Glassnode** | Crypto options analytics: ATM IV history, realised vol, 25Δ skew, term structure, vol cones. Mostly descriptive dashboards and research data. | [REPORTED] [Laevitas beta post](https://medium.com/laevitas/laevitas-beta-launch-e32fd1f02ee4), [Block Scholes](https://www.blockscholes.com/user-guides/a-guide-to-implied-volatility-and-volatility-surfaces), [Glassnode](https://insights.glassnode.com/new-implied-volatility-metrics) |
| **TrendSpider** | Technical-analysis automation, ML entry signals, NL indicator writing. Options analytics are reported as limited. | [REPORTED] [TrendSpider](https://trendspider.com/llm-info/), third-party reviews |
| **LuxAlgo** | AI strategy alerts and indicators for stocks, crypto and FX | [REPORTED] [LuxAlgo blog](https://www.luxalgo.com/blog/tag/ai-technology/) |
| **Kavout** | AI stock ranking (Kai Score); a "Trade Spotter" with volatility-condition labels (vendor claim) | [REPORTED] [Kavout](https://www.kavout.com/market-lens/trade-spotter-introducing-kavout-s-ai-trade-spotter-uncover-hidden-opportunities-in-real-time) |
| **Xynth, Public (Alpha), TakeProfit** | AI research agents, agentic brokerage and AI-assisted scripting | [NOT VERIFIED in detail]; listed as inspiration in the brief |

## 3. Where AEGIS sits

| Dimension | Exchange risk checks (Delta, Deribit) | Analytics dashboards (Laevitas etc., Delta Data Analytics) | AI signal tools (TrendSpider, LuxAlgo, Kavout) | **Delta AEGIS** |
|---|---|---|---|---|
| When it acts | At order submission (accept/reject) | Whenever a human looks | Generates entries/exits | **Before order construction or submission** (preflight), plus continuous monitoring |
| Question answered | "Is this order allowed by margin or limits?" | "What does the surface look like?" | "Should I buy or sell?" | **"Has the market changed so that this trade is no longer suitable under my own policy, and why?"** |
| Compares live data with history | No | Partly (charts) | Not for options microstructure | **Yes**: gated robust baselines, ADWIN drift, GMM regimes from real history |
| Executable cost vs mark | Implicit (fills happen) | Rare | No | **Yes**: book-walk VWAP, slippage in vol points, refuses to extrapolate |
| Explainability | Error code | n/a | Usually opaque | **Per-component contributions, rule thresholds, what/when/which model, reproducible audit** |
| Predicts price or gives buy/sell signals | No | No | **Yes** | **No, by design** |

**[GAP-HYPOTHESIS]** No product we reviewed combines, at the moment a retail or API trader evaluates a crypto option trade, all three of: (1) live surface, liquidity and microstructure anomaly detection against a historical baseline; (2) executable-cost estimation; and (3) the trader's own Greek and stress policy, returned as one explainable PASS/REVIEW/BLOCK with an audit trail. Exchange risk checks answer a different question (hard eligibility at submission), and dashboards leave the synthesis to the trader. This is a hypothesis drawn from public documentation. It should be validated with Delta users (see the roadmap in the README).
