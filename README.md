# Delta AEGIS: Adaptive Exposure & Greeks Intelligence System

> **Know when the options market has changed before committing to a trade.**

AEGIS is an explainable **pre-trade options-market intelligence layer** for Delta Exchange India. It compares live option-chain, order-book and Greek data against historical behaviour and returns **PASS / REVIEW / BLOCK** for a proposed option trade. Every decision is explained and can be reproduced from the audit trail.

AEGIS **does not** predict prices, generate buy/sell signals, build strategies from natural language, place orders, or liquidate positions. A human always stays in control.

Built for the **IIT Bombay Techfest 2026–27 × Delta Exchange Algo Trading Innovation Challenge**. Selected AlgoHub features: **APIs** and **Trade Data**.

| | |
|---|---|
| Pitch (6 slides) | [`pitch/DELTA_AEGIS_PITCH.pptx`](pitch/DELTA_AEGIS_PITCH.pptx) · [`pitch/DELTA_AEGIS_PITCH.pdf`](pitch/DELTA_AEGIS_PITCH.pdf) · [script](pitch/PRESENTATION_SCRIPT.md) |
| Demo | [`demo/DEMO_SCRIPT.md`](demo/DEMO_SCRIPT.md) (3 min) · [`demo/JUDGE_QA.md`](demo/JUDGE_QA.md) |
| Research | [`docs/RESEARCH.md`](docs/RESEARCH.md) · [`docs/PRODUCT_GAP.md`](docs/PRODUCT_GAP.md) · [`docs/COMPETITIVE_ANALYSIS.md`](docs/COMPETITIVE_ANALYSIS.md) |
| Engineering | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`docs/VALIDATION_REPORT.md`](docs/VALIDATION_REPORT.md) |

---

## Problem
Delta's API already exposes everything an options trader needs: Greeks, bid/ask/mark IV, OI, L1/L2 books, mark and spot prices, and disruption events. Delta's order API also rejects orders that breach margin or options Greek limits. What is missing is the layer **before** the order: has the volatility surface, liquidity or regime changed versus history? What will this order *really* cost against the book (mark is not executable)? What does it do to *my* Greeks and stress limits? Is the data even fresh? Today a trader assembles that by hand. See [PRODUCT_GAP.md](docs/PRODUCT_GAP.md).

## What AEGIS does
| Engine | Method |
|---|---|
| Volatility surface | SVI per expiry (quadratic fallback, no fit under 3 quotes), put-call-parity forward, 25Δ RR/BF, term inversion, calendar-arbitrage check, contract IV dislocation (MAD z) |
| Liquidity | spread (bps and vol pts), depth, book imbalance, order-flow imbalance (Cont, Kukanov & Stoikov 2014), book-walk VWAP, insufficient-depth warnings (never extrapolated) |
| Regime / drift | gated robust baselines, River **ADWIN** (Bifet & Gavaldà 2007) on 9 features, explainable state rules, Isolation Forest novelty, **GMM** regimes fitted on real Delta history |
| Greeks & stress | position Greeks (contracts × 0.001 × per-underlying Greek, units verified), USD limits, ±1/±2% × ±5/±10 vol grid using the Greek approximation *and* full BS repricing, time decay |
| Policy | pure deterministic function. 8 weighted components → 0–100 risk indicator → recommendation. 14 rule floors can only tighten. Fails closed on stale data. Never blocks risk reduction. |
| Audit | SHA-256 hash-chained SQLite log, idempotent requests, `verify` recomputes the decision bit-for-bit, human ACKNOWLEDGE/APPROVE/REJECT |

Dashboard (React): **Command Center · Surface Intelligence · Liquidity · Stress Lab · Trade Preflight · Replay & Validation · Audit & Settings**.

