// Builds pitch/DELTA_AEGIS_PITCH.pptx - exactly six slides following the official Round-1 structure.
// node pitch/build/build_deck.js
const path = require("path");
const fs = require("fs");
const pptxgen = require("pptxgenjs");
// apply_theme.js comes from the pptx authoring skill (writes theme colours into the deck); set APPLY_THEME_JS to its path
const { applyTheme } = require(process.env.APPLY_THEME_JS || path.join(__dirname, "apply_theme.js"));

const ROOT = path.resolve(__dirname, "..", "..");
const OUT = path.join(ROOT, "pitch", "DELTA_AEGIS_PITCH.pptx");
const SHOTS = path.join(__dirname, "screens");
const V = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "validation_results.json"), "utf8"));
const U = JSON.parse(fs.readFileSync(path.join(__dirname, "usecase_numbers.json"), "utf8"));

const THEME = {
  name: "Delta AEGIS Terminal",
  headFontFace: "Calibri",
  bodyFontFace: "Calibri",
  colors: {
    dk1: "0B0E12", lt1: "E6EBF1", dk2: "161C25", lt2: "93A0B1",
    accent1: "5EB1FF", accent2: "2FBF71", accent3: "F2B33D", accent4: "F0524F", accent5: "A48BFA", accent6: "E8A33C",
    hlink: "5EB1FF", folHlink: "A48BFA",
  },
};
const BG = "0B0E12";

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE"; // 13.333 x 7.5
pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
pres.title = "Delta AEGIS - Adaptive Exposure & Greeks Intelligence System";
pres.subject = "IIT Bombay Techfest 2026-27 - Delta Exchange Algo Trading Innovation Challenge";
const C = pres.SchemeColor;
const INK = C.text1, TXT = C.background1, PANEL = C.text2, MUTED = C.background2;
const BLUE = C.accent1, GREEN = C.accent2, AMBER = C.accent3, RED = C.accent4, VIOLET = C.accent5, SIM = C.accent6;

// ------------------------------------------------------------------ layout
pres.defineSlideMaster({
  title: "AEGIS_CONTENT",
  background: { color: BG },
  objects: [
    { placeholder: { options: { name: "kicker", type: "body", x: 0.6, y: 0.34, w: 10.5, h: 0.32, fontSize: 12, bold: true, color: BLUE, charSpacing: 2, margin: 0, valign: "middle" }, text: "SECTION" } },
    { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 0.66, w: 12.15, h: 0.78, fontSize: 28, bold: true, color: TXT, margin: 0, valign: "middle", align: "left" }, text: "Title" } },
    { placeholder: { options: { name: "refs", type: "body", x: 0.6, y: 6.82, w: 11.3, h: 0.3, fontSize: 10, color: MUTED, margin: 0, valign: "middle" }, text: "References" } },
    { text: { text: "Delta AEGIS  ·  IIT Bombay Techfest 2026–27  ·  Delta Exchange Algo Trading Innovation Challenge", options: { x: 0.6, y: 7.12, w: 9, h: 0.26, fontSize: 10, color: MUTED, margin: 0, valign: "middle", isTextBox: true } } },
  ],
  slideNumber: { x: 12.25, y: 7.12, w: 0.5, h: 0.26, fontSize: 10, color: MUTED, align: "right" },
});

// ------------------------------------------------------------------ helpers
let nameSeq = 0;
const nm = (s) => `${s}-${++nameSeq}`;
function panel(slide, x, y, w, h, opts = {}) {
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, {
    x, y, w, h, rectRadius: 0.08, fill: { color: opts.fill || PANEL, transparency: opts.transparency || 0 },
    line: opts.line ? { color: opts.line, width: 1 } : { type: "none" }, objectName: nm(opts.name || "panel"),
  });
}
function text(slide, t, x, y, w, h, o = {}) {
  slide.addText(t, { x, y, w, h, margin: 0, valign: o.valign || "top", isTextBox: true, fontSize: 14, color: TXT, objectName: nm(o.name || "text"), ...o });
}
function pill(slide, label, x, y, color, w = 1.05) {
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h: 0.36, rectRadius: 0.08, fill: { color, transparency: 82 }, line: { color, width: 1 }, objectName: nm("pill") });
  text(slide, label, x, y, w, 0.36, { fontSize: 12, bold: true, color, align: "center", valign: "middle", charSpacing: 2, name: "pill-label" });
}
function numDot(slide, n, x, y, color = BLUE, d = 0.38) {
  slide.addShape(pres.shapes.OVAL, { x, y, w: d, h: d, fill: { color, transparency: 80 }, line: { color, width: 1 }, objectName: nm("dot") });
  text(slide, String(n), x, y, d, d, { fontSize: 13, bold: true, color, align: "center", valign: "middle", name: "dot-num" });
}
function stat(slide, big, label, x, y, w, color = BLUE, bigSize = 30) {
  text(slide, big, x, y, w, 0.55, { fontSize: bigSize, bold: true, color, fontFace: "Consolas", valign: "bottom", name: "stat-big" });
  text(slide, label, x, y + 0.6, w, 0.62, { fontSize: 12, color: MUTED, name: "stat-label" });
}
function arrow(slide, x1, y1, x2, y2, color = MUTED) {
  slide.addShape(pres.shapes.LINE, { x: x1, y: y1, w: x2 - x1, h: y2 - y1, line: { color, width: 1.5, endArrowType: "triangle" }, objectName: nm("arrow") });
}
const pct = (v, d = 0) => `${(v * 100).toFixed(d)}%`;
const NB = "\u00A0"; // keep numbers and units together
const bl = (items, extra = {}) => items.map((t, i) => ({ text: t, options: { bullet: { indent: 14 }, breakLine: i < items.length - 1, ...extra } }));

