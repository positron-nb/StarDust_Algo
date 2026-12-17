# DELTA AEGIS: UI/UX upgrade brief

> Purpose of this file: give a designer or an AI assistant everything needed to redesign the AEGIS web app's UI/UX **without breaking how it works**. The copy-paste prompt is at the end (section 12).

---

## 1. What the product is

**DELTA AEGIS** (Adaptive Exposure & Greeks Intelligence System) is a **pre-trade risk check for crypto options** on Delta Exchange India. It was built by Team StarDust for the IIT Bombay Techfest × Delta Exchange hackathon.

- **The core action:** a trader proposes an options trade, for example *sell 1,500 × BTC 60,000 put, 2 days to expiry*. AEGIS returns one of three decisions:
  - **PASS**: go ahead.
  - **REVIEW**: check these things first.
  - **BLOCK**: too risky right now.

  Every decision comes with reasons, numbers and a stored audit record.
- When a trade is BLOCKed or REVIEWed, AEGIS searches nearby **strikes, expiries and sizes**. It shows **safer alternatives** that pass the same policy, each with a **one-click order ticket** for Delta's `/v2/orders`. Orders are dry-run by default.
- **AI trader briefing:** Claude explains the stored decision in plain English or Hinglish. It **cannot change it**, and every number it writes is checked against the decision record.
- **Two data modes:**
  - **DEMO:** a seeded simulator calibrated to a real Delta snapshot, labelled **SIMULATED**.
  - **LIVE:** read-only public Delta Exchange India market data, labelled **LIVE**.

### Who looks at it
1. **Hackathon judges (primary, now):** in ~3 minutes they must understand the journey and believe it is real and useful. They score:

   | Criterion | Points |
   |---|---|
   | Working demo | 25 |
   | Value for Delta | 25 |
   | AI | 15 |
   | **Trader experience** | **15** |
   | Could Delta ship it | 10 |
   | Presentation | 10 |

2. **Options traders on Delta (target users):** they know Greeks, IV and order books. They are busy and want the answer first, details second.

---

## 2. Hard constraints: do NOT break these

1. **Do not change behaviour, data or API calls.** This is a visual and UX upgrade only. Keep every `api.get/post` call, endpoint path, request body and the TypeScript types in `src/lib/api.ts`.
2. **Keep the honesty labels visible on every data panel:**
   - `SIMULATED` (amber), `LIVE` (green), `HISTORICAL` (blue).
   - The amber top-bar badge "Seeded simulator calibrated to a real Delta snapshot - not live market data".
   - "Mock portfolio (SIMULATED)" vs "REAL positions from your Delta account".

   Judges check these. Never make simulated data look live.
3. **Decision colour semantics are fixed:**

   | Decision | Colour |
   |---|---|
   | PASS | `#2fbf71` |
   | REVIEW | `#f2b33d` |
   | BLOCK | `#f0524f` |

   Never use these colours for anything else, such as decorative accents. Decisions must also be readable without colour (text label, plus an icon if you add one).
4. **Safety UX must stay:**
   - BLOCK can never be approved or sent. Its approve button stays disabled, with the reason shown.
   - REVIEW orders need the explicit "I have reviewed…" checkbox before Send.
   - The order ticket shows the exact JSON payload before sending.
   - The "DRY RUN" / "LIVE ORDERS" mode badge stays prominent. Live mode must look clearly dangerous.
   - The emergency "Pause gating" button stays in the top bar.
   - The footer line stays: "Decision support only… A human operator retains control."
