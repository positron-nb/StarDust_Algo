"""AI trader briefing: Claude explains an AEGIS decision in plain language.

The LLM never decides anything. The PASS/REVIEW/BLOCK decision comes from the deterministic policy and is
stored in the audit log; this module only turns that stored decision into words a trader can act on.

Guard rails
  * The model sees only a compact FACTS object built from the stored decision (no free text from users).
  * Every number in the model's answer must match a number in FACTS (grounding check). If one does not,
    or the answer contradicts the decision, the briefing is discarded and a rule-based template is shown.
  * No Anthropic credentials, network error or refusal -> the same rule-based template. The app never
    depends on the LLM to work.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from typing import Any, Optional

log = logging.getLogger("aegis.briefing")

MODEL = os.environ.get("AEGIS_BRIEFING_MODEL", "claude-opus-5-5")

SYSTEM = """You explain decisions made by AEGIS, a pre-trade risk check for crypto options on Delta Exchange.
A deterministic policy has already decided PASS, REVIEW or BLOCK. That decision is final: never change,
soften, question or contradict it, and never suggest bypassing it.

Write for a busy options trader, in plain words, using only the FACTS you are given:
- Every number you write must be copied from FACTS (you may round it, add % or $). Do not compute new numbers,
  probabilities, prices or P&L, and do not invent market facts.
- "summary": one or two sentences: what AEGIS decided for this trade and the main reason.
- "reasons": two to four short bullet sentences, most important first, each tied to a fact.
- "next_step": one sentence on what the trader can do now, based only on the decision and the rule messages
  (for BLOCK: reduce size, choose a safer alternative shown on screen, hedge, or wait; for REVIEW: check the
  flagged items before sending; for PASS: proceed and keep watching the flagged features if any).
