"""AEGIS engine: owns market sources (DEMO simulator or LIVE public feed), monitors,
mock portfolio, policy config, pause state and the audit log."""
from __future__ import annotations

import logging
import math
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Optional

import numpy as np

from data_connectors.schema import ChainSnapshot, Position, ProposedTrade
from quant_engine.greeks import aggregate, stress_grid
from quant_engine.liquidity import liquidity_snapshot, simulate_market_fill
from quant_engine.monitor import MarketMonitor, MonitorOutput
from quant_engine.surface import SurfaceResult, build_surface
from replay_engine.scenarios import INJECTABLE, SCENARIOS
from replay_engine.simulator import MarketSimulator
from risk_engine.config import PolicyConfig
from risk_engine.policy import MODEL_VERSION, PreflightInputs, decide
from data_connectors.delta_private import DeltaPrivateClient, PrivateConfig
from risk_engine.alternatives import find_alternatives
from risk_engine.preflight import default_mock_portfolio, exposure_dict, gather_inputs, stress_worst
from .audit import AuditLog
from .historical import regime_model
from .live import LiveFeed

log = logging.getLogger("aegis.engine")
UNDERLYINGS = ("BTC", "ETH")


@dataclass
class UState:
    underlying: str
    monitor: MarketMonitor
    sim: Optional[MarketSimulator] = None
    snapshot: Optional[ChainSnapshot] = None
    clock: Optional[datetime] = None
    connected: bool = True
    out: Optional[MonitorOutput] = None
    positions: list[Position] = field(default_factory=list)
    truth_labels: list[str] = field(default_factory=list)
    surface_cache: tuple[int, Optional[SurfaceResult]] = (0, None)