5. **The AI briefing panel must say it cannot change the decision.** Show its source badge ("claude-opus-5-5 · numbers verified" vs "Rule-based template") and the note.
6. **Numbers stay in the monospace tabular font** (`.num` class, JetBrains Mono). Never round away precision the backend gives without showing units (USD, vol pts, bps, %).
7. **Dark theme stays the default** (trading desks, projector demos). A light theme is optional and not required.
8. **No new heavy dependencies.** Allowed: what is already in `package.json`. Small additions are acceptable only if clearly justified (for example `@radix-ui/react-tooltip`). No UI kits that fight Tailwind.
9. **Keep routing:** hash routes `#/command`, `#/surface`, `#/liquidity`, `#/stress`, `#/preflight`, `#/replay`, `#/audit` (type `Page` in `src/lib/store.tsx`).
10. **Build must pass:** `npm run build` (`tsc -b && vite build`), with strict TypeScript.

---

## 3. Tech stack and file map

- **Stack:** React 19, TypeScript 7 (strict), Vite 8, Tailwind CSS v4 (CSS-first `@theme` config, no `tailwind.config.js`), Recharts 3, lucide-react icons, fonts Inter Variable plus JetBrains Mono Variable (`@fontsource-variable/*`).
- **Backend:** FastAPI (Python), which serves the built frontend from `frontend/dist` and the API under `/api`. Live updates arrive over WebSocket `/ws/stream`, with a polling fallback.

```
frontend/src/
  main.tsx                 React root
  App.tsx          (284)   App shell: Sidebar, TopBar, page switch, toasts
  index.css        (117)   Tailwind v4 @theme tokens + .panel .label .num .fade-in table.data + Recharts overrides
  lib/
    api.ts         (225)   fetch wrapper (api.get/post/put) + all payload types
    store.tsx      (168)   global store: page routing, status stream (WebSocket→polling), underlying (BTC/ETH), toasts
    format.ts       (91)   fmt.* number/date formatters, STATE_META, DECISION_COLOR, FEATURE_LABEL, ivColor()
    cx.ts                  className join helper
  components/
    ui.tsx         (288)   Panel, Stat, DecisionBadge, StateBadge, SourceBadge, Button, Select, Input,
                           Segmented, Meter, Empty, ErrorNote, Kv, ScoreRing
    charts.tsx      (77)   ZTimeline (z-score timeline with state shading), Legend
    chartUtils.ts          TT_STYLE (Recharts tooltip style)
    Alternatives.tsx (231) "Safer alternatives & order ticket" panel
    Briefing.tsx   (107)   "AI trader briefing" panel
    ValuePanel.tsx  (44)   "Value for Delta, live from this session" stats
  pages/
    CommandCenter.tsx (211)  Surface.tsx (374)  Liquidity.tsx (225)  StressLab.tsx (292)
    Preflight.tsx     (452)  Replay.tsx  (445)  Audit.tsx     (250)
```

---

## 4. Current design system

### Tokens (`src/index.css`, Tailwind v4 `@theme`)
```css
--font-sans: "Inter Variable"; --font-mono: "JetBrains Mono Variable";
/* surfaces (dark → less dark) */
--color-ink-950:#07090c; --color-ink-900:#0b0e12 (page bg); --color-ink-850:#0f1318 (panel bg);
--color-ink-800:#131920; --color-ink-750:#182029; --color-ink-700:#1f2833 (borders);
--color-ink-600:#2a3542; --color-ink-500:#3b4757;
/* text */
--color-fg:#e6ebf1; --color-fg-muted:#93a0b1; --color-fg-faint:#5f6b7b;
/* semantic */
--color-signal:#5eb1ff (primary/accent, links, active nav)
--color-model:#a48bfa (ML/model, AI)
--color-pass:#2fbf71  --color-review:#f2b33d  --color-block:#f0524f
--color-unknown:#8b93a7
--color-sim:#e8a33c (SIMULATED)  --color-hist:#6fa8ff (HISTORICAL)  --color-live:#34d399 (LIVE)
```
- **Market-state colours** (`STATE_META` in `format.ts`): CALM, ELEVATED_VOLATILITY, LIQUIDITY_STRESS, IV_DISLOCATION, EXTREME_STRESS, UNKNOWN_OR_STALE_DATA.
- **Utility classes:**
  - `.panel`: rounded-xl, 1px ink-700 border, ink-850 background.
  - `.label`: 11px uppercase, tracked, faint.
  - `.num`: mono, tabular-nums.
  - `.fade-in`: 0.35s.
  - `.pulse-dot`.
  - `table.data`: sticky header, 12.5px.