// ================================================================== Slide 1
pres.addSection({ title: "1 · Features & product understanding" });
{
  const s = pres.addSlide({ masterName: "AEGIS_CONTENT", sectionTitle: "1 · Features & product understanding" });
  s.addText("01  ·  SELECTED ALGOHUB FEATURES & PRODUCT UNDERSTANDING", { placeholder: "kicker" });
  s.addText("Delta AEGIS — Adaptive Exposure & Greeks Intelligence System", { placeholder: "title" });
  text(s, "Know when the options market has changed — before you trade.", 0.6, 1.5, 7.1, 0.4, { fontSize: 18, italic: true, color: BLUE });
  text(s, [
    { text: "Team StarDust  ·  TM-4FFBEC6EF6E", options: { bold: true, color: TXT, breakLine: true } },
    { text: "Abhishek Kumar Singh (Leader) · Abhinav Rai · Naman Singh · Gaurav Singh Rajpoot", options: { fontSize: 10.5, color: MUTED } },
  ], 7.75, 1.4, 5.0, 0.62, { fontSize: 14, align: "right", valign: "middle", name: "team" });

  const cards = [
    { x: 0.6, title: "APIs", tag: "Programmatic trading · market data · execution", today: [
      "Option chain with Greeks, bid/ask/mark IV and OI (REST tickers, WebSocket ticker)",
      "L1/L2 order books, trades, mark and spot price, product-disruption events",
      "Order placement guarded by exchange risk checks (margin, options Greek limits)",
    ], use: "F&O traders run bots, custom screeners and automated hedges on it." },
    { x: 4.75, title: "Trade Data", tag: "Historical data for research and backtesting", today: [
      "Historical tick-by-tick data downloads from AlgoHub",
      "Public candle history: OHLC plus MARK:, OI: and FUNDING: series",
      "Up to 2,000 candles per call, 1-minute to 1-week resolution",
    ], use: "Traders backtest, research and calibrate models with it." },
  ];
  for (const c of cards) {
    panel(s, c.x, 2.12, 3.95, 3.25);
    text(s, c.title, c.x + 0.25, 2.27, 3.5, 0.42, { fontSize: 22, bold: true });
    text(s, c.tag, c.x + 0.25, 2.7, 3.5, 0.3, { fontSize: 12, color: MUTED });
    text(s, bl(c.today), c.x + 0.25, 3.08, 3.5, 1.55, { fontSize: 13, paraSpaceAfter: 4 });
    text(s, c.use, c.x + 0.25, 4.7, 3.5, 0.55, { fontSize: 12.5, italic: true, color: BLUE });
  }
  panel(s, 8.9, 2.12, 3.85, 3.25, { fill: BLUE, transparency: 90, line: BLUE });
  text(s, "Why these two", 9.15, 2.27, 3.4, 0.42, { fontSize: 22, bold: true, color: BLUE });
  text(s, [
    { text: "Options intelligence needs the live chain and book (APIs) plus a memory of what is normal (Trade Data).", options: { bullet: { indent: 14 }, breakLine: true } },
    { text: "Trading Bot webhooks cannot trade option symbols. Algo Builder and API Copilot already cover strategy building and code help.", options: { bullet: { indent: 14 }, breakLine: true } },
    { text: "AEGIS joins both features in one product.", options: { bullet: { indent: 14 } } },
  ], 9.15, 2.8, 3.4, 2.45, { fontSize: 13, paraSpaceAfter: 6 });

  panel(s, 0.6, 5.55, 12.15, 1.15, { fill: PANEL });
  [["709", "live BTC option contracts across 7 expiries, from Delta India's public API", 0.85],
   ["<1e-4", "median error: Delta's Greeks match Black-Scholes per 1 BTC (305 contracts)", 4.85],
   ["5", "public WebSocket channels captured live and parsed (ticker, ob_l1, ob_l2, mark_price, spot_price)", 9.0]].forEach(([b, l, x]) => {
    const wide = b.length > 3;
    text(s, b, x, 5.6, wide ? 1.5 : 0.9, 1.05, { fontSize: 28, bold: true, color: GREEN, fontFace: "Consolas", valign: "middle" });
    text(s, l, x + (wide ? 1.55 : 0.95), 5.6, wide ? 2.2 : 2.75, 1.05, { fontSize: 12, color: MUTED, valign: "middle" });
  });
  s.addText("Sources: docs.delta.exchange (27 Nov 2026); Delta support articles 80001141030, 80001203367, 80001181136; live API captures in data/captured/", { placeholder: "refs" });
  s.addNotes(
    "We chose APIs and Trade Data because options risk intelligence needs two things: the live option chain and order book, and a memory of what normal looks like. " +
    "Delta's APIs already expose everything we need: Greeks, bid, ask and mark IV, open interest, L1 and L2 books, mark and spot prices, and product disruption events. Orders are protected by exchange-side checks such as margin and options Greek limits. " +
    "Trade Data and the public candle API provide history, including mark-price and OI series. " +
    "We verified this hands-on. We pulled 709 live BTC option contracts and captured five public WebSocket channels plus the heartbeat. We also re-priced 305 options to confirm Delta's Greeks are Black-Scholes per one BTC, with vega per vol point and theta per day. " +
    "We did not pick Trading Bot: its TradingView webhook cannot trade option symbols. Algo Builder and API Copilot already cover strategy building and coding help."
  );
}

