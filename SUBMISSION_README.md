# Delta AEGIS: Pre-Trade Options Check on Delta's Real APIs
**Team StarDust (TM-4FFBEC6EF6E)** · Delta Exchange × Techfest Hackathon 2026 · Abhishek Kumar Singh (Leader), Abhinav Rai, Naman Singh, Gaurav Singh Rajpoot

## What it does (the user journey)
A trader tries to place a short-dated BTC or ETH options trade, for example *sell 1,500 contracts of the 2-day 60,000 put*. Before the order goes through, AEGIS:
1. **Reads the market live** from Delta's APIs: the full option chain (Greeks, bid/ask/mark IV, OI) and the L2 order book.
2. **Checks the volatility surface, skew and liquidity** against its own learned baseline. It fits an SVI smile per expiry, flags contracts whose IV is dislocated from their smile, and compares spread, depth and ATM IV with history using robust z-scores. ADWIN drift detection marks *when* something changed.
3. **Prices the order honestly** by walking the visible book (VWAP and slippage). Mark price is never treated as executable.
4. **Adds the trade to the trader's portfolio** (real Delta positions via API key, or a mock book) and stress-tests delta, gamma, vega and theta.
5. **Decides PASS / REVIEW / BLOCK** with a plain-language explanation: what changed, when, which rule fired, and the Greeks impact.
6. **Suggests a safer alternative** (another strike, expiry or size) that passes the *same* policy, ready to place with one click.
7. **Places the order on Delta** (`POST /v2/orders`, signed with the team's API key). AEGIS re-runs the check on the exact order first: BLOCK is always refused, and REVIEW needs the trader's acknowledgement. Every decision is stored in a tamper-evident audit log and can be reproduced exactly.

**What a judge can change and see respond:** contract (strike, expiry, call/put), side, size, BTC/ETH, policy limits (Audit & Settings), and live versus replayed market. In DEMO, events can also be injected (vol shock, liquidity vacuum, skew dislocation, stale feed). A normal market gives a green PASS; an abnormal one gives a warning with reasons and a safer alternative.

## Why it is AI, and why you can trust it
| Layer | Method |
|---|---|
| Surface | Raw SVI fit per expiry (Gatheral), put-call-parity forward, 25Δ risk reversal and butterfly, MAD residual z-scores |
| Change detection | River **ADWIN** (Bifet & Gavaldà) on 9 live features, plus a gated robust baseline (learns only from calm, fresh data) |
| Regime and novelty | **Gaussian Mixture** regimes fitted on real Delta BTC history (BIC → 4 regimes), plus **Isolation Forest** novelty |
| Liquidity | Book-walk VWAP, order-flow imbalance (Cont, Kukanov & Stoikov) |
| Decision | Deterministic policy: 8 weighted components plus 14 rules. ML can only make a decision **stricter**. Stale data fails closed. A risk-reducing trade is never blocked. A human always decides. |
| Trader briefing | **Claude (Opus 5.5)** explains the stored decision in plain English or Hinglish. It never decides: every number it writes is checked against the decision record, and any unsupported number or contradiction discards the text for a rule-based template. Works without credentials (template only). |

## Value for Delta (numbers come from the running app)
The **Value for Delta** panel on the Command Center counts, live: preflights run, the share of risky trades caught, safer alternatives offered, orders *saved* through an alternative (with the premium they keep on Delta's book), orders prepared or sent, and dangerous orders refused.
- **More orders and volume:** without AEGIS a too-risky trade is either abandoned (lost volume) or placed blind. AEGIS turns a "no" into a safer order that still reaches the book. *Example from the app:* an oversized 6,000-contract short put is BLOCKed for breaching delta and gamma limits; AEGIS proposes 3,000 contracts (PASS), which keeps about $680 of premium on Delta instead of $0.
- **Retention:** retail options sellers often blow up in volatility spikes, and churned traders stop trading. AEGIS blocks new risk in extreme stress and explains why, which helps keep the trader on the platform.
- **Easier trading and new traders:** a plain-language green/amber/red check makes options approachable for API and retail users. It also complements Delta's exchange checks (`greeks_limits_breached`, margin) by warning *before* submission, with reasons.
- **Simulated evidence** (48 seeded runs calibrated to real Delta data, *not* exchange performance):
  - Alarm precision 52% → 83% versus static thresholds.
  - False alarms ~40% → 0% outside the post-event window.
  - Stress-window losses 88% lower than trading unmonitored.
  - Book-walk cost estimate 2.5× more accurate than assuming mark is executable.

## How to run
```bash
# 1. Python 3.12 + Node 20
python -m venv .venv && .venv\Scripts\python -m pip install -r requirements.txt
# 2. Copy .env.example to .env and fill in DELTA_API_KEY / DELTA_API_SECRET
#    (Read + Trade permissions, no withdrawals; whitelist this machine's Indian IP on Delta).
#    AEGIS_ORDER_MODE=dry_run (default) builds the signed order without sending it; set live to send.
# 3. One command: builds the UI and serves app + API on http://localhost:8000
powershell -ExecutionPolicy Bypass -File .\start.ps1        # or ./start.sh
# 4. Open the app → "Live data" (top bar) for Delta's real market → Trade Preflight → Analyse
```
- Public live link: the backend runs on our whitelisted machine and is exposed with `cloudflared tunnel --url http://localhost:8000`. Delta API keys only work from whitelisted Indian IPs, so this keeps the key on the server.
- No API key is needed to explore: DEMO mode (seeded simulator calibrated to a real Delta snapshot, labelled SIMULATED) and LIVE public market data both work without one. Positions and live orders need the key.
- Tests: `.venv\Scripts\python -m pytest -q` (60 tests). UI: `cd frontend && npm run build`.

## Built on Delta's APIs (no heavy infrastructure)
REST `/v2/tickers` (option chain), `/v2/l2orderbook/{symbol}`, `/v2/history/candles` (incl. `MARK:`/`OI:`), `/v2/positions/margined` and `/v2/orders` (HMAC-SHA256 signed). WebSocket `wss://public-socket.india.delta.exchange` (`spot_price`, `product_updates`, with heartbeat and reconnect). It runs as one FastAPI process plus SQLite, with no new Delta infrastructure. It uses about 3% of the API rate quota in LIVE.

**Honest limits:** detection metrics are simulated; Delta's public API has no historical IV endpoint (baselines warm up live in about 2 minutes, and until then decisions are REVIEW); fees are not included in cost estimates.