- **Type scale in use:** mostly 10.5–13px, with 16px for the decision headline. This is dense, like a terminal.
- **Layout:** fixed 232px sidebar plus a top bar. The main area is a 12-column grid of `Panel`s (`col-span-12 md:col-span-6 xl:col-span-3`, etc.).

### Shared components (`components/ui.tsx`)
| Component | What it is |
|---|---|
| `Panel({title, subtitle, actions, children, className, bodyClass})` | Card with header (title + one-line subtitle + right-side actions) |
| `DecisionBadge({d, size})` | PASS/REVIEW/BLOCK pill in decision colour |
| `StateBadge({s})` | Market-state pill |
| `SourceBadge({s})` | SIMULATED / LIVE / HISTORICAL pill |
| `ScoreRing({score,label,color})` | 0–100 circular gauge |
| `Button`, `Select`, `Input`, `Segmented` | Form controls |
| `Meter`, `Kv`, `Stat`, `Empty`, `ErrorNote` | Small display helpers |

---

## 5. App shell (`App.tsx`)

- **Sidebar** (232px, always visible):
  - Shield logo with "AEGIS / OPTIONS RISK INTELLIGENCE".
  - 7 nav items, each with an icon, label and one-line hint:
    - Command Center: Market state & decisions
    - Surface Intelligence: IV surface & chain
    - Liquidity: Spreads, depth, fills
    - Stress Lab: Greeks & scenarios
    - Trade Preflight: PASS · REVIEW · BLOCK
    - Replay & Validation: Scenarios & evidence
    - Audit & Settings: Reproducible decisions
  - Bottom: model version, policy hash and the decision-support disclaimer.
- **Top bar**, left to right:
  - BTC/ETH switch.
  - Index price.
  - Market-state badge (e.g. "Calm").
  - Data-source badge (SIMULATED/LIVE).
  - Stream status dot ("stream" / reconnecting / polling).
  - Replay controls: **Play**, **+30s**, **Inject** (inject a stress event).
  - **Live data** toggle (DEMO ↔ LIVE).
  - **Pause gating** (red, emergency).
- **Toasts:** bottom-right.

---

## 6. Pages: purpose, content, current issues

### 6.1 Command Center (`#/command`), the landing page
- **Shows:**
  - The "AEGIS risk indicator" gauge (0–100) with reasons and sigma bars for volatility, liquidity and surface.
  - BTC and ETH cards: state, index, ATM IV, realised vol, anomalies, confidence.
  - Data-source status.
  - Feature anomaly timeline (`ZTimeline`: robust z-scores, shaded non-CALM states, ADWIN drift marks).
  - Feature snapshot table.
  - Recent risk decisions (links to audit).
  - **Value for Delta** stats: preflights run, risky trades caught %, safer alternatives offered, orders saved via alternative ($ premium kept on Delta), orders prepared (live / dry run), dangerous orders refused.
- **Issues:**
  - It looks like a quant monitoring screen. A judge does not instantly see "what is AEGIS and what do I do here".
  - There is no clear call-to-action to the core journey (Trade Preflight).
  - The Value-for-Delta panel, which is worth 25 judging points, is at the very bottom.

### 6.2 Surface Intelligence (`#/surface`)
- **Shows:**
  - IV surface heatmap (rows = expiry, columns = strike/forward; empty cells say "outside quoted strikes").
  - Smile chart per expiry: market IV, fitted SVI smile, red ◆ dislocations.
  - Term structure & skew table: ATM IV, 25Δ RR, butterfly, forward method.
  - Dislocated contracts list.
  - Full options chain: calls left, puts right, Greeks. **Clicking a contract opens it in Preflight.**