// ================================================================== Slide 2
pres.addSection({ title: "2 · Problem & product gap" });
{
  const s = pres.addSlide({ masterName: "AEGIS_CONTENT", sectionTitle: "2 · Problem & product gap" });
  s.addText("02  ·  PROBLEM IDENTIFICATION & PRODUCT GAP", { placeholder: "kicker" });
  s.addText("Every input is in Delta's API — the judgement is still manual", { placeholder: "title" });
  text(s, "Before a short-dated options trade, the trader must answer in seconds:", 0.6, 1.55, 5.75, 0.35, { fontSize: 14, color: MUTED });
  const qs = [
    ["Has the volatility surface moved abnormally?", "Today: raw IV per contract, no historical context"],
    ["Is the liquidity real?", "Today: mark price is not executable; books are thin and gappy"],
    ["Has the market regime changed?", "Today: no live comparison against history"],
    ["What does this trade do to my book?", "Today: Greeks per contract, not against my own limits"],
    ["Can I trust the data right now?", "Today: feed age, auctions and disruptions checked by hand"],
  ];
  qs.forEach(([q, t], i) => {
    const y = 2.05 + i * 0.72;
    numDot(s, i + 1, 0.6, y + 0.04);
    text(s, q, 1.12, y, 4.95, 0.34, { fontSize: 15, bold: true });
    text(s, t, 1.12, y + 0.33, 4.95, 0.3, { fontSize: 12, color: MUTED });
  });

  const ev = [
    ["87.7%", "of individual Indian equity-F&O traders lost money in FY26. Costs alone turned ~4.4 lakh of them from gross profit to net loss. (SEBI; equity F&O context, not Delta data)", AMBER],
    ["12%→95%", "median realised vol of the 4 regimes found in REAL Delta BTC data (83 days). In walk-forward tests, 42% of hours in the latest 17-day block fell outside the historical model's range. (our analysis)", BLUE],
    ["2.5×", "smaller error in the executable price from walking the order book than from trusting mark (0.34 vs 0.83 vol pts; SIMULATED, calibrated to a real Delta book)", GREEN],
  ];
  ev.forEach(([big, label, col], i) => {
    const y = 1.6 + i * 1.32;
    panel(s, 6.55, y, 6.2, 1.18);
    text(s, big, 6.8, y + 0.14, 2.45, 0.9, { fontSize: 26, bold: true, color: col, fontFace: "Consolas", valign: "middle" });
    text(s, label, 9.3, y + 0.1, 3.3, 1.0, { fontSize: 12, color: TXT, valign: "middle" });
  });
  panel(s, 0.6, 5.72, 12.15, 0.95, { fill: RED, transparency: 90, line: RED });
  text(s, [
    { text: "The gap  ", options: { bold: true, color: RED } },
    { text: "Delta already rejects orders that breach margin or options Greek limits. Missing is the layer before the order: what changed versus history, what the trade will really cost, and why it is unsuitable under the trader's own policy, explained and auditable.", options: { color: TXT } },
  ], 0.85, 5.8, 11.7, 0.8, { fontSize: 14, valign: "middle" });
  s.addText("SEBI FY26 F&O study (press coverage: businesstoday.in, outlookmoney.com); Delta API docs (greeks_limits_breached); Algo Builder & API Copilot guides; docs/VALIDATION_REPORT.md", { placeholder: "refs" });
  s.addNotes(
    "Every input a trader needs is already in Delta's API. The problem is synthesis under time pressure. " +
    "Before selling a two-day put, the trader has to know whether the surface moved abnormally, whether the visible liquidity is real, whether the regime changed, what the trade does to their Greeks, and whether the data is even fresh. Today they assemble that by hand from raw fields. " +
    "The evidence: SEBI reports 87.7 percent of individual equity F&O traders lost money in FY26, with costs alone flipping 4.4 lakh traders to a loss. That is Indian equity, so we use it only as context. " +
    "On Delta's own BTC data, realised volatility moved through four regimes from 12 to 95 percent in 83 days, so a fixed rule tuned last month is wrong this month. " +
    "And mark price is not an executable price. Delta's own Algo Builder guide warns that live liquidity and slippage can differ. " +
    "Delta's exchange checks answer whether an order is allowed. Nobody answers whether it is suitable now, and why."
  );
}

