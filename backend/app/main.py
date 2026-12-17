"""Delta AEGIS - FastAPI backend.

Run:  python -m uvicorn backend.app.main:app --port 8000
DEMO mode (seeded simulator, labelled SIMULATED) is the default; LIVE mode
uses only read-only public Delta Exchange India market data. No API keys are
needed and no orders are ever placed.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from data_connectors.schema import ProposedTrade
from replay_engine.scenarios import INJECTABLE, SCENARIOS
from risk_engine.config import PolicyConfig
from .engine import AegisEngine
from .historical import public_context

def _load_dotenv(path: Path) -> None:
    """Minimal .env loader (KEY=VALUE lines); real environment variables take precedence."""
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_dotenv(Path(__file__).resolve().parents[2] / ".env")

logging.basicConfig(level=os.environ.get("AEGIS_LOG_LEVEL", "INFO"),
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("aegis.api")
ROOT = Path(__file__).resolve().parents[2]
TICK_SECONDS = float(os.environ.get("AEGIS_TICK_SECONDS", "1.0"))


class Hub:
    def __init__(self):
        self.clients: set[WebSocket] = set()

    async def broadcast(self, msg: dict):
        dead = []
        data = json.dumps(msg, default=str)
        for ws in list(self.clients):
            try:
                await ws.send_text(data)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)


engine: AegisEngine
hub = Hub()


async def ticker_loop():
    """Advance replay/poll live data, and push status to every dashboard whenever the engine
    state version changes (including changes made through REST by any client)."""
    last_version = -1
    while True:
        await asyncio.sleep(TICK_SECONDS)
        try:
            await asyncio.to_thread(engine.tick)
            if hub.clients and engine.version != last_version:
                last_version = engine.version
                await hub.broadcast({"type": "status", "data": await asyncio.to_thread(engine.status)})
        except Exception as e:  # keep the loop alive; surface the error in logs
            log.exception("tick failed: %s", e)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global engine
    engine = AegisEngine(os.environ.get("AEGIS_AUDIT_DB", str(ROOT / "data" / "aegis_audit.db")))
    task = asyncio.create_task(ticker_loop())
    from backend.app.briefing import warm_up

    warm_up()
    yield
    task.cancel()
    if engine.live:
        await engine.live.stop()


app = FastAPI(title="Delta AEGIS", version="0.3.0", lifespan=lifespan,
              description="Adaptive Exposure & Greeks Intelligence System - options-market risk intelligence prototype")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
                   allow_methods=["*"], allow_headers=["*"])


def _err(e: Exception):
    if isinstance(e, KeyError):
        raise HTTPException(404, str(e).strip("'"))
    if isinstance(e, PermissionError):
        raise HTTPException(403, str(e))
    if isinstance(e, (ValueError, RuntimeError)):
        raise HTTPException(400, str(e))
    raise e


# ---------------------------------------------------------------- models
class ScenarioReq(BaseModel):
    scenario: str
    seed: int = Field(7, ge=0, le=10_000)


class StepReq(BaseModel):
    n: int = Field(1, ge=1, le=500)


class PlayReq(BaseModel):
    playing: bool
    speed: int = Field(1, ge=1, le=20)


class InjectReq(BaseModel):
    kind: Literal["vol_shock", "liquidity_vacuum", "skew_dislocation", "stale_feed"]
    underlying: Literal["BTC", "ETH", "ALL"] = "BTC"
    event_id: Optional[str] = Field(None, max_length=64)


class ModeReq(BaseModel):
    mode: Literal["DEMO", "LIVE"]


class TradeReq(BaseModel):
    underlying: Literal["BTC", "ETH"] = "BTC"
    symbol: str = Field(..., pattern=r"^[CP]-[A-Z]+-[0-9.]+-\d{6}$")
    side: Literal["buy", "sell"]
    quantity: float = Field(..., gt=0, le=1_000_000)
    client_request_id: Optional[str] = Field(None, max_length=64)

    def trade(self) -> ProposedTrade:
        return ProposedTrade(self.symbol, self.side, self.quantity)


class StressReq(BaseModel):
    underlying: Literal["BTC", "ETH"] = "BTC"
    symbol: Optional[str] = None
    side: Optional[Literal["buy", "sell"]] = None
    quantity: Optional[float] = Field(None, gt=0)
    spot_pct: list[float] = Field(default_factory=lambda: [-2, -1, 0, 1, 2])
    iv_pts: list[float] = Field(default_factory=lambda: [-10, -5, 0, 5, 10])
    dt_days: float = Field(0.0, ge=0, le=30)


class ApprovalReq(BaseModel):
    operator: str = Field(..., min_length=1, max_length=64)
    action: Literal["APPROVE", "REJECT", "ACKNOWLEDGE"]
    note: str = Field("", max_length=500)


class PolicyReq(BaseModel):
    operator: str = Field(..., min_length=1, max_length=64)
    policy: PolicyConfig


class PauseReq(BaseModel):
    operator: str = Field("operator", max_length=64)
    reason: str = Field("", max_length=300)


class PaperFillReq(BaseModel):
    underlying: Literal["BTC", "ETH"] = "BTC"
    symbol: str
    quantity: float


# ---------------------------------------------------------------- routes
@app.get("/api/health")
def health():
    return {"ok": True, "mode": engine.mode, "audit_chain": engine.audit.verify_chain()}


@app.get("/api/status")
def status():
    return engine.status()


@app.get("/api/scenarios")
def scenarios():
    return {"scenarios": [s.to_dict() for s in SCENARIOS.values()], "injectable": list(INJECTABLE)}


@app.post("/api/scenario/load")
def load(req: ScenarioReq):
    try:
        return engine.load_scenario(req.scenario, req.seed)
    except Exception as e:
        _err(e)


@app.post("/api/scenario/step")
def step(req: StepReq):
    engine.step(req.n)
    return engine.status()


@app.post("/api/scenario/play")
def play(req: PlayReq):
    engine.playing, engine.speed = req.playing, req.speed
    return engine.status()


@app.post("/api/scenario/inject")
def inject(req: InjectReq):
    try:
        return engine.inject(req.kind, req.underlying, req.event_id)
    except Exception as e:
        _err(e)


@app.post("/api/mode")
async def mode(req: ModeReq):
    try:
        if req.mode == "LIVE":
            await asyncio.to_thread(engine.set_mode, "LIVE")
            if engine.live and engine.live.ws is None:
                engine.live.start_ws()
            return engine.status()
        if engine.live:  # stop the read-only live feed before returning to the simulator
            await engine.live.stop()
            engine.live = None
        return await asyncio.to_thread(engine.set_mode, "DEMO")
    except Exception as e:
        _err(e)


@app.get("/api/market/{underlying}/chain")
def chain(underlying: str):
    try:
        return engine.chain(underlying)
    except Exception as e:
        _err(e)


@app.get("/api/market/{underlying}/surface")
def surface(underlying: str):
    try:
        return engine.surface(underlying)
    except Exception as e:
        _err(e)


@app.get("/api/market/{underlying}/liquidity")
def liquidity(underlying: str, symbol: Optional[str] = None):
    try:
        return engine.liquidity(underlying, symbol)
    except Exception as e:
        _err(e)


@app.get("/api/market/{underlying}/regime")
def regime(underlying: str):
    try:
        return engine.regime(underlying)
    except Exception as e:
        _err(e)


@app.get("/api/historical/{underlying}")
def historical(underlying: str):
    return public_context(underlying.upper())


@app.get("/api/portfolio/{underlying}")
def portfolio(underlying: str):
    try:
        return engine.portfolio(underlying)
    except Exception as e:
        _err(e)


@app.post("/api/portfolio/paper-fill")
def paper_fill(req: PaperFillReq):
    try:
        return engine.apply_paper_fill(req.underlying, req.symbol, req.quantity)
    except Exception as e:
        _err(e)


@app.post("/api/portfolio/{underlying}/reset")
def reset_portfolio(underlying: str):
    try:
        return engine.reset_portfolio(underlying)
    except Exception as e:
        _err(e)


@app.post("/api/stress")
def stress(req: StressReq):
    trade = ProposedTrade(req.symbol, req.side, req.quantity) if (req.symbol and req.side and req.quantity) else None
    try:
        return engine.stress(req.underlying, trade, req.spot_pct, req.iv_pts, req.dt_days)
    except Exception as e:
        _err(e)


@app.post("/api/preflight")
def preflight(req: TradeReq):
    try:
        return engine.preflight(req.underlying, req.trade(), req.client_request_id)
    except Exception as e:
        _err(e)


class AltReq(TradeReq):
    pass


class OrderReq(BaseModel):
    underlying: Literal["BTC", "ETH"] = "BTC"
    order: dict
    client_request_id: str = Field(..., min_length=4, max_length=64)
    acknowledge_review: bool = False
    from_alternative: bool = False
    original_symbol: Optional[str] = None


@app.post("/api/preflight/alternatives")
def alternatives(req: AltReq):
    try:
        return engine.alternatives(req.underlying, req.trade(), req.client_request_id)
    except Exception as e:
        _err(e)


@app.get("/api/account/status")
def account_status():
    return engine.account_status()


@app.post("/api/account/{underlying}/load-positions")
def load_positions(underlying: str):
    try:
        return engine.load_account_positions(underlying.upper())
    except Exception as e:
        if e.__class__.__name__ == "DeltaAPIError":
            raise HTTPException(502, str(e))
        _err(e)


@app.post("/api/orders/submit")
def submit_order(req: OrderReq, request: Request):
    o = req.order
    # Public-link safety: a request that arrived through a tunnel/proxy (it carries forwarding headers) may never
    # send a LIVE order on the owner's account. It still gets the full ticket and dry run.
    via_proxy = any(h in request.headers for h in ("cf-connecting-ip", "x-forwarded-for", "x-real-ip"))
    remote_live_ok = os.environ.get("AEGIS_ALLOW_REMOTE_LIVE_ORDERS", "0") == "1"
    if engine.private.cfg.order_mode == "live" and via_proxy and not remote_live_ok:
        raise HTTPException(403, "Live orders can only be sent from the owner's machine (localhost), not via the public link")
    required = {"product_symbol", "size", "side", "order_type"}
    if not required.issubset(o) or o["side"] not in ("buy", "sell") or not isinstance(o["size"], int) or o["size"] < 1:
        raise HTTPException(422, f"order must contain {sorted(required)} with integer size >= 1")
    try:
        return engine.submit_order(req.underlying, o, req.client_request_id, req.acknowledge_review,
                                   req.from_alternative, req.original_symbol)
    except Exception as e:
        if e.__class__.__name__ == "DeltaAPIError":
            raise HTTPException(502, str(e))
        _err(e)


@app.get("/api/value")
def value():
    return engine.value_report()


@app.get("/api/audit")
def audit_list(kind: Optional[str] = None, limit: int = 100):
    return {"records": engine.audit.list(kind, min(limit, 500)), "chain": engine.audit.verify_chain()}


@app.get("/api/audit/{rid}")
def audit_get(rid: int):
    r = engine.audit.get(rid)
    if not r:
        raise HTTPException(404, "not found")
    r["approvals"] = engine.audit.list("APPROVAL", 50, ref_id=rid)
    return r


@app.post("/api/audit/{rid}/verify")
def audit_verify(rid: int):
    try:
        return engine.verify_decision(rid)
    except Exception as e:
        _err(e)


class BriefingReq(BaseModel):
    language: Literal["en", "hinglish"] = "en"


@app.post("/api/audit/{rid}/briefing")
def audit_briefing(rid: int, req: BriefingReq):
    """Plain-language AI briefing of a stored decision (explains it; never changes it)."""
    from backend.app.briefing import briefing

    rec = engine.audit.get(rid)
    if not rec or rec["kind"] != "DECISION":
        raise HTTPException(404, "decision not found")
    b = briefing(rid, rec["payload"], req.language)
    engine.audit.append("EVENT", f"briefing for decision #{rid} ({b['source']})",
                        {"event": "briefing", "decision_audit_id": rid, "source": b["source"],
                         "model": b.get("model"), "facts_sha256": b["facts_sha256"], "note": b.get("note")})
    return b


@app.post("/api/audit/{rid}/approval")
def audit_approve(rid: int, req: ApprovalReq):
    try:
        return engine.approve(rid, req.operator, req.action, req.note)
    except Exception as e:
        _err(e)


@app.get("/api/policy")
def policy_get():
    return {"policy": engine.config.model_dump(), "version": engine.config.version_hash(),
            "schema": PolicyConfig.model_json_schema()}


@app.put("/api/policy")
def policy_put(req: PolicyReq):
    return engine.update_policy(req.policy, req.operator)


@app.post("/api/control/pause")
def pause(req: PauseReq):
    return engine.set_paused(True, req.operator, req.reason)


@app.post("/api/control/resume")
def resume(req: PauseReq):
    return engine.set_paused(False, req.operator, req.reason)


@app.get("/api/validation")
def validation():
    p = ROOT / "docs" / "validation_results.json"
    if not p.exists():
        return JSONResponse({"available": False, "hint": "run: python -m replay_engine.evaluate"})
    return json.loads(p.read_text())


@app.websocket("/ws/stream")
async def stream(ws: WebSocket):
    await ws.accept()
    hub.clients.add(ws)
    try:
        await ws.send_text(json.dumps({"type": "status", "data": await asyncio.to_thread(engine.status)}, default=str))
        while True:
            msg = await ws.receive_text()
            if msg == "ping":
                await ws.send_text(json.dumps({"type": "pong"}))
    except WebSocketDisconnect:
        pass
    finally:
        hub.clients.discard(ws)


# serve the built dashboard if present (one-command demo)
DIST = ROOT / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        f = DIST / path
        if path and f.is_file():
            return FileResponse(f)
        return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-cache"})  # always load the newest build
