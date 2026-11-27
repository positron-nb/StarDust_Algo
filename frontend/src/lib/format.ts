export const fmt = {
  n(v: number | null | undefined, d = 2): string {
    if (v === null || v === undefined || Number.isNaN(v)) return '—'
    return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
  },
  int(v: number | null | undefined): string {
    if (v === null || v === undefined || Number.isNaN(v)) return '—'
    return Math.round(v).toLocaleString('en-US')
  },
  usd(v: number | null | undefined, d = 0): string {
    if (v === null || v === undefined || Number.isNaN(v)) return '—'
    const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
    return `${v < 0 ? '−' : ''}$${s}`
  },
  signed(v: number | null | undefined, d = 2): string {
    if (v === null || v === undefined || Number.isNaN(v)) return '—'
    return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`
  },
  pct(v: number | null | undefined, d = 1): string {
    if (v === null || v === undefined || Number.isNaN(v)) return '—'
    return `${v.toFixed(d)}%`
  },
  iv(v: number | null | undefined): string {
    if (v === null || v === undefined) return '—'
    return `${(v * 100).toFixed(1)}`
  },
  sci(v: number | null | undefined, d = 2): string {
    if (v === null || v === undefined) return '—'
    if (v === 0) return '0'
    const a = Math.abs(v)
    return a >= 0.01 && a < 1e5 ? v.toFixed(d + 2) : v.toExponential(d)
  },
  time(iso: string | null | undefined): string {
    if (!iso) return '—'
    const d = new Date(iso)
    return d.toISOString().slice(11, 19) + 'Z'
  },
  date(iso: string | null | undefined): string {
    if (!iso) return '—'
    return new Date(iso).toISOString().slice(0, 10)
  },
  expiry(iso: string): string {
    const d = new Date(iso)
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }).toUpperCase()
  },
  age(s: number | null | undefined): string {
    if (s === null || s === undefined) return '—'
    if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`
    return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`
  },
}

export const STATE_META: Record<string, { label: string; color: string; short: string }> = {
  CALM: { label: 'Calm', color: '#2fbf71', short: 'CALM' },
  ELEVATED_VOLATILITY: { label: 'Elevated volatility', color: '#f2b33d', short: 'ELEV VOL' },
  IV_DISLOCATION: { label: 'IV dislocation', color: '#a48bfa', short: 'IV DISLOC' },
  LIQUIDITY_STRESS: { label: 'Liquidity stress', color: '#f28b3d', short: 'LIQ STRESS' },
  EXTREME_STRESS: { label: 'Extreme stress', color: '#f0524f', short: 'EXTREME' },
  UNKNOWN_OR_STALE_DATA: { label: 'Unknown / stale data', color: '#8b93a7', short: 'STALE' },
}

export const DECISION_COLOR: Record<string, string> = { PASS: '#2fbf71', REVIEW: '#f2b33d', BLOCK: '#f0524f' }

export const FEATURE_LABEL: Record<string, string> = {
  rv: 'Realised vol',
  atm_iv: 'ATM IV',
  d_atm_iv: 'Δ ATM IV',
  rr25: '25Δ risk reversal',
  d_rr25: 'Δ risk reversal',
  spread: 'Spread (vol pts)',
  depth: 'Top-of-book depth',
  surface_resid: 'Surface residual',
  ofi: 'Order-flow imbalance',
}

export function ivColor(ivPct: number, lo: number, hi: number): string {
  // perceptually ordered dark-blue -> teal -> amber -> red ramp
  const t = Math.max(0, Math.min(1, (ivPct - lo) / Math.max(hi - lo, 1e-9)))
  const stops = [
    [17, 42, 74],
    [24, 102, 140],
    [38, 160, 150],
    [222, 178, 66],
    [232, 96, 66],
  ]
  const x = t * (stops.length - 1)
  const i = Math.min(Math.floor(x), stops.length - 2)
  const f = x - i
  const c = stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f))
  return `rgb(${c[0]},${c[1]},${c[2]})`
}