// ================================================================== Slide 3
pres.addSection({ title: "3 · AI-assisted innovation" });
{
  const s = pres.addSlide({ masterName: "AEGIS_CONTENT", sectionTitle: "3 · AI-assisted innovation" });
  s.addText("03  ·  PROPOSED AI-ASSISTED INNOVATION", { placeholder: "kicker" });
  s.addText("AEGIS: an explainable preflight layer between Delta's data and your order", { placeholder: "title" });
  // inputs
  panel(s, 0.6, 2.05, 1.75, 1.3, { line: BLUE });
  text(s, [{ text: "APIs", options: { bold: true, breakLine: true } }, { text: "live chain, books, mark, events", options: { fontSize: 11.5, color: MUTED } }], 0.72, 2.15, 1.55, 1.1, { fontSize: 15, valign: "middle" });
  panel(s, 0.6, 3.6, 1.75, 1.3, { line: BLUE });
  text(s, [{ text: "Trade Data", options: { bold: true, breakLine: true } }, { text: "history defines normal", options: { fontSize: 11.5, color: MUTED } }], 0.72, 3.7, 1.55, 1.1, { fontSize: 15, valign: "middle" });
  arrow(s, 2.42, 3.45, 2.75, 3.45);
  const eng = [
    ["Volatility Surface Engine", "SVI smile per expiry · skew & term · IV dislocation", BLUE],
    ["Liquidity Intelligence", "spread & depth vs baseline · OFI · book-walk VWAP", BLUE],
    ["Online Drift Detection", "River ADWIN on 9 live features: when did it change?", VIOLET],
    ["Regime & Novelty Models", "GMM regimes from real history · Isolation Forest novelty", VIOLET],
    ["Greeks & Stress Engine", "portfolio Δ Γ Vega Θ · ±2% spot × ±10 vol stress grid", BLUE],
  ];
  eng.forEach(([t, d, col], i) => {
    const y = 1.72 + i * 0.75;
    panel(s, 2.8, y, 4.1, 0.65);
    text(s, t, 2.98, y + 0.05, 3.8, 0.28, { fontSize: 14, bold: true, color: col });
    text(s, d, 2.98, y + 0.34, 3.85, 0.27, { fontSize: 11.5, color: MUTED });
  });
  arrow(s, 6.98, 3.45, 7.3, 3.45);
  panel(s, 7.35, 2.05, 1.95, 2.85, { fill: GREEN, transparency: 90, line: GREEN });
  text(s, [{ text: "Explainable risk policy", options: { bold: true, breakLine: true } }, { text: "deterministic rules can only tighten a decision", options: { fontSize: 11.5, color: MUTED } }], 7.47, 2.15, 1.75, 1.05, { fontSize: 14 });
  pill(s, "PASS", 7.6, 3.27, GREEN, 1.45);
  pill(s, "REVIEW", 7.6, 3.71, AMBER, 1.45);
  pill(s, "BLOCK", 7.6, 4.15, RED, 1.45);
  text(s, "+ hash-chained audit", 7.47, 4.55, 1.75, 0.3, { fontSize: 11.5, color: MUTED });

  const diff = [
    ["Not another signal bot", "No price prediction, no buy/sell signals, no strategy generator. Never places or liquidates orders."],
    ["Complements Delta's checks", "Exchange checks: “is this order allowed?” AEGIS, earlier: “is it suitable now, versus history and my policy, and why?”"],
    ["AI where it earns its place", "Unsupervised drift and regime models flag what changed and when. A transparent policy decides; low confidence forces review."],
  ];
  diff.forEach(([h, b], i) => {
    const y = 1.68 + i * 1.3;
    text(s, h, 9.65, y, 3.1, 0.32, { fontSize: 15, bold: true, color: i === 0 ? AMBER : i === 1 ? BLUE : VIOLET });
    text(s, b, 9.65, y + 0.34, 3.1, 0.9, { fontSize: 12, color: TXT });
  });
  panel(s, 0.6, 5.62, 12.15, 1.05);
  text(s, [
    { text: "Every decision explains ", options: { color: MUTED } },
    { text: "what changed · when (ADWIN change point) · which data · which model · how unusual (robust σ vs history) · which threshold · Greek impact · why", options: { bold: true } },
    { text: ". It is stored with its full input snapshot, so it can be reproduced bit-for-bit.", options: { color: MUTED } },
  ], 0.85, 5.7, 11.7, 0.9, { fontSize: 14, valign: "middle" });
  s.addText("Bifet & Gavaldà 2007 (ADWIN, SIAM SDM); Prakash et al. 2022 (volatility regimes, Appl. Math. Finance); Cont, Kukanov & Stoikov 2014 (order-flow imbalance, JFEC); Gatheral 2004 (SVI)", { placeholder: "refs" });
  s.addNotes(
    "AEGIS sits between Delta's data and the trader's order. Five engines feed one explainable policy. " +
    "The surface engine fits an SVI smile per expiry. It measures skew and term structure and flags single contracts whose IV is dislocated from their own smile. " +
    "Liquidity intelligence compares spread and depth with their historical baseline, tracks order-flow imbalance from Cont, Kukanov and Stoikov, and walks the real book to price the order. " +
    "ADWIN, from Bifet and Gavaldà, detects when each feature's distribution changed. A Gaussian mixture fitted on real Delta history, following the volatility-regime literature, tells us which historical regime we resemble and when conditions are novel. " +
    "The Greeks engine adds the trade to the portfolio and stresses it. " +
    "This is not a signal bot: it never predicts prices or places orders. It complements Delta's exchange checks by answering a different question, earlier, with a full explanation."
  );
}