- **Issues:**
  - Very dense, with tiny 10–11px labels.
  - The heatmap has a lot of empty grey cells.
  - The chain is the most useful thing for a trader but sits at the bottom.

### 6.3 Liquidity (`#/liquidity`)
- **Shows:**
  - L2 order book (top 10 levels per side).
  - Execution-cost simulation (VWAP, slippage in bps and vol points, USD cost, unfilled size).
  - Liquidity deterioration timeline.
  - Historical spread distribution vs now.
- **Issues:** the explanatory subtitles are long and technical. The cost-simulation result is not visually emphasised.

### 6.4 Stress Lab (`#/stress`)
- **Shows:**
  - Portfolio exposure (mock book, or **"Load my Delta positions"** for real positions).
  - "Mock book" reset.
  - Limit utilisation meters (delta USD, vega, gamma per 1%).
  - Stress scenario grid: spot ± and IV ± shocks, Greek-approximation P&L, with a full Black-Scholes repricing tooltip.
- **Issues:**
  - The formula subtitle is intimidating.
  - The REAL vs SIMULATED distinction needs to be even clearer.

### 6.5 Trade Preflight (`#/preflight`): THE core journey, most important page
Top to bottom:
1. **Trade form panel:**
   - Fields: Underlying, Type (Call/Put), Expiry, Strike, Side (Sell/Buy), Contracts (×0.001 BTC). The resolved contract symbol is shown (e.g. `P-BTC-60000-291126`).
   - Buttons: **Demo trade** (fills "sell ~20-delta ~2-day put") and **Analyse**.
   - An empty state shows until then.
2. **Decision header:**
   - Big DecisionBadge and headline, e.g. "BLOCK - Portfolio delta limit; Portfolio gamma limit".
   - Rationale sentence.
   - Meta line: audit #, model recommendation, policy override, risk-increasing/reducing, policy/model version, source badge.
   - 3 ScoreRings: Risk indicator, Liquidity risk, Model confidence.
3. **AI trader briefing** (`Briefing.tsx`):
   - English/Hinglish toggle and an "Explain this decision" button.
   - Output: summary, reasons bullets, "Next step", source badge.
4. **Safer alternatives & order ticket** (`Alternatives.tsx`):
   - Mode badge: DRY RUN / LIVE ORDERS · KEY OK / NO KEY.
   - Up to 3 alternative cards. Each card shows decision, risk (was X), what changed (size 6000 → 3000), premium (and % kept), slippage, post-trade Δ, "fixes: …" rules, and two buttons: **Use this** (re-analyse with that trade) and **One-click order** (opens the ticket).
   - **Order ticket:** JSON payload, explanation, REVIEW acknowledgement checkbox, **Send (dry run)** / Cancel, and a result message.
5. Then several panels:
   - Market & surface (state, IV vs smile).
   - Expected execution cost.
   - Portfolio Greeks impact (before/after).
   - "Which features influenced the decision" (component contribution bar chart).
   - Deterministic policy rules (14 rules; triggered ones highlighted, with observed vs threshold).
   - Explanation (what changed / when / data / models).
   - Human decision (approve / reject / note; BLOCK cannot be approved).
   - "Before vs. now" comparison for the same contract.

**Issues:**
- The page is very long. The three things a trader needs (**decision → why → what to do instead**) are not grouped as one clear story above the fold.
- The ticket and alternatives need more visual weight. They are the "wow" of the demo.
- The form uses many dropdowns. There are no quick size presets and no inline validation.
- On narrow widths the decision header wraps badly: the headline becomes one word per line.

### 6.6 Replay & Validation (`#/replay`)
- **Shows:**
  - Scenario picker: six seeded scenarios (calm, vol shock, liquidity drain, skew dislocation, greeks breach, …) with description and timeline.
  - "How AEGIS responds over time" chart.
  - "By background regime" table (why fixed thresholds fail).
  - "Simulated execution outcomes": strategy A (execute everything) vs B (static alarm) vs C (AEGIS), with P&L and slippage.
  - Historical GMM regimes and walk-forward novelty.
