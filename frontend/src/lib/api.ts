// Thin typed client for the AEGIS FastAPI backend. All requests go through /api (same origin
// in production, proxied by Vite in development). No secrets or API keys ever live here.

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!res.ok) {
    const d = data as { detail?: unknown }
    const msg =
      typeof d?.detail === 'string'
        ? d.detail
        : Array.isArray(d?.detail)
          ? (d.detail as { msg: string; loc: string[] }[]).map((x) => `${x.loc?.slice(-1)[0]}: ${x.msg}`).join('; ')
          : `HTTP ${res.status}`
    throw new ApiError(res.status, msg)
  }
  return data as T
}

export const api = {
  get: <T>(p: string) => request<T>('GET', p),
  post: <T>(p: string, b?: unknown) => request<T>('POST', p, b ?? {}),
  put: <T>(p: string, b?: unknown) => request<T>('PUT', p, b ?? {}),
}

// ------------------------------------------------------------------ types (subset of backend payloads)
export type Decision = 'PASS' | 'REVIEW' | 'BLOCK'
export type MarketState =
  | 'CALM'
  | 'ELEVATED_VOLATILITY'
  | 'LIQUIDITY_STRESS'
  | 'IV_DISLOCATION'
  | 'EXTREME_STRESS'
  | 'UNKNOWN_OR_STALE_DATA'

export interface UnderlyingStatus {
  ready: boolean
  spot: number
  state: { state: MarketState; severity: number; reasons: string[]; evidence: Record<string, number | null> }
  data_age_s: number | null
  connected: boolean
  source: string
  step: number
  clock: string
  anomalies: number
  feature_anomalies: number
  surface_dislocations: number
  contracts_liquidity_stress: number
  contracts: number
  model_confidence: number
  atm_iv: number | null
  rv: number | null
  recent_drifts: number
  truth_labels: string[] | null
  baseline_ready: boolean
  market_risk_indicator: number
  market_risk_drivers: Record<string, number | boolean>
  features: Record<string, number | null>
  z: Record<string, number | null>
}

export interface ScenarioSpec {
  key: string
  title: string
  description: string
  total_steps: number
  warmup: number
  events: { kind: string; onset: number; ramp: number; duration: number; magnitude: number; label: string; window: [number, number] }[]
}

export interface Status {
  mode: 'DEMO' | 'LIVE'
  data_label: 'SIMULATED' | 'LIVE'
  paused: boolean
  playing: boolean
  speed: number
  scenario: ScenarioSpec | null
  seed: number
  version: number
  model_version: string
  policy_version: string
  underlyings: Record<string, UnderlyingStatus>
  injections: { kind: string; underlying: string; step: number; event_id: string }[]
  live: null | {
    rest_ok: boolean
    last_poll: string | null
    last_error: string | null
    polls: number
    failures: number
    ws: { status: string; heartbeat_age_s?: number | null; reconnects?: number; messages?: number }
  }
  server_time: string
}

export interface Quote {
  symbol: string
  underlying: string
  option_type: 'call' | 'put'
  strike: number
  expiry: string
  best_bid: number | null
  best_ask: number | null
  bid_size: number | null
  ask_size: number | null
  mark_price: number | null
  mark_iv: number | null
  bid_iv: number | null
  ask_iv: number | null
  delta: number | null
  gamma: number | null
  vega: number | null
  theta: number | null
  oi_contracts: number | null
  spot_price: number | null
  contract_value: number
  source: string
  mid: number | null
  spread_bps: number | null
  iv_spread_pts: number | null
  tte_days: number
  trading_status: string
}

export interface Chain {
  underlying: string
  spot: number
  source: string
  as_of: string
  expiries: string[]
  quotes: Quote[]
  note: string
}

export interface Fill {
  side: string
  requested: number
  filled: number
  unfilled: number
  vwap: number | null
  mid: number | null
  mark: number | null
  slippage_vs_mid_bps: number | null
  slippage_vs_mark_bps: number | null
  slippage_vs_mid_volpts: number | null
  cost_vs_mid_usd: number | null
  levels_consumed: number
  worst_price: number | null
  warnings: string[]
  fully_filled: boolean
}

export interface Component {
  name: string
  score: number
  weight: number
  contribution: number
  drivers: string[]
}
export interface Rule {
  id: string
  name: string
  triggered: boolean
  floor: Decision
  observed: string | null
  threshold: string | null
  message: string
}

export interface Assessment {
  audit_id: number
  idempotent_replay: boolean
  request_id: string
  decision: Decision
  model_recommendation: Decision
  policy_override: boolean
  risk_score: number
  liquidity_score: number
  volatility_state: MarketState
  model_confidence: number
  risk_increasing: boolean
  components: Component[]
  rules: Rule[]
  headline: string
  explanation: {
    what_changed: { feature: string; value: number | null; baseline_median: number | null; robust_z: number }[]
    when: { step: number; feature: string; value: number; window_mean: number; timestamp_us: number }[]
    data_sources: Record<string, string | number | null>
    models: Record<string, unknown>
    thresholds_crossed: Rule[]
    greeks_impact: {
      pre: Record<string, number>
      incremental: Record<string, number>
      post: Record<string, number>
      stress_worst_pre_usd: number | null
      stress_worst_post_usd: number | null
    }
    top_score_drivers: { component: string; contribution: number; drivers: string[] }[]
    rationale: string
  }
  model_version: string
  policy_version: string
  inputs?: {
    contract: Record<string, number | string | null>
    market: Record<string, unknown> & { state_reasons: string[]; spot: number; source: string; as_of: string; data_age_s: number | null }
    liquidity: { fill: Fill; spread_bps: number | null; spread_z: number | null; depth_z: number | null; book_source: string }
  }
}