// ================================================================== Slide 4
pres.addSection({ title: "4 · Real-world use case" });
{
  const [b, a] = U;
  const s = pres.addSlide({ masterName: "AEGIS_CONTENT", sectionTitle: "4 · Real-world use case" });
  s.addText("04  ·  REAL-WORLD TRADING USE CASE", { placeholder: "kicker" });
  s.addText("Same trade, 90 seconds apart: PASS → BLOCK, with the reasons", { placeholder: "title" });
  text(s, [
    { text: "Short-strangle holder wants to sell 1,500 contracts (1.5 BTC) of the 2-day 60,000 put (~20Δ).  ", options: {} },
    { text: "Demo data: SIMULATED, calibrated to a real Delta snapshot", options: { color: SIM } },
  ], 0.6, 1.52, 12.15, 0.34, { fontSize: 14, color: MUTED });
  const steps = [
    ["Selects the put in the chain and clicks Analyse", MUTED],
    [`09:10:00 · PASS, risk ${b.score.toFixed(0)}/100: calm market, $${b.cost.toFixed(0)} cost vs mid`, GREEN],
    [`Shock: spot −${((1 - a.spot / b.spot) * 100).toFixed(1)}%, ATM IV ${b.atm_iv.toFixed(0)}% → ${a.atm_iv.toFixed(0)}%, spreads ×2.8`, AMBER],
    [`09:11:30 · same trade → BLOCK, risk ${a.score.toFixed(0)}/100`, RED],
    ["Opens the explanation: what changed, when (ADWIN), which rule fired", BLUE],
    ["Rejects the trade. The decision is audited and reproducible", VIOLET],
  ];
  steps.forEach(([t, col], i) => {
    const y = 2.05 + i * 0.6;
    numDot(s, i + 1, 0.6, y, col, 0.36);
    text(s, t, 1.1, y - 0.02, 3.35, 0.56, { fontSize: 12.5, valign: "middle" });
  });
  s.addImage({ path: path.join(SHOTS, "crop_block.png"), x: 4.7, y: 2.0, w: 8.05, h: 8.05 * 939 / 2334, objectName: "screenshot-preflight-block", altText: "AEGIS Trade Preflight screen showing a BLOCK decision with risk indicator 77, liquidity risk 100, execution cost and portfolio Greeks impact" });
  // before/after table
  // table cells take literal hex (theme values) - scheme colours are not reliable inside tables
  const H = { txt: "E6EBF1", muted: "93A0B1", green: "2FBF71", red: "F0524F", panel: "161C25" };
  const hdr = { bold: true, color: H.muted, fontSize: 11.5, fill: { color: H.panel } };
  const cell = (t, o = {}) => ({ text: t, options: { fontSize: 12.5, color: H.txt, ...o } });
  const rows = [
    [cell("", hdr), cell("Decision", hdr), cell("Market state", hdr), cell("ATM IV", hdr), cell("Spread (vol pts)", hdr), cell("Cost vs mid", hdr), cell("Post-trade Δ (limit $60k)", hdr)],
    [cell("09:10:00", { color: H.muted }), cell(`PASS · ${b.score.toFixed(0)}`, { bold: true, color: H.green }), cell("CALM"), cell(`${b.atm_iv.toFixed(1)}%`), cell(b.spread.toFixed(2)), cell(`$${b.cost.toFixed(0)}`), cell(`$${(b.post_delta / 1000).toFixed(0)}k`)],
    [cell("09:11:30", { color: H.muted }), cell(`BLOCK · ${a.score.toFixed(0)}`, { bold: true, color: H.red }), cell("EXTREME STRESS", { color: H.red }), cell(`${a.atm_iv.toFixed(1)}%  (+${a.z.atm_iv}σ)`), cell(`${a.spread.toFixed(2)}  (+${a.z.spread}σ)`), cell(`$${a.cost.toFixed(0)}`), cell(`$${(a.post_delta / 1000).toFixed(0)}k`, { color: H.red })],
  ];
  s.addTable(rows, { x: 4.7, y: 5.38, w: 8.05, colW: [0.85, 1.05, 1.45, 1.3, 1.35, 0.85, 1.2], rowH: 0.36, border: { type: "solid", pt: 0.5, color: "263040" }, fill: { color: BG }, valign: "middle", margin: 0.05, objectName: "before-after-table" });
  s.addText("Recorded from the running prototype: scenario 'normal', seed 7, inject vol shock, +90 s (demo/DEMO_SCRIPT.md; numbers in pitch/build/usecase_numbers.json). Policy 936c9d084796.", { placeholder: "refs" });
  s.addNotes(
    "Here is the user journey from our working prototype. The trader holds a short strangle and wants to sell one and a half BTC of the two-day 60,000 put. " +
    "At 09:10 AEGIS says PASS with a risk indicator of 23. The market is calm, execution cost against mid is about eight dollars, and Greeks stay inside limits. " +
    "We then inject a volatility shock. Spot falls 3.3 percent, front ATM IV jumps from about 51 to 68 percent, and spreads nearly triple. " +
    "Ninety seconds later the same trade gets BLOCK with 77. The screen shows exactly why: realised vol is 73 robust sigma and spreads are 19 sigma above baseline. The post-trade delta of 133 thousand dollars breaches the 60 thousand limit, and the extreme-stress rule blocks new risk. " +
    "The trader sees which features drove the score, which ADWIN change points fired, and when. They can acknowledge or reject, and every decision can be reproduced from its stored snapshot."
  );
}