- **Issues:**
  - This is the strongest evidence for judges, but it reads like a research paper.
  - The outcome comparison (A vs B vs C) should be the hero of this page.

### 6.7 Audit & Settings (`#/audit`)
- **Shows:**
  - Audit trail: append-only, SHA-256 hash-chained (decisions, approvals, events, orders, briefings).
  - Record detail with a **Verify / reproduce** button that re-runs the decision on the stored inputs.
  - Editable risk policy & thresholds (versioned and audited).
- **Issues:**
  - The verification result should feel like a trust moment ("✓ reproduced exactly, chain valid").
  - The settings form is plain.

---

## 7. The 3-minute demo journey (optimise the UX for this)

1. Open the **Command Center**: "AEGIS watches the BTC/ETH options market; the state is Calm."
2. Go to **Trade Preflight** → click **Demo trade**, set **6000** contracts → **Analyse**.
3. A big red **BLOCK**: "portfolio delta and gamma limits".
4. Click **Explain this decision**: a plain-language briefing (English or Hinglish).
5. **Safer alternatives**: "sell 3,000 instead: PASS, keeps 50% of the premium". Click **One-click order** → the JSON ticket → **Send (dry run)** → "Decision at send time: PASS".
6. Back on the **Command Center**: Value for Delta counters went up (risky trade caught, order saved, premium kept on Delta).
7. Optional: **Inject** a vol shock from the top bar → the market state turns red → re-run the same trade → it is now stricter. Then **Replay** to show the A/B/C outcome evidence and **Audit → Verify** to show reproducibility.

The redesign should make each step obvious, with as few clicks and as little scrolling as possible.

---

## 8. Upgrade goals (priority order)

1. **Preflight = one clear story.**
   - Order: decision → plain-language why → safer alternative → order ticket, all within the first screen after Analyse.
   - Move the deep diagnostics (rules, components, explanation, Greeks, market) into collapsible sections or tabs ("Why exactly?", "Greeks", "Market", "Audit").
   - Make the alternatives a prominent card row with a clear primary button.
2. **First impression on the Command Center.**
   - A one-line hero: what AEGIS does, plus a primary button "Check a trade →".
   - Market state at a glance.
   - Move "Value for Delta" higher, styled as big KPI tiles.
3. **Readability.**
   - Raise the base text size (body 13–14px, labels at least 11px), improve contrast for `fg-faint` text, and use consistent spacing rhythm.
   - Keep the density professional (it is a trading tool), but less cramped.
4. **Explain the jargon in context.** Add tooltips or info icons for terms like robust z, ADWIN, SVI, vol pts, 25Δ RR, Greeks. Keep the panel subtitles short (≤ 1 line), and move long methodology text into a tooltip or "ⓘ".
5. **Responsiveness.** It currently assumes a ≥1280px desktop. Make it work on:
   - a 1366×768 laptop or projector;
   - tablet (collapsible sidebar);
   - phone at least for the read-only views and the Preflight journey (sidebar becomes a drawer or bottom nav).
6. **States and feedback.**
   - Skeleton loaders instead of blank areas.
   - Clear empty states with a next action.
   - Visible loading on Analyse, Explain and Send.
   - Success/error toasts that are consistent.
   - Disabled buttons that say why.
7. **Accessibility.**
   - WCAG AA contrast.
   - Visible focus rings and full keyboard navigation (form → Analyse with Enter).
   - `aria-label`s on icon buttons.
   - Decisions are not conveyed by colour alone.
   - Respect `prefers-reduced-motion`.
8. **Polish.**
   - Consistent icon use (lucide).
   - Subtle motion on decision reveal.
   - Number formatting with units.
   - A crisper sidebar active state.
   - A nicer order-ticket "receipt" look.
   - A DRY RUN vs LIVE visual language: LIVE gets a red outline and a warning.