class AegisEngine:
    def __init__(self, audit_path: str = "data/aegis_audit.db"):
        self.lock = threading.RLock()
        self.audit = AuditLog(audit_path)
        self.config = PolicyConfig()
        self.mode = "DEMO"
        self.paused = False
        self.playing = False
        self.speed = 1
        self.scenario_key = "normal"
        self.seed = 7
        self.states: dict[str, UState] = {}
        self.live: Optional[LiveFeed] = None
        self.last_live_poll = 0.0
        self.version = 0  # increments on every market update (for UI cache keys)
        self.injections: list[dict] = []
        self.private = DeltaPrivateClient(PrivateConfig.from_env())
        self.portfolio_source: dict[str, str] = {}
        # session "value for Delta" ledger: what AEGIS changed about real order flow
        self.value = {"preflights": 0, "pass": 0, "review": 0, "block": 0, "alternatives_offered": 0,
                      "orders_prepared": 0, "orders_from_alternative": 0, "premium_from_alternatives_usd": 0.0,
                      "orders_sent_live": 0, "orders_dry_run": 0, "blocked_orders_refused": 0,
                      "slippage_avoided_usd": 0.0, "events": []}
        self.load_scenario("normal", 7, record=False)

    # ================================================================ scenario control
    def _new_monitor(self, u: str, warmup: int) -> MarketMonitor:
        return MarketMonitor(u, warmup=warmup, historical_model=regime_model(u))

    def load_scenario(self, key: str, seed: int = 7, record: bool = True) -> dict:
        if key not in SCENARIOS:
            raise KeyError(f"unknown scenario {key}")
        with self.lock:
            self.mode = "DEMO"
            self.scenario_key, self.seed = key, seed
            self.playing = False
            self.injections = []
            spec = SCENARIOS[key]
            self.states = {}
            for u in UNDERLYINGS:
                st = UState(u, self._new_monitor(u, spec.warmup), MarketSimulator(spec, seed=seed, underlying=u))
                self.states[u] = st
                for _ in range(spec.warmup):  # fast-forward the calm warm-up so baselines are ready
                    self._advance(st)
                st.positions = default_mock_portfolio(st.snapshot, st.clock)
            self.version += 1
        if record:
            self.audit.append("EVENT", f"scenario loaded: {key} (seed {seed})", {"event": "load_scenario", "scenario": key, "seed": seed})
        return self.status()

    def _advance(self, st: UState) -> None:
        s = st.sim.step()
        st.snapshot, st.clock, st.connected, st.truth_labels = s.snapshot, s.clock, s.connected, s.truth_labels
        st.out = st.monitor.ingest(s.snapshot, s.clock, s.connected)

    def step(self, n: int = 1) -> None:
        with self.lock:
            if self.mode != "DEMO":
                return
            for _ in range(n):
                for st in self.states.values():
                    self._advance(st)
            self.version += 1

    def tick(self) -> bool:
        """Called periodically by the server loop. Returns True if state changed."""
        if self.mode == "DEMO":
            if self.playing:
                self.step(self.speed)
                return True
            return False
        now = time.monotonic()
        if now - self.last_live_poll < (self.live.poll_seconds if self.live else 10):
            return False
        self.last_live_poll = now
        self._poll_live()
        return True

    def inject(self, kind: str, underlying: str = "BTC", event_id: Optional[str] = None) -> dict:
        if kind not in INJECTABLE:
            raise KeyError(f"unknown injectable event {kind}")
        eid = event_id or uuid.uuid4().hex
        rec, created = self.audit.append("EVENT", f"injected {kind} on {underlying}",
                                         {"event": "inject", "kind": kind, "underlying": underlying}, key=f"inject:{eid}")
        if created:  # idempotent: replaying the same event id does nothing
            with self.lock:
                if self.mode != "DEMO":
                    raise RuntimeError("injection is only available in DEMO mode")
                targets = UNDERLYINGS if underlying == "ALL" else (underlying,)
                for u in targets:
                    self.states[u].sim.inject(INJECTABLE[kind])
                self.injections.append({"kind": kind, "underlying": underlying, "step": self.states["BTC"].monitor.step,
                                        "event_id": eid})
                self.version += 1
        return {"event_id": eid, "applied": created}

    # ================================================================ live mode
    def set_mode(self, mode: str) -> dict:
        mode = mode.upper()
        if mode not in ("DEMO", "LIVE"):
            raise ValueError("mode must be DEMO or LIVE")
        if mode == "DEMO":
            self.load_scenario(self.scenario_key, self.seed)
            self.audit.append("EVENT", "mode -> DEMO", {"event": "mode", "mode": "DEMO"})
            return self.status()
        with self.lock:
            self.mode = "LIVE"
            self.playing = False
            self.live = LiveFeed(UNDERLYINGS)
            self.states = {u: UState(u, self._new_monitor(u, warmup=30)) for u in UNDERLYINGS}
        self._poll_live()  # the WebSocket side-feed is started by the API layer on the event loop
        self.audit.append("EVENT", "mode -> LIVE (read-only public data)", {"event": "mode", "mode": "LIVE"})
        return self.status()

    def _poll_live(self) -> None:
        assert self.live is not None
        for u in UNDERLYINGS:
            snap = self.live.poll_once(u)
            with self.lock:
                st = self.states[u]
                now = datetime.now(timezone.utc)
                if snap is not None:
                    st.snapshot, st.connected = snap, True
                else:
                    st.connected = False
                if st.snapshot is None:
                    continue
                st.clock = now
                st.out = st.monitor.ingest(st.snapshot, now, st.connected)
                if not st.positions:
                    st.positions = default_mock_portfolio(st.snapshot, now)
        self.version += 1

    # ================================================================ queries
    def _st(self, u: str) -> UState:
        u = u.upper()
        if u not in self.states:
            raise KeyError(f"unknown underlying {u}")
        st = self.states[u]
        if st.snapshot is None or st.out is None:
            raise RuntimeError(f"no market data yet for {u}")
        return st

    def data_label(self) -> str:
        return "SIMULATED" if self.mode == "DEMO" else "LIVE"

    def status(self) -> dict:
        with self.lock:
            unds = {}
            for u, st in self.states.items():
                if st.out is None:
                    unds[u] = {"ready": False}
                    continue
                o = st.out
                n_liq = 0
                for q in st.snapshot.quotes:
                    sz, dz = st.monitor.contract_z(q)
                    if (sz is not None and sz > 3) or (dz is not None and dz < -3):
                        n_liq += 1
                n_anom = sum(1 for v in o.z.values() if v is not None and abs(v) >= 3)
                n_disl = 0
                if o.surface:
                    n_disl = len(o.surface.dislocations)
                # market-level risk indicator (0-100): strongest robust-z signal, fail-closed on stale data
                sig = {"volatility": max(o.z.get("rv") or 0, o.z.get("atm_iv") or 0, o.z.get("d_atm_iv") or 0),
                       "liquidity": max(o.z.get("spread") or 0, -(o.z.get("depth") or 0)),
                       "surface": max(o.z.get("surface_resid") or 0, abs(o.z.get("d_rr25") or 0), abs(o.z.get("rr25") or 0))}
                stale = o.state.state.value == "UNKNOWN_OR_STALE_DATA"
                mri = 100.0 if stale else float(min(100.0, max(0.0, max(sig.values())) / 6 * 100))
                unds[u] = {
                    "ready": True, "spot": o.spot, "state": o.state.to_dict(), "data_age_s": o.data_age_s,
                    "connected": o.connected, "source": o.source, "step": o.step, "clock": o.clock.isoformat(),
                    "anomalies": n_anom + n_disl + len(o.new_drifts), "feature_anomalies": n_anom,
                    "surface_dislocations": n_disl, "contracts_liquidity_stress": n_liq,
                    "contracts": len(st.snapshot.quotes), "model_confidence": o.model_confidence,
                    "atm_iv": o.features.get("atm_iv"), "rv": o.features.get("rv"),
                    "recent_drifts": len(o.recent_drifts), "truth_labels": st.truth_labels if self.mode == "DEMO" else None,
                    "baseline_ready": st.monitor.baselines["atm_iv"].ready,
                    "market_risk_indicator": mri,
                    "market_risk_drivers": {k: round(v, 2) for k, v in sig.items()} | {"stale": stale},
                    "features": o.features, "z": o.z,
                }
            return {
                "mode": self.mode, "data_label": self.data_label(), "paused": self.paused, "playing": self.playing,
                "speed": self.speed, "scenario": SCENARIOS[self.scenario_key].to_dict() if self.mode == "DEMO" else None,
                "seed": self.seed, "version": self.version, "model_version": MODEL_VERSION,
                "policy_version": self.config.version_hash(), "underlyings": unds, "injections": self.injections,
                "live": ({**self.live.status.__dict__, "ws": self.live.ws_health()} if self.live and self.mode == "LIVE" else None),
                "server_time": datetime.now(timezone.utc).isoformat(),
            }

    def chain(self, u: str) -> dict:
        with self.lock:
            st = self._st(u)
            now = st.clock
            rows = []
            for q in st.snapshot.quotes:
                d = q.to_dict()
                d["tte_days"] = q.tte_years(now) * 365
                rows.append(d)
            exps = [e.isoformat() for e in st.snapshot.expiries()]
            return {"underlying": u, "spot": st.snapshot.spot, "source": st.snapshot.source.value,
                    "as_of": st.snapshot.as_of.isoformat(), "expiries": exps, "quotes": rows, "note": st.snapshot.note}

    def surface(self, u: str) -> dict:
        with self.lock:
            st = self._st(u)
            ts = st.snapshot.timestamp_us
            if st.surface_cache[0] != ts or st.surface_cache[1] is None:
                st.surface_cache = (ts, build_surface(st.snapshot, st.clock, st.monitor.prev_params))
            s = st.surface_cache[1]
            return s.to_dict()

    def liquidity(self, u: str, symbol: Optional[str] = None, sizes: Optional[list[float]] = None) -> dict:
        with self.lock:
            st = self._st(u)
            snap = st.snapshot
            if symbol is None:  # default: ~2d ATM call
                exps = [e for e in snap.expiries() if (e - st.clock).total_seconds() / 86400 >= 0.75]
                near = min(exps, key=lambda e: abs((e - st.clock).total_seconds() / 86400 - 2))
                symbol = min((q for q in snap.quotes if q.expiry == near and q.option_type.value == "call"),
                             key=lambda q: abs(q.strike - snap.spot)).symbol
            q = next((x for x in snap.quotes if x.symbol == symbol), None)
            if q is None:
                raise KeyError(f"unknown symbol {symbol}")
            book = snap.books.get(symbol)
            if book is None and self.mode == "LIVE" and self.live:
                book = self.live.book(symbol)
            sizes = sizes or [100, 500, 1500, 5000, 20000]
            fills = []
            if book:
                for side in ("buy", "sell"):
                    for s in sizes:
                        fills.append(simulate_market_fill(book, side, s, q.contract_value, q.mark_price,
                                                          price_band=(q.price_band_lower, q.price_band_upper), vega=q.vega).to_dict())
            sz, dz = st.monitor.contract_z(q)
            sb = st.monitor.contract_spread.get(symbol)
            hist = list(sb.values) if sb else []
            timeline = [{"step": h["step"], "clock": h["clock"], "spread": h["features"].get("spread"),
                         "depth": h["features"].get("depth"), "ofi": h["features"].get("ofi"),
                         "spread_z": h["z"].get("spread"), "depth_z": h["z"].get("depth"), "state": h["state"]}
                        for h in list(st.monitor.history)[-360:]]
            return {
                "underlying": u, "symbol": symbol, "source": snap.source.value, "as_of": snap.as_of.isoformat(),
                "quote": q.to_dict(), "book": book.to_dict() if book else None,
                "metrics": liquidity_snapshot(book, q.iv_spread_pts).to_dict() if book else None,
                "spread_z": sz, "depth_z": dz, "fills": fills,
                "spread_history_volpts": hist[-600:], "spread_baseline": sb.to_dict() if sb else None,
                "timeline": timeline,
                "symbols": [x.symbol for x in snap.quotes],
                "note": "Fill simulation walks the visible book only; remaining size beyond visible depth is not priced.",
            }

    def regime(self, u: str) -> dict:
        with self.lock:
            st = self._st(u)
            o = st.out
            return {
                "underlying": u, "current": o.summary(),
                "history": list(st.monitor.history)[-360:],
                "drift_events": [d.to_dict() for d in st.monitor.adwin.events[-50:]],
                "baselines": {f: b.to_dict() for f, b in st.monitor.baselines.items()},
                "adwin_params": st.monitor.adwin.params,
            }

    def portfolio(self, u: str) -> dict:
        with self.lock:
            st = self._st(u)
            e = aggregate(st.positions, st.snapshot)
            cfg = self.config
            worst = stress_worst(e, cfg)
            return {
                "underlying": u, "label": ("REAL positions from your Delta account (read via API key)" if self.portfolio_source.get(u) == "account"
                          else "SIMULATED mock portfolio (no private account access)"),
                "source": self.portfolio_source.get(u, "mock"),
                "positions": [{"symbol": p.symbol, "quantity": p.quantity} for p in st.positions],
                "exposure": e.to_dict(), "stress_worst_usd": worst,
                "limits": {
                    "delta_usd": {"value": e.delta_usd, "limit": cfg.max_abs_delta_usd},
                    "vega": {"value": e.vega, "limit": cfg.max_abs_vega},
                    "gamma_usd_1pct": {"value": e.gamma_usd_1pct, "limit": cfg.max_abs_gamma_usd_1pct},
                    "stress_loss_usd": {"value": worst, "limit": -cfg.max_stress_loss_usd},
                },
            }

    def stress(self, u: str, trade: Optional[ProposedTrade], spot_pct: list[float], iv_pts: list[float], dt_days: float) -> dict:
        with self.lock:
            st = self._st(u)
            sp = [x / 100 for x in spot_pct]
            pre = stress_grid(st.positions, st.snapshot, st.clock, sp, iv_pts, dt_days)
            post = None
            if trade:
                post = stress_grid(st.positions + [Position(trade.symbol, trade.signed_qty)], st.snapshot, st.clock, sp, iv_pts, dt_days)
            return {"underlying": u, "source": st.snapshot.source.value, "pre": pre, "post": post,
                    "trade": trade.__dict__ if trade else None}

    def apply_paper_fill(self, u: str, symbol: str, qty: float) -> dict:
        """Record a SIMULATED paper position change in the mock portfolio (no order is sent anywhere)."""
        with self.lock:
            st = self._st(u)
            for p in st.positions:
                if p.symbol == symbol:
                    p.quantity += qty
                    break
            else:
                st.positions.append(Position(symbol, qty))
            st.positions = [p for p in st.positions if abs(p.quantity) > 1e-9]
        self.audit.append("EVENT", f"paper fill {qty:+g} {symbol} (mock portfolio)", {"event": "paper_fill", "symbol": symbol, "qty": qty})
        return self.portfolio(u)

    def reset_portfolio(self, u: str) -> dict:
        with self.lock:
            st = self._st(u)
            st.positions = default_mock_portfolio(st.snapshot, st.clock)
            self.portfolio_source[u] = "mock"
        return self.portfolio(u)

    # ================================================================ preflight + audit
    # ================================================================ alternatives, account, orders
    def alternatives(self, u: str, trade: ProposedTrade, request_id: Optional[str] = None) -> dict:
        rid = request_id or uuid.uuid4().hex
        with self.lock:
            st = self._st(u)
            r = find_alternatives(rid, trade, st.snapshot, st.monitor, st.out, list(st.positions), self.config, st.clock,
                                  paused=self.paused)
        if r["alternatives"]:
            self.value["alternatives_offered"] += 1
        r["source"] = st.snapshot.source.value
        return r

    def account_status(self) -> dict:
        return {**self.private.cfg.public(), "portfolio_source": self.portfolio_source}

    def load_account_positions(self, u: str) -> dict:
        """Replace the mock book for underlying u with the account's real option positions (read-only)."""
        raw = self.private.positions()
        with self.lock:
            st = self._st(u)
            listed = {q.symbol for q in st.snapshot.quotes}
            pos = [Position(p["product_symbol"], float(p.get("size") or 0)) for p in raw
                   if p.get("product_symbol") in listed and float(p.get("size") or 0) != 0]
            st.positions = pos
            self.portfolio_source[u] = "account"
        self.audit.append("EVENT", f"loaded {len(pos)} real {u} option positions from Delta account",
                          {"event": "account_positions", "underlying": u, "count": len(pos)})
        return self.portfolio(u)

    def submit_order(self, u: str, order: dict, request_id: str, acknowledge_review: bool,
                     from_alternative: bool = False, original_symbol: Optional[str] = None) -> dict:
        """Re-run the preflight on exactly this order, then refuse BLOCK, require acknowledgement for REVIEW,
        and only then send (live) or rehearse (dry_run) it through the signed Delta client."""
        trade = ProposedTrade(order["product_symbol"], order["side"], float(order["size"]))
        a = self.preflight(u, trade, f"order-{request_id}")
        decision = a["decision"]
        if decision == "BLOCK":
            self.value["blocked_orders_refused"] += 1
            self.audit.append("EVENT", f"order refused: BLOCK {trade.side} {trade.quantity:g} {trade.symbol}",
                              {"event": "order_refused", "order": order, "decision_audit_id": a["audit_id"]})
            raise PermissionError(f"AEGIS refuses to send this order: BLOCK ({a['headline']})")
        if decision == "REVIEW" and not acknowledge_review:
            raise PermissionError("Decision is REVIEW: the trader must acknowledge the review before sending")
        result = self.private.place_order(order)
        fill = a["inputs"]["liquidity"]["fill"]
        premium = (fill.get("vwap") or 0.0) * trade.quantity * 0.001
        self.value["orders_prepared"] += 1
        self.value["orders_sent_live" if result["sent"] else "orders_dry_run"] += 1
        if from_alternative:
            self.value["orders_from_alternative"] += 1
            self.value["premium_from_alternatives_usd"] += premium
        self.value["events"] = (self.value["events"] + [{
            "time": datetime.now(timezone.utc).isoformat(), "symbol": trade.symbol, "side": trade.side, "size": trade.quantity,
            "decision": decision, "mode": result["mode"], "from_alternative": from_alternative,
            "original_symbol": original_symbol, "premium_usd": premium}])[-50:]
        rec, _ = self.audit.append("EVENT", f"order {result['mode']}: {trade.side} {trade.quantity:g} {trade.symbol} ({decision})",
                                   {"event": "order", "order": order, "decision": decision, "decision_audit_id": a["audit_id"],
                                    "result": result, "from_alternative": from_alternative})
        return {"decision": decision, "decision_audit_id": a["audit_id"], "order_audit_id": rec["id"], **result}

    def value_report(self) -> dict:
        v = dict(self.value)
        n = max(v["preflights"], 1)
        v["share_blocked_or_review_pct"] = (v["review"] + v["block"]) / n * 100
        return v

    def preflight(self, u: str, trade: ProposedTrade, request_id: Optional[str] = None) -> dict:
        rid = request_id or uuid.uuid4().hex
        existing = self.audit.get_by_key(f"preflight:{rid}")
        if existing:  # idempotent replay of the same request
            return {"audit_id": existing["id"], "idempotent_replay": True, **existing["payload"]["assessment"]}
        with self.lock:
            st = self._st(u)
            book = st.snapshot.books.get(trade.symbol)
            if book is None and self.mode == "LIVE" and self.live:
                book = self.live.book(trade.symbol)
            inputs = gather_inputs(rid, trade, st.snapshot, st.monitor, st.out, list(st.positions), self.config,
                                   st.clock, book=book, paused=self.paused)
            a = decide(inputs, self.config)
            payload = {"inputs": inputs.model_dump(), "config": self.config.model_dump(),
                       "assessment": a.model_dump(), "mode": self.mode, "data_label": self.data_label(),
                       "scenario": self.scenario_key if self.mode == "DEMO" else None, "step": st.out.step,
                       "market_clock": st.clock.isoformat()}
        self.value["preflights"] += 1
        self.value[a.decision.lower()] += 1
        rec, _ = self.audit.append("DECISION", f"{a.decision} {trade.side} {trade.quantity:g} {trade.symbol} (score {a.risk_score:.0f})",
                                   payload, key=f"preflight:{rid}")
        return {"audit_id": rec["id"], "idempotent_replay": False, "inputs": inputs.model_dump(), **a.model_dump()}

    def verify_decision(self, audit_id: int) -> dict:
        rec = self.audit.get(audit_id)
        if not rec or rec["kind"] != "DECISION":
            raise KeyError("decision not found")
        p = rec["payload"]
        cfg = PolicyConfig(**p["config"])
        again = decide(PreflightInputs(**p["inputs"]), cfg).model_dump()
        stored = p["assessment"]
        same = again == stored
        diffs = [k for k in stored if stored.get(k) != again.get(k)]
        return {"audit_id": audit_id, "reproduced": same, "differences": diffs,
                "decision_stored": stored["decision"], "decision_recomputed": again["decision"],
                "chain": self.audit.verify_chain()}

    def approve(self, audit_id: int, operator: str, action: str, note: str) -> dict:
        rec = self.audit.get(audit_id)
        if not rec or rec["kind"] != "DECISION":
            raise KeyError("decision not found")
        decision = rec["payload"]["assessment"]["decision"]
        action = action.upper()
        if action not in ("APPROVE", "REJECT", "ACKNOWLEDGE"):
            raise ValueError("action must be APPROVE, REJECT or ACKNOWLEDGE")
        if decision == "BLOCK" and action == "APPROVE":
            raise PermissionError("BLOCK decisions cannot be approved in AEGIS; change the audited policy instead")
        r, _ = self.audit.append("APPROVAL", f"{action} by {operator} on decision #{audit_id} ({decision})",
                                 {"decision_id": audit_id, "decision": decision, "operator": operator, "action": action, "note": note},
                                 ref_id=audit_id)
        return r

    def update_policy(self, new: PolicyConfig, operator: str) -> dict:
        old = self.config
        with self.lock:
            self.config = new
            self.version += 1
        changes = {k: {"from": v, "to": new.model_dump()[k]} for k, v in old.model_dump().items() if new.model_dump()[k] != v}
        self.audit.append("EVENT", f"policy updated by {operator} -> {new.version_hash()}",
                          {"event": "policy_update", "operator": operator, "changes": changes,
                           "old_version": old.version_hash(), "new_version": new.version_hash()})
        return {"policy": new.model_dump(), "version": new.version_hash(), "changes": changes}

    def set_paused(self, paused: bool, operator: str, reason: str = "") -> dict:
        with self.lock:
            self.paused = paused
            self.version += 1
        self.audit.append("EVENT", f"gating {'PAUSED' if paused else 'RESUMED'} by {operator}",
                          {"event": "pause" if paused else "resume", "operator": operator, "reason": reason})
        return {"paused": paused}