// ================================================================== Slide 5
pres.addSection({ title: "5 · Technical approach & feasibility" });
{
  const s = pres.addSlide({ masterName: "AEGIS_CONTENT", sectionTitle: "5 · Technical approach & feasibility" });
  s.addText("05  ·  TECHNICAL APPROACH & FEASIBILITY", { placeholder: "kicker" });
  s.addText("Built on Delta's documented public APIs, and working today", { placeholder: "title" });
  const X0 = 0.6, W = 7.6;
  const src = [
    ["REST", "tickers · l2orderbook · products · candles (MARK:, OI:)"],
    ["WebSocket", "ticker · ob_l1 · ob_l2 · mark_price · spot_price · product_updates"],
    ["Trade Data", "validated tick-CSV importer (configurable mapping)"],
  ];
  src.forEach(([h, d], i) => {
    const w = (W - 0.3) / 3, x = X0 + i * (w + 0.15);
    panel(s, x, 1.62, w, 0.92, { line: BLUE });
    text(s, [{ text: h, options: { bold: true, color: BLUE, breakLine: true } }, { text: d, options: { fontSize: 11.5, color: MUTED } }], x + 0.12, 1.68, w - 0.24, 0.82, { fontSize: 14 });
  });
  arrow(s, X0 + W / 2, 2.58, X0 + W / 2, 2.78);
  panel(s, X0, 2.8, W, 0.5);
  text(s, [{ text: "Normalisation  ", options: { bold: true } }, { text: "LIVE / HISTORICAL / SIMULATED labels · freshness · schema checks · no imputation", options: { color: MUTED, fontSize: 12 } }], X0 + 0.15, 2.8, W - 0.3, 0.5, { fontSize: 14, valign: "middle" });
  arrow(s, X0 + W / 2, 3.34, X0 + W / 2, 3.54);
  const mdl = ["SVI surface", "Book walk + OFI", "ADWIN drift", "GMM + IsoForest", "Greeks & stress"];
  mdl.forEach((m, i) => {
    const w = (W - 0.4) / 5, x = X0 + i * (w + 0.1);
    panel(s, x, 3.56, w, 0.62, { line: i === 2 || i === 3 ? VIOLET : BLUE });
    text(s, m, x + 0.05, 3.56, w - 0.1, 0.62, { fontSize: 12.5, bold: true, align: "center", valign: "middle" });
  });
  arrow(s, X0 + W / 2, 4.22, X0 + W / 2, 4.42);
  panel(s, X0, 4.44, 4.6, 0.62, { fill: GREEN, transparency: 90, line: GREEN });
  text(s, [{ text: "Policy  ", options: { bold: true, color: GREEN } }, { text: "pure function → PASS / REVIEW / BLOCK", options: {} }], X0 + 0.15, 4.44, 4.4, 0.62, { fontSize: 13.5, valign: "middle" });
  panel(s, X0 + 4.75, 4.44, W - 4.75, 0.62);
  text(s, [{ text: "Audit  ", options: { bold: true } }, { text: "SHA-256 hash chain", options: { color: MUTED } }], X0 + 4.9, 4.44, W - 5.0, 0.62, { fontSize: 13.5, valign: "middle" });
  arrow(s, X0 + W / 2, 5.1, X0 + W / 2, 5.3);
  panel(s, X0, 5.32, W, 0.5);
  text(s, [{ text: "FastAPI + WebSocket  →  React dashboard (7 screens)  ·  ", options: { bold: true } }, { text: "POST /api/preflight for bots", options: { color: BLUE } }], X0 + 0.15, 5.32, W - 0.3, 0.5, { fontSize: 13.5, valign: "middle" });
  text(s, [
    { text: "Integration path  ", options: { bold: true, color: BLUE } },
    { text: "① sidecar on public APIs (built)  →  ② read-only account positions  →  ③ Delta-side preflight before /v2/orders and an Algo Builder condition (“pause entries while LIQUIDITY_STRESS”)", options: { color: TXT } },
  ], X0, 6.0, W, 0.72, { fontSize: 12.5 });

  const RX = 8.6, RW = 4.15;
  panel(s, RX, 1.62, RW, 2.45);
  stat(s, "55", "automated tests pass (unit → API journey)", RX + 0.25, 1.62, 1.85, GREEN, 28);
  stat(s, `13${NB}ms`, "per market update, incl. 2 SVI fits", RX + 2.2, 1.62, 1.8, GREEN, 28);
  stat(s, "<1%", "of Delta's rate quota in LIVE polling", RX + 0.25, 2.82, 1.85, GREEN, 28);
  stat(s, "0", "API keys needed: public, read-only data", RX + 2.2, 2.82, 1.8, GREEN, 28);
  text(s, "Dependencies & limits", RX, 4.27, RW, 0.32, { fontSize: 15, bold: true, color: AMBER });
  text(s, [
    "No historical IV or Greeks endpoint: baselines are built forward, or from Trade Data",
    "Trade Data file schema not yet verified (download needs login)",
    "Mock portfolio until read-only account access is added",
    "Thresholds still need calibration on replayed real stress days; fees excluded",
  ].map((t, i, arr) => ({ text: t, options: { bullet: { indent: 14 }, breakLine: i < arr.length - 1 } })), RX, 4.62, RW, 2.1, { fontSize: 12.5, paraSpaceAfter: 4 });
  s.addText("Python · FastAPI · NumPy/SciPy · scikit-learn · River (BSD-3) · SQLite · React/TypeScript/Vite/Tailwind/Recharts — docs/ARCHITECTURE.md", { placeholder: "refs" });
  s.addNotes(
    "Everything here is built and running. Data comes only from Delta's documented public endpoints. REST tickers, order books, products and candles with the MARK and OI prefixes, plus the new WebSocket channels, with the 35-second heartbeat rule and backoff that honours Delta's rate-limit headers. " +
    "Every record carries a LIVE, HISTORICAL or SIMULATED label, and missing values are never imputed. " +
    "The models are an SVI surface, a book-walk with order-flow imbalance, ADWIN, a Gaussian mixture with an isolation forest, and the Greeks stress engine. They feed a pure policy function, so any decision can be recomputed exactly from the audit log. " +
    "55 automated tests pass, and a market update costs about 13 milliseconds. " +
    "The honest limits: Delta has no public historical IV endpoint, we could not inspect the Trade Data format without an account, the portfolio is a mock, and thresholds still need calibration on real replay. " +
    "Integration is staged: a sidecar today, then read-only positions, and finally a Delta-side preflight in front of order placement."
  );
}