## 9. Things to avoid
- Fake or decorative numbers, or "AI magic" visuals that overstate what the system does.
- Hiding the SIMULATED label, or making BLOCK look less serious.
- Light-mode-only or low-contrast "glassmorphism" that becomes unreadable on a projector.
- Rewriting the data layer, store or API types.
- Adding a router library: hash routing via `useStore().go(page)` is fine.

---

## 10. Data the UI receives (key types from `src/lib/api.ts`)

```ts
type Decision = 'PASS' | 'REVIEW' | 'BLOCK'
type MarketState = 'CALM' | 'ELEVATED_VOLATILITY' | 'LIQUIDITY_STRESS' | 'IV_DISLOCATION' | 'EXTREME_STRESS' | 'UNKNOWN_OR_STALE_DATA'

interface Assessment {             // POST /api/preflight {underlying, symbol, side, quantity}
  audit_id: number; decision: Decision; model_recommendation: Decision; policy_override: boolean
  risk_score: number; liquidity_score: number; model_confidence: number   // 0-100, 0-100, 0-1
  volatility_state: MarketState; risk_increasing: boolean; headline: string
  components: { name; score; weight; contribution; drivers: string[] }[]          // 8 components
  rules: { id; name; triggered; floor: Decision; observed; threshold; message }[] // 14 rules
  explanation: { what_changed[]; when[]; data_sources; models; thresholds_crossed[];
                 greeks_impact: {pre, incremental, post, stress_worst_pre_usd, stress_worst_post_usd};
                 top_score_drivers[]; rationale: string }
  inputs?: { contract, market, liquidity: { fill: Fill, ... }, exposure }
  model_version: string; policy_version: string
}

// POST /api/preflight/alternatives -> { original:{symbol, decision, risk_score, triggered[], est_premium_usd, order},
//   alternatives: [{ symbol, side, quantity, kind, change, decision, risk_score, strike, expiry, delta,
//                    est_premium_usd, premium_kept_pct, slippage_volpts, post_delta_usd,
//                    resolves: string[], still_triggered: string[], order: object|null }], evaluated, note, source }
// POST /api/orders/submit {underlying, order, client_request_id, acknowledge_review, from_alternative, original_symbol}
//   -> { decision, sent: boolean, mode: 'dry_run'|'live', message, ... }   (403 if BLOCK)
// POST /api/audit/{id}/briefing {language:'en'|'hinglish'}
//   -> { summary, reasons: string[], next_step, source:'claude'|'template', model?, note? }
// GET  /api/value -> { preflights, pass, review, block, alternatives_offered, orders_prepared,
//                      orders_from_alternative, premium_from_alternatives_usd, orders_sent_live,
//                      orders_dry_run, blocked_orders_refused, share_blocked_or_review_pct, events[] }
// GET  /api/account/status -> { configured, order_mode, base_url, key_hint, portfolio_source }
// GET  /api/status (+ WebSocket /ws/stream) -> Status { mode:'DEMO'|'LIVE', data_label, paused, playing,
//      scenario, underlyings: { BTC: UnderlyingStatus, ETH: UnderlyingStatus }, live, ... }
// Others: /api/market/{u}/chain|surface|liquidity|regime, /api/portfolio/{u}, /api/stress,
//         /api/audit, /api/audit/{id}, /api/audit/{id}/verify, /api/audit/{id}/approval, /api/policy,
//         /api/validation, /api/scenarios, /api/scenario/load|play, /api/account/{u}/load-positions
```

---

## 11. What I want back from you (deliverable format)

- **First, a short design plan:**
  - layout changes per page;
  - updated tokens (colours, type scale, spacing, radius);
  - the new Preflight information architecture as a simple wireframe in text or ASCII.
