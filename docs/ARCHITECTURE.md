# Delta AEGIS: Architecture

## 1. System overview

```mermaid
flowchart LR
  subgraph Delta["Delta Exchange India (public, read-only)"]
    REST["REST /v2/tickers · /v2/l2orderbook · /v2/products · /v2/history/candles"]
    WS["WebSocket public-socket: ticker · ob_l1 · ob_l2 · spot_price · mark_price · product_updates"]
    TD["Trade Data (historical downloads)"]
  end
  subgraph Sources["data_connectors/"]
    RC["DeltaRestClient<br/>weight budget · 429 backoff · schema validation"]
    WC["DeltaPublicWS<br/>heartbeat 35 s · capped jittered reconnect"]
    IMP["CSV / candle importer<br/>column mapping · validation"]
    CAP["capture.py → data/captured (HISTORICAL)"]
    SIM["replay_engine simulator<br/>seeded · calibrated to capture (SIMULATED)"]
    N["normalize.py → OptionQuote / OrderBook / ChainSnapshot (+ source label)"]
  end
  subgraph Quant["quant_engine/"]
    SURF["surface.py<br/>SVI/quadratic · forward · RR/BF · residual z"]
    LIQ["liquidity.py<br/>spread · depth · OFI · book-walk VWAP"]
    MON["monitor.py<br/>features → robust baselines (gated) → ADWIN → state rules → IsoForest → confidence"]
    REG["regime.py<br/>River ADWIN · state rules · GMM regimes"]
    GRK["greeks.py<br/>position Greeks · stress grid · BS reprice"]
  end
  subgraph Risk["risk_engine/"]
    PF["preflight.py gather_inputs()  (impure)"]
    POL["policy.py decide()  (pure, deterministic)"]
    CFG["config.py PolicyConfig (versioned)"]
  end
  subgraph Backend["backend/app (FastAPI)"]
    ENG["engine.py: DEMO / LIVE sources, mock portfolio, pause"]
    AUD["audit.py: SQLite hash chain, idempotency"]
    API["REST /api/* + WS /ws/stream"]
  end
  UI["frontend (React + TS + Vite + Tailwind + Recharts)<br/>7 screens"]
  REST --> RC --> N
  WS --> WC --> N
  TD --> IMP --> N
  REST --> CAP --> N
  CAP -. calibrates .-> SIM --> N
  N --> MON
  MON --> SURF & LIQ & REG
  N --> GRK
  MON --> PF
  GRK --> PF
  LIQ --> PF
  PF --> POL
  CFG --> POL
  POL --> AUD
  ENG --> API --> UI
  POL --> ENG
```

## 2. Data flow for one preflight

1. **Ingest.** The latest `ChainSnapshot` (LIVE from REST polling, or SIMULATED) goes to `MarketMonitor.ingest()`. This computes 9 features, robust z-scores against the gated baseline, ADWIN updates, Isolation-Forest novelty, the market state, the GMM historical regime and the model confidence.
2. **Gather** (`risk_engine/preflight.gather_inputs`). It collects the contract quote and its residual against the fitted smile, simulates a book-walk fill (respecting the price band), computes contract-level spread and depth z-scores, and calculates pre, incremental and post Greeks plus the worst stress cell. Everything is copied into a JSON-serialisable `PreflightInputs`.
3. **Decide** (`risk_engine/policy.decide`). This is a pure function. It computes 8 component scores, applies the weighted risk indicator and maps it to a model recommendation, then applies 14 deterministic rule floors. The final decision is the most severe of the two, and the function also builds the explanation.
4. **Audit.** `AuditLog.append("DECISION", …, key="preflight:<request_id>")` stores the inputs, the config and the assessment. The idempotency key means a replayed request returns the stored decision. `POST /api/audit/{id}/verify` re-runs `decide()` on the stored snapshot and compares the result field by field.
5. **Human.** The operator records ACKNOWLEDGE / APPROVE / REJECT in the audit chain. A BLOCK cannot be approved inside AEGIS; the trader must change the audited policy instead.

## 3. Safety design

| Concern | Mechanism |
|---|---|
| Stale, disconnected or incomplete data | `UNKNOWN_OR_STALE_DATA` state, rule R1 fails closed for risk-increasing trades, data-quality component at 100, confidence 0. Missing fields stay `None` and are never imputed. |
| Model wrong or over-confident | ML outputs (IsoForest, GMM) only feed the score and confidence. Deterministic rules can only raise severity, never lower it. Low confidence forces REVIEW. |
| Baseline contamination during a long stress episode | Gated learning: baselines update only from fresh CALM observations after warm-up. |
| Trader trapped in a position | Risk-reducing trades are capped at REVIEW by market-condition rules. AEGIS never liquidates or places orders. |
| Operator emergency | `POST /api/control/pause`: every preflight returns REVIEW (rule R10). The action is audited. |
| Tampering | SHA-256 hash chain over all records; `verify_chain()`; a test proves that tampering is detected. |
| Duplicate events | Idempotency keys for preflights and injected scenario events. |
| Exchange limits | Client-side weight budget (50% of the documented quota), 429 backoff honouring `X-RATE-LIMIT-RESET`, at most 150 WebSocket connects per 5 min (backoff 300 s on 429). |
| Secrets | None needed. Only public endpoints are used; `.env` is git-ignored; no keys ever reach the frontend. |

## 4. Integration path into Delta's ecosystem **[PROPOSED]**

- **Phase 1 (this prototype):** a standalone service consuming Delta's public APIs. The trader runs it beside the Delta UI or their API bot. The bot calls `POST /api/preflight` before placing an order, the same way NautilusTrader's RiskEngine sits in front of its ExecutionEngine.
- **Phase 2:** read-only account integration (positions via API key with read permission) instead of the mock portfolio. Trade Data becomes the source for longer historical baselines per contract.
- **Phase 3 (Delta-side):** a preflight panel in the order ticket and an `/v2/preflight` style endpoint that returns the explainable assessment before `/v2/orders`. It would complement the exchange's `greeks_limits_breached` and margin checks. Algo Builder strategies could reference AEGIS state (e.g. "pause entries while LIQUIDITY_STRESS") as a condition block.

## 5. Technology choices

| Choice | Why |
|---|---|
| FastAPI + Pydantic | Typed request validation, auto OpenAPI docs at `/docs`, async WebSocket |
| NumPy / SciPy | Vectorised Black-Scholes; bounded least squares with an analytic SVI Jacobian (~6 ms per smile) |
| River ADWIN | Reference implementation of the Bifet & Gavaldà algorithm (BSD-3) |
| scikit-learn IsolationForest + GaussianMixture | Mature, deterministic with fixed seeds, interpretable enough to explain |
| SQLite + SQLAlchemy | Zero-ops prototype persistence; the hash chain is portable to Postgres or WORM storage |
| React 19 + TypeScript + Vite + Tailwind v4 + Recharts | Fast, typed, production build verified; no runtime CDN dependencies (fonts bundled) |

## 6. Performance (measured on the dev laptop, Windows 11, Python 3.12)

- Simulator: about 5 ms per step for a 124–132 contract chain (vectorised).
- Monitor including two warm-started SVI fits: about 13 ms per step in total with the simulator.
- Full-surface fit on the real 709-contract BTC chain (7 expiries): about 0.2 s cold.
- Backend start-up (BTC + ETH warm-up, 2 × 120 steps, historical GMM fit): about 12 s.