- This is decision support, not investment advice; do not recommend buying or selling anything new.
Language: {language}."""

SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string"},
        "reasons": {"type": "array", "items": {"type": "string"}},
        "next_step": {"type": "string"},
    },
    "required": ["summary", "reasons", "next_step"],
    "additionalProperties": False,
}

LANGUAGES = {"en": "clear, simple English", "hinglish": "Hinglish (Hindi in Latin script mixed with English trading terms)"}


def _r(x: Any, nd: int = 2) -> Any:
    if isinstance(x, float):
        return round(x, nd)
    return x


def build_facts(stored: dict) -> dict:
    """Compact, number-rounded view of one stored DECISION record (payload with inputs + assessment)."""
    a = stored["assessment"]
    inp = stored.get("inputs", {})
    trade = {k: inp.get(k) for k in ("symbol", "side", "quantity")}
    ex = a.get("explanation", {})
    liq = (inp.get("liquidity") or {}).get("fill") or {}
    gi = ex.get("greeks_impact") or {}
    inc = gi.get("incremental") or {}
    post = gi.get("post") or {}
    facts = {
        "trade": {"symbol": trade.get("symbol"), "side": trade.get("side"), "quantity": _r(trade.get("quantity"))},
        "contract": {k: _r((inp.get("contract") or {}).get(k)) for k in ("option_type", "strike", "expiry", "tte_days", "mark_iv")},
        "decision": a["decision"],
        "risk_indicator_0_100": _r(a["risk_score"], 0),
        "model_recommendation": a["model_recommendation"],
        "policy_raised_decision": a["policy_override"],
        "trade_increases_risk": a["risk_increasing"],
        "market_state": a["volatility_state"],
        "liquidity_risk_0_100": _r(a["liquidity_score"], 0),
        "rules_triggered": [
            {k: r.get(k) for k in ("name", "floor", "observed", "threshold", "message")}
            for r in a.get("rules", []) if r.get("triggered")
        ],
        "top_risk_drivers": [
            {"component": c["component"], "contribution": _r(c["contribution"], 1), "drivers": c["drivers"][:2]}
            for c in (ex.get("top_score_drivers") or [])
        ],
        "unusual_market_features": [
            {"feature": w["feature"], "value": _r(w.get("value")), "baseline": _r(w.get("baseline_median")),
             "robust_z": _r(w.get("robust_z"), 1)}
            for w in (ex.get("what_changed") or [])[:4]
        ],
        "execution": {k: _r(liq.get(k)) for k in ("vwap", "worst_price", "slippage_volpts", "filled_qty")
                      if liq.get(k) is not None},
        "greeks_after_trade": {k: _r(post.get(k)) for k in ("delta_usd", "gamma_usd_1pct", "vega", "theta")
                               if post.get(k) is not None},
        "greeks_added_by_trade": {k: _r(inc.get(k)) for k in ("delta_usd", "gamma_usd_1pct", "vega", "theta")
                                  if inc.get(k) is not None},
        "stress_worst_loss_usd": {"before": _r(gi.get("stress_worst_pre_usd"), 0),
                                  "after": _r(gi.get("stress_worst_post_usd"), 0)},
    }
    return facts


# ------------------------------------------------------------------ grounding check
_NUM = re.compile(r"(?<![A-Za-z])-?\d[\d,]*(?:\.\d+)?")


def _numbers(text: str) -> list[float]:
    out = []
    for m in _NUM.findall(text):
        try:
            out.append(float(m.replace(",", "")))
        except ValueError:
            pass
    return out


def _fact_numbers(facts: Any) -> list[float]:
    vals: list[float] = []

    def walk(x: Any) -> None:
        if isinstance(x, bool) or x is None:
            return
        if isinstance(x, (int, float)):
            vals.append(float(x))
        elif isinstance(x, str):
            vals.extend(_numbers(x))
        elif isinstance(x, dict):
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)

    walk(facts)
    return vals


def _matches(x: float, f: float) -> bool:
    for cand in (f, f * 100, f / 1000):  # allow fraction->%, and $ -> $k
        if abs(cand) < 1e-12:
            if abs(x) < 1e-9:
                return True
            continue
        if abs(x - cand) <= max(0.051, abs(cand) * 0.02, 0.51 if abs(cand) >= 10 else 0):
            return True
        if abs(abs(x) - abs(cand)) <= max(0.051, abs(cand) * 0.02):  # sign written as words ("down 3%")
            return True
    return False


def ungrounded_numbers(text: str, facts: dict) -> list[float]:
    known = _fact_numbers(facts)
    bad = []
    for x in _numbers(text):
        if float(x).is_integer() and 0 <= x <= 10:  # small counts ("two rules", "3 items")
            continue
        if not any(_matches(x, f) for f in known):
            bad.append(x)
    return bad


# ------------------------------------------------------------------ template fallback
def template_briefing(facts: dict) -> dict:
    d = facts["decision"]
    t = facts["trade"]
    rules = facts["rules_triggered"]
    lead = (rules[0]["message"] or rules[0]["name"]) if rules else "all checks are within the configured limits"
    lead = lead.rstrip(". ")
    summary = (f"AEGIS says {d} for {t['side']} {t['quantity']:g} {t['symbol']}: {lead}."
               if isinstance(t.get("quantity"), (int, float)) else f"AEGIS says {d}: {lead}.")
    reasons = [(r["message"] or r["name"]) + (f" (observed {r['observed']}, limit {r['threshold']})" if r.get("observed") else "")
               for r in rules[:3]]
    if not reasons:
        reasons = [f"{c['component']}: " + "; ".join(c["drivers"]) for c in facts["top_risk_drivers"][:2] if c["drivers"]]
    nxt = {"BLOCK": "Reduce the size, pick one of the safer alternatives on screen, hedge, or wait for conditions to normalise.",
           "REVIEW": "Check the flagged items above before sending; the order ticket asks you to acknowledge them.",
           "PASS": "You can proceed; keep an eye on any feature flagged above."}.get(d, "")
    return {"summary": summary, "reasons": reasons, "next_step": nxt}


# ------------------------------------------------------------------ Claude call
_cache: dict[str, dict] = {}


def credentials_present() -> bool:
    """Cheap check (no SDK import) for any credential the Anthropic SDK can resolve."""
    env = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE", "ANTHROPIC_FEDERATION_RULE_ID")
    if any(os.environ.get(k, "").strip() for k in env):
        return True
    cfg = os.environ.get("ANTHROPIC_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".config", "anthropic")
    return os.path.isdir(cfg)


def warm_up() -> None:
    """Import the SDK in the background so the first briefing is not slowed by it."""
    if credentials_present():
        import threading

        threading.Thread(target=lambda: __import__("anthropic"), daemon=True).start()


def _claude(facts: dict, language: str) -> dict:
    import anthropic  # imported lazily so the app runs without the SDK

    client = anthropic.Anthropic(timeout=45.0, max_retries=1)
    resp = client.beta.messages.create(
        model=MODEL,
        max_tokens=4000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        thinking={"type": "adaptive"},
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": SCHEMA}},
        system=SYSTEM.format(language=LANGUAGES.get(language, LANGUAGES["en"])),
        messages=[{"role": "user", "content": "FACTS:\n" + json.dumps(facts, ensure_ascii=False)}],
    )
    if resp.stop_reason == "refusal":
        raise RuntimeError("model declined")
    if resp.stop_reason == "max_tokens":
        raise RuntimeError("briefing cut off")
    text = next((b.text for b in resp.content if b.type == "text"), "")
    out = json.loads(text)
    return {"summary": str(out["summary"]), "reasons": [str(x) for x in out["reasons"]][:4],
            "next_step": str(out["next_step"]), "model": resp.model}


def briefing(audit_id: int, stored: dict, language: str = "en") -> dict:
    """Plain-language briefing for one stored decision. Never raises: falls back to the template."""
    language = language if language in LANGUAGES else "en"
    facts = build_facts(stored)
    key = f"{audit_id}:{language}"
    if key in _cache:
        return {**_cache[key], "cached": True}
    base = {"audit_id": audit_id, "decision": facts["decision"], "language": language,
            "facts_sha256": hashlib.sha256(json.dumps(facts, sort_keys=True).encode()).hexdigest()}
    if os.environ.get("AEGIS_BRIEFING", "on").lower() == "off":
        return {**base, **template_briefing(facts), "source": "template", "note": "AI briefing turned off"}
    if not credentials_present():
        return {**base, **template_briefing(facts), "source": "template",
                "note": "AI unavailable (no Anthropic credentials configured)"}
    try:
        b = _claude(facts, language)
    except Exception as e:  # noqa: BLE001 - any failure falls back; the decision itself is unaffected
        msg = str(e).splitlines()[0][:160]
        if "authentication" in msg.lower() or "api_key" in msg.lower() or "credentials" in msg.lower():
            msg = "no Anthropic credentials configured"
        log.info("briefing fallback: %s", msg)
        return {**base, **template_briefing(facts), "source": "template", "note": f"AI unavailable ({msg})"}
    full = " ".join([b["summary"], *b["reasons"], b["next_step"]])
    bad = ungrounded_numbers(full, facts)
    other = {"PASS", "REVIEW", "BLOCK"} - {facts["decision"]}
    contradicts = any(re.search(rf"\b(decision|AEGIS)\b[^.]*\b{o}\b", b["summary"]) for o in other) \
        and facts["decision"] not in b["summary"]
    if bad or contradicts:
        why = f"numbers not in the decision data: {bad[:5]}" if bad else "summary did not match the decision"
        log.warning("briefing rejected by grounding check: %s", why)
        return {**base, **template_briefing(facts), "source": "template", "note": f"AI text rejected by grounding check ({why})"}
    result = {**base, "summary": b["summary"], "reasons": b["reasons"], "next_step": b["next_step"],
              "source": "claude", "model": b["model"], "grounded": True,
              "note": "Written by Claude from the stored decision; every number checked against it"}
    _cache[key] = result
    return result