- **Then the code, as complete files** (not fragments) for every file you change, with the exact path (e.g. `frontend/src/pages/Preflight.tsx`):
  - Start with `index.css`, `components/ui.tsx`, `App.tsx`, `pages/Preflight.tsx`, `components/Alternatives.tsx`, `components/Briefing.tsx`, `pages/CommandCenter.tsx`, `components/ValuePanel.tsx`.
  - Then the remaining pages.
- **Rules for the code:**
  - Keep every import path, export name, prop interface and API call working, so the app compiles with `npm run build`.
  - If you add a component (e.g. `Tooltip`, `Collapsible`, `Tabs`, `Skeleton`), put it in `components/ui.tsx` or a new file, built with Tailwind only.
  - Mark anything you were unsure about with `// TODO(check):` rather than guessing at backend fields.

---

## 12. Copy-paste prompt for ChatGPT

```
You are a senior product designer and React/TypeScript/Tailwind engineer.

I am attaching a design brief (UI_UX_BRIEF.md) for "DELTA AEGIS", a pre-trade risk check for crypto
options on Delta Exchange (PASS / REVIEW / BLOCK decisions, safer alternatives with a one-click order
ticket, a grounded AI briefing). It is a hackathon project that judges will see live for ~3 minutes,
so "Trader experience" and "Presentation" matter a lot.

Your task: upgrade the UI/UX of the existing React 19 + TypeScript + Vite + Tailwind CSS v4 + Recharts
+ lucide-react frontend, following the brief exactly.

Must follow:
1. Visual/UX upgrade only. Do NOT change behaviour, API endpoints, request bodies, or the types in
   src/lib/api.ts. The app must still compile with `npm run build` (strict TypeScript).
2. Keep all honesty and safety UX from section 2 of the brief: SIMULATED/LIVE/HISTORICAL labels,
   fixed PASS/REVIEW/BLOCK colours, BLOCK can never be approved or sent, REVIEW needs the
   acknowledgement checkbox, DRY RUN vs LIVE mode badge, the "Pause gating" button, the
   decision-support disclaimer, and the AI briefing's "cannot change the decision" message and
   source badge.
3. Dark theme by default; WCAG AA contrast; keyboard accessible; responsive down to a 1366x768
   laptop, tablet and phone (sidebar becomes a drawer or bottom nav).
4. No new heavy dependencies. Tailwind v4 uses the CSS-first @theme block in src/index.css (no
   tailwind.config.js).

Priorities (section 8): (1) make Trade Preflight one clear story above the fold: decision, then a
plain-language why, then a safer alternative, then the order ticket, with the deep diagnostics in
tabs or collapsibles; (2) give the Command Center a clear hero, a "Check a trade" call-to-action and
Value-for-Delta KPI tiles near the top; (3) readability (bigger base text, better contrast, spacing);
(4) jargon tooltips; (5) responsiveness; (6) loading, empty and error states; (7) accessibility;
(8) polish.

Output format:
A) A short design plan: per-page layout changes, updated design tokens, and an ASCII wireframe of
   the new Preflight page.
B) Complete, compilable files (full contents, not snippets) for each file you change, each with
   its path, starting with: src/index.css, src/components/ui.tsx, src/App.tsx,
   src/pages/Preflight.tsx, src/components/Alternatives.tsx, src/components/Briefing.tsx,
   src/pages/CommandCenter.tsx, src/components/ValuePanel.tsx. If the answer gets long, stop after a
   file boundary and say "continue" so I can ask for the rest.
C) Mark anything you could not verify against the brief with `// TODO(check):` instead of
   inventing backend fields.

Before writing code, ask me for the current source of any file you need to edit. I will paste it,
because you must preserve its props, state, effects and API calls exactly.
```

> **Tip:** paste this brief first, then the prompt, then, when it asks, the current file contents (start with `src/index.css`, `src/components/ui.tsx`, `src/App.tsx`, `src/pages/Preflight.tsx`). After you get the files back, put them in place and run `npm run build` in `frontend/`. The FastAPI server serves the new `dist/` automatically on restart; a browser refresh picks it up.