// ================================================================== Slide 6
pres.addSection({ title: "6 · Expected impact & value" });
{
  const s = pres.addSlide({ masterName: "AEGIS_CONTENT", sectionTitle: "6 · Expected impact & value" });
  s.addText("06  ·  EXPECTED IMPACT & VALUE", { placeholder: "kicker" });
  s.addText("Same detection, far fewer false alarms, and decisions a trader can audit", { placeholder: "title" });
  const reg = V.by_background_regime;
  const keys = Object.keys(reg);
  const labels = keys.map((k) => `${(Number(k) * 100).toFixed(0)}% RV`);
  s.addChart(pres.charts.BAR, [
    { name: "Static thresholds", labels, values: keys.map((k) => +(reg[k].B_static.false_positive_rate_excl_settle * 100).toFixed(1)) },
    { name: "AEGIS adaptive", labels, values: keys.map((k) => +(reg[k].C_aegis.false_positive_rate_excl_settle * 100).toFixed(1)) },
  ], {
    x: 0.6, y: 1.6, w: 6.3, h: 3.25, barDir: "col", barGapWidthPct: 60,
    chartColors: ["E8A33C", "5EB1FF"], showLegend: true, legendPos: "t", legendFontSize: 12, legendColor: "E6EBF1", legendFontFace: "+mn-lt",
    showTitle: true, title: "False-alarm rate by background volatility regime (%)", titleColor: "E6EBF1", titleFontSize: 14, titleFontFace: "+mn-lt",
    showValue: true, dataLabelPosition: "outEnd", dataLabelColor: "E6EBF1", dataLabelFontSize: 11, dataLabelFormatCode: "0.0", dataLabelFontFace: "+mn-lt",
    catAxisLabelColor: "93A0B1", catAxisLabelFontSize: 12, catAxisLabelFontFace: "+mn-lt", valAxisLabelColor: "93A0B1", valAxisLabelFontSize: 11, valAxisLabelFontFace: "+mn-lt",
    valAxisMaxVal: 110, valAxisMinVal: 0, valAxisMajorUnit: 25, valGridLine: { color: "1F2833", size: 0.75 }, catGridLine: { style: "none" }, valAxisLineShow: false, catAxisLineColor: "2A3542",
    plotArea: { fill: { color: BG } }, objectName: "chart-false-alarm-by-regime",
  });
  const m = V.market_anomaly_scenarios;
  const stats = [
    [`${pct(m.C_aegis.event_recall)}`, "of market events detected (static thresholds: 100% too)", BLUE],
    [`${pct(m.B_static.step_precision)}→${pct(m.C_aegis.step_precision)}`, "alarm precision, static → AEGIS", GREEN],
    [`${(m.C_aegis.median_latency_steps * 5).toFixed(1)}${NB}s`, `median time to flag (static:${NB}${(m.B_static.median_latency_steps * 5).toFixed(0)}${NB}s)`, AMBER],
  ];
  stats.forEach(([big, lab, col], i) => {
    const x = 0.6 + i * 2.15;
    stat(s, big, lab, x, 4.92, 2.05, col, 22);
  });
  const t = V.trading;
  const lossCut = 1 - t.C_aegis_pass_only.stress_pnl_usd / t.A_unmonitored.stress_pnl_usd;
  const lossCutB = 1 - t.B_static.stress_pnl_usd / t.A_unmonitored.stress_pnl_usd;
  const skipRatio = t.B_static.missed_calm_trades / t.C_aegis_pass_only.missed_calm_trades;
  const ec = t.execution_cost_estimation, gl = t.greek_limit_violations;
  panel(s, 7.2, 1.6, 5.55, 3.0);
  text(s, "Tested (SIMULATED · 48 seeded runs · calibrated to real Delta data)", 7.45, 1.72, 5.1, 0.32, { fontSize: 13, bold: true, color: SIM });
  text(s, [
    { text: `${(lossCut * 100).toFixed(0)}% lower stress-window losses than trading unmonitored. Static thresholds cut ${(lossCutB * 100).toFixed(0)}%, but by skipping ${skipRatio.toFixed(1)}× more calm trades`, options: { bullet: { indent: 14 }, breakLine: true } },
    { text: `${(ec.mark_as_price_mae_volpts / ec.book_walk_mae_volpts).toFixed(1)}× more accurate execution-cost estimate than assuming mark is executable`, options: { bullet: { indent: 14 }, breakLine: true } },
    { text: `${gl.blocked_by_C}/${gl.proposed_trades_violating_limits} Greek-limit-breaching trades blocked (hard limits, shared with the static baseline); stale data always fails closed`, options: { bullet: { indent: 14 }, breakLine: true } },
    { text: "Honest limit: the worst single trade is unchanged. AEGIS warns; it does not predict.", options: { bullet: { indent: 14 }, color: MUTED } },
  ], 7.45, 2.1, 5.1, 2.4, { fontSize: 13, paraSpaceAfter: 5 });
  panel(s, 7.2, 4.78, 2.7, 1.92, { fill: BLUE, transparency: 90 });
  text(s, [{ text: "Value for Delta", options: { bold: true, color: BLUE, breakLine: true } }, { text: "Every preflight uses chain + L2 + history, deepening API and Trade Data adoption, and it makes options automation safer.", options: { fontSize: 12.5 } }], 7.38, 4.88, 2.38, 1.75, { fontSize: 14 });
  panel(s, 10.05, 4.78, 2.7, 1.92, { fill: VIOLET, transparency: 90 });
  text(s, [{ text: "Pilot targets (not yet measured)", options: { bold: true, color: VIOLET, breakLine: true } }, { text: "≥30% of API option orders preflighted · <5% false alarms on replayed real stress days · explanations rated useful by >70% of pilot traders", options: { fontSize: 12 } }], 10.23, 4.88, 2.38, 1.75, { fontSize: 14 });
  s.addText("Results: docs/VALIDATION_REPORT.md (python -m replay_engine.evaluate). False-alarm rate excludes the 60-step post-event realised-vol window. Simulated, not exchange performance.", { placeholder: "refs" });
  s.addNotes(
    "Impact, separating what we tested from what we target. All tested numbers come from 48 seeded simulation runs calibrated to real Delta data. We wrote both the scenarios and the detector, so these show relative behaviour, not live performance. " +
    "Both static thresholds and AEGIS catch every injected market event. The difference is false alarms. In a calm regime fixed thresholds are fine, but in the turbulent regime we found in real BTC history they fire on every single step. AEGIS learns what is normal per regime and stays near zero, with alarm precision rising from 52 to 83 percent. It is about two and a half seconds slower at the median, and we report that. " +
    "Gating cut stress-window losses by 88 percent versus trading unmonitored. Static thresholds cut 95 percent, but only by skipping 2.7 times more calm trades, almost all in the turbulent regime. Book-walk cost estimates are 2.5 times more accurate than trusting mark. " +
    "For Delta, every preflight consumes the chain, L2 and history, so AEGIS drives API and Trade Data adoption and makes options automation safer. Pilot targets are listed separately because we have not measured them yet."
  );
}

(async () => {
  await pres.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  console.log("wrote", OUT);
})();
