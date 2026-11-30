# Product Gap: Delta AEGIS

## Selected AlgoHub features: **APIs** + **Trade Data**

- **APIs** give programmatic, real-time access to everything an options risk layer needs: the full option chain with Greeks and bid/ask/mark IV, L1/L2 books, trades, mark and spot prices, and disruption events. **[VERIFIED]** in [RESEARCH.md §2.1](RESEARCH.md).
- **Trade Data** gives the history needed to know what "normal" looks like. **[VERIFIED]** that it offers "historical tick by tick data"; its exact contents are **[NOT VERIFIED]** (behind login). The public candle API with `MARK:`/`OI:` prefixes provides additional verified history.
- **Why not Trading Bot?** Its TradingView webhook does not accept C-/P- option symbols and sends market (taker) orders only **[VERIFIED]**. An options-intelligence product belongs on the API and data side.

## The trader problem

A trader evaluating, say, *"sell 1.5 BTC of the 2-day 20-delta put"* has every input available from Delta's APIs, but only as raw, fragmented fields. To decide well they must answer, in seconds:

1. **Has the volatility surface moved abnormally?** Is ATM IV, skew or term structure unusual relative to recent history, and is this contract's IV locally dislocated from its own smile?
2. **Is the liquidity real?** What will 1,500 contracts actually cost against the visible book, versus the mark price that the UI emphasises? Is the spread or depth unusual right now?
3. **Has the regime changed?** Is this a calm market, or the first minutes of a volatility or liquidity event?
4. **What does the trade do to my book?** Incremental delta, gamma, vega and theta against *my* limits, and a stress scenario if spot moves ±2% and IV moves ±10 points.
5. **Is the data trustworthy?** Is the feed fresh? Is the product in auction or disruption?

**Evidence the problem is real:**
- **[VERIFIED]** Delta's own Algo Builder guide warns that "live market conditions — liquidity, slippage, and timing — can differ" from backtests and paper trades. API Copilot "does not offer real-time trade monitoring".
- **[VERIFIED]** Options are marked at a fair mark price that is not the executable price, and realised PnL depends on actual traded prices.
- **[FINDING]** Real Delta books show this concretely. The 2-day put we captured had a 1.2% spread at the top, then stray levels from 510 down to 0.1 beneath a ~1,450 market. In our simulation, assuming mark is executable mis-estimates the next executable price by 0.83 vol points on average, versus 0.34 for a book walk ([VALIDATION_REPORT.md](VALIDATION_REPORT.md), **[SIMULATED]**).
- **[FINDING]** Real BTC volatility moved through four distinct regimes (realised vol about 12% → 95%) in the 83 days before 27 Nov 2026. In walk-forward testing, 42% of hours in the latest block fell outside the historical model's range (log-likelihood below its 1st percentile). Static thresholds tuned on one regime are wrong in another.
- **[VERIFIED, context only]** SEBI reports 87.7% of individual Indian equity-F&O traders lost money in FY26, and transaction costs alone flipped about 4.4 lakh traders from gross profit to net loss. This is evidence about Indian equity F&O, not Delta crypto options. It supports the general point that *cost and condition awareness* matter for retail derivatives traders.

## Where existing controls stop

Delta already rejects orders that breach margin, liquidation-risk or options Greek limits **[VERIFIED]**. Those checks are essential, but they answer *"is this order permitted?"* at submission time, with an error code. They do not tell the trader:
- that the surface, liquidity or regime has changed relative to history;
- what the order will really cost against the book;
- how the trade interacts with the trader's *own*, typically tighter, risk policy and stress scenarios;
- *why*, in a form a person can verify and audit.

**[GAP-HYPOTHESIS]** There is no pre-trade, historically contextualised, explainable options-market intelligence layer between Delta's raw API data and its exchange-side risk checks. AEGIS proposes that layer.

## What AEGIS adds **[PROPOSED, prototype BUILT]**

| Layer | What it adds |
|---|---|
| Surface engine | SVI or quadratic smile per expiry, parity-implied forward, 25Δ RR/BF, term-structure inversion, calendar-arbitrage check, contract-level IV dislocation (MAD z-scores) |
| Liquidity engine | Spread in bps and vol points, depth, imbalance, OFI (Cont et al.), book-walk VWAP, insufficient-depth warnings |
| Regime engine | Gated robust baselines, River ADWIN on 9 features, explainable state rules, Isolation-Forest novelty, GMM historical regimes |
| Greeks engine | Portfolio and incremental Greeks in USD terms, ±1/±2% spot × ±5/±10 vol stress grid (Greek approximation alongside full BS repricing), time decay |
| Policy engine | Deterministic, configurable PASS/REVIEW/BLOCK; rules can only tighten a decision; fails closed on stale data; never blocks risk reduction; never trades |
| Audit | Hash-chained, idempotent, bit-for-bit reproducible decisions with human approval records |

**Not built, and not claimed:** price prediction, buy/sell signals, natural-language strategy generation, order execution, or private account integration.