## Architecture
```
Delta REST / WebSocket / Trade Data ──► data_connectors (normalise, label LIVE|HISTORICAL|SIMULATED)
                                         │                      ▲ replay_engine (seeded simulator calibrated to a real capture)
                                         ▼
                       quant_engine: surface · liquidity · monitor(ADWIN, baselines, IsoForest, GMM) · greeks
                                         ▼
                       risk_engine: gather_inputs (impure) ──► decide() (pure) ──► audit (hash chain)
                                         ▼
                       backend (FastAPI REST + WebSocket) ──► frontend (React + TS + Vite + Tailwind + Recharts)
```
Details: [ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Technologies
Python 3.12 · FastAPI · Pydantic · NumPy · SciPy · pandas · scikit-learn · River · SQLAlchemy/SQLite · httpx · websockets · pytest — React 19 · TypeScript · Vite · Tailwind CSS v4 · Recharts · lucide-react — pptxgenjs (pitch build).

## Project structure
```
backend/app/        FastAPI app, engine (DEMO/LIVE), audit log, live feed, historical regimes
data_connectors/    Delta REST + WebSocket clients, normalisation, CSV/candle importers, capture script
quant_engine/       black_scholes, surface (SVI), liquidity (OFI, VWAP), regime (ADWIN, GMM), anomaly, greeks, monitor
risk_engine/        policy config, pure decision function, preflight input gathering
replay_engine/      calibration from real capture, seeded simulator, 6 scenarios, evaluation (A/B/C)
frontend/           React dashboard (7 screens)
tests/              55 tests + real Delta fixtures (REST and WebSocket samples)
data/captured/      raw public Delta API responses captured 27 Nov 2026 (HISTORICAL)
docs/               research, gap, competition, architecture, validation (+ validation_results.json)
pitch/              6-slide PPTX + PDF, presentation script, reproducible deck builder and screenshots
demo/               3-minute demo script, judge Q&A
```

## Installation & running
Prerequisites: Python 3.12+, Node 20+.

**One command** (builds the dashboard and serves everything on http://localhost:8000):
```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```
```bash
./start.sh
```

**Manual / development:**
```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt        # (.venv/bin/python on macOS/Linux)
.venv/Scripts/python -m uvicorn backend.app.main:app --port 8000  # backend + built dashboard + /docs
cd frontend && npm install && npm run dev                          # hot-reload UI on :5173 (proxies /api and /ws)
```

## Demo instructions
DEMO mode is the default and needs **no API key**. All synthetic data is labelled **SIMULATED**.
1. Choose BTC. Open **Trade Preflight**, click **Demo trade**, then **Analyse**. Result: PASS.
2. **Inject → Volatility shock**, then click **+30s** three times.
3. Click **Analyse** again. Result: BLOCK, with explanation and before/after comparison.
4. Open **Audit & Settings** and click **Reproduce decision from snapshot**.

Scenarios (Replay & Validation): normal · volatility shock · liquidity vacuum · IV skew dislocation · stale/disconnected feed · Greeks breach. Full script: [demo/DEMO_SCRIPT.md](demo/DEMO_SCRIPT.md).

## Delta API integration
- **LIVE mode** (top bar → *Live data*) uses only public, read-only endpoints. It polls `GET /v2/tickers` for the BTC and ETH option chains every 10 s (<1% of the 20,000-weight / 5-min quota), fetches `GET /v2/l2orderbook/{symbol}` on demand, and connects to `wss://public-socket.india.delta.exchange` (`spot_price`, `product_updates`) with the documented heartbeat (35 s timeout) and jittered reconnect.
- Verified against live responses: Greek units, settlement time (12:00 UTC), `contract_value` 0.001, the WebSocket compact formats, and the deprecation of legacy order-book channels. See [RESEARCH.md §2](docs/RESEARCH.md).
- Capture a fresh offline snapshot: `python -m data_connectors.capture --out data/captured`.
- Import Trade Data ticks: `data_connectors.csv_import.import_trades_csv(path, mapping=...)`.
- **No private endpoints, no API keys, no order placement.** `.env.example` documents the optional settings, and secrets are git-ignored.
- `POST /api/preflight` is an API-compatible preflight that a bot can call before `/v2/orders`. It is a prototype, **not** an integrated Delta feature.

## Testing
```bash
.venv/Scripts/python -m pytest -q          # 55 tests: parsing, normalisation, SVI, Greeks, OFI, VWAP, ADWIN,
                                           # anomaly, policy, stale feed, WS reconnect, REST failures, replay, audit, API journey
cd frontend && npm run lint && npm run build
.venv/Scripts/python -m replay_engine.evaluate --seeds 8   # reproducible A/B/C validation (~7 min, SIMULATED)
```
Results on 27 Nov 2026: **55 passed**; frontend lint 0 errors (3 warnings about intentional data-fetch effects); production build OK.

## Key results
- **Real data:** Delta's API Greeks match Black-Scholes (r = 0) per 1 BTC with median relative error ≈ 1e-4 across 305 contracts. SVI fits all 7 real BTC expiries (RMSE 0.16–0.90 vol pts). The GMM finds 4 real realised-vol regimes (≈12/28/50/95%).
- **Simulated** (48 seeded runs, calibrated to real Delta data):
  - Market-anomaly events: 100% detected by both static thresholds and AEGIS. Alarm precision 52% → 83%. False-positive rate excluding the post-event window 40% → 0%. Median latency 7.5 s (static 5 s).
  - 88% lower stress-window losses than unmonitored trading. Static thresholds cut 95%, but only by skipping 2.7× more calm trades (mostly in the turbulent regime).
  - Book-walk cost estimate 2.5× more accurate than assuming mark is executable.
- Honest negatives (worst trade unchanged, slower median, Greeks-breach trends caught by limits rather than the anomaly model): [VALIDATION_REPORT.md](docs/VALIDATION_REPORT.md).

## Limitations
Ground truth is simulated (no labelled real stress days yet). Delta's public API has no historical IV or Greeks endpoint, so baselines are built forward. The Trade Data file format could not be verified (it needs a login). The portfolio is a mock until read-only keys are added. Thresholds were set by judgement rather than optimised on real replay. Fees are excluded. SQLite and a hash chain are prototype-grade, not WORM storage.

## Roadmap
1. Replay real Delta Trade Data (ticks, and books if available) with independently labelled stress episodes, then calibrate thresholds against a cost-weighted objective.
2. Read-only account integration (positions via a READ-permission key, kept server-side).
3. Persist per-contract IV baselines from LIVE mode; add fee-aware execution costs.
4. Multi-leg preflight (spreads, strangles) and an Algo Builder condition block ("pause entries while LIQUIDITY_STRESS").
5. A Delta-side preflight endpoint in front of `/v2/orders`, and user research with Delta options traders to validate the gap hypothesis.

## Research references
- Bifet, A. & Gavaldà, R. (2007). *Learning from Time-Changing Data with Adaptive Windowing.* SIAM SDM, 443–448. https://doi.org/10.1137/1.9781611972771.42
- Prakash, A., James, N., Menzies, M. & Francis, G. (2022). *Structural clustering of volatility regimes for dynamic trading strategies.* Applied Mathematical Finance 28, 236–274. https://arxiv.org/abs/2004.09963
- Cont, R., Kukanov, A. & Stoikov, S. (2014). *The Price Impact of Order Book Events.* J. Financial Econometrics 12(1), 47–88. https://arxiv.org/abs/1011.6402
- Gatheral, J. (2004). *A parsimonious arbitrage-free implied volatility parameterization (SVI).*
- Delta Exchange India API docs https://docs.delta.exchange/ and support articles (Trading Bot, Algo Builder, API Copilot, Options Mark Price).
- Libraries studied for patterns only: River (BSD-3, used as a dependency), NautilusTrader (LGPL-3.0), Freqtrade (GPL-3.0), Hummingbot (Apache-2.0). No code was copied.

*Decision support only. Not investment advice. Risk scores are ordinal indicators, not probabilities of loss.*
