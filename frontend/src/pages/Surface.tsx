import { cx } from '../lib/cx'
import { useMemo, useState } from 'react'
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis } from 'recharts'
import { TT_STYLE } from '../components/chartUtils'
import { Empty, ErrorNote, Input, LoadingBlock, Panel, Select, Skeleton, SourceBadge } from '../components/ui'
import type { Chain, Quote } from '../lib/api'
import { fmt, ivColor } from '../lib/format'
import { useApi, useStore } from '../lib/store'

interface SmilePoint {
  symbol: string
  strike: number
  k: number
  option_type: string
  iv_market: number
  iv_fit: number | null
  residual_pts: number | null
  residual_z: number | null
  dislocated: boolean
}
interface Smile {
  expiry: string
  tte_days: number
  forward: number
  forward_method: string
  method: string
  n_points: number
  rmse_pts: number | null
  atm_iv: number | null
  rr25: number | null
  bf25: number | null
  points: SmilePoint[]
  warnings: string[]
  params: Record<string, number>
}
interface Surface {
  underlying: string
  spot: number
  source: string
  as_of: string
  smiles: Smile[]
  term_structure: { expiry: string; tte_days: number; atm_iv: number; rr25: number | null; bf25: number | null }[]
  term_inverted: boolean
  calendar_violations: { near: string; far: string }[]
  grid: { moneyness: number[]; expiries: string[]; iv_pct: (number | null)[][] }
  dislocations: { symbol: string; strike: number; expiry: string; residual_pts: number; residual_z: number }[]
  fit_quality: number
}

function textOn(bg: string) {
  const m = bg.match(/\d+/g)
  if (!m) return '#f4f7fb'
  const [r, g, b] = m.map(Number)
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#0a0d11' : '#f4f7fb'
}

function Heatmap({ s, active, onPick }: { s: Surface; active: string | null; onPick: (e: string) => void }) {
  const vals = s.grid.iv_pct.flat().filter((v): v is number => v !== null)
  const lo = Math.min(...vals)
  const hi = Math.max(...vals)
  const dislocByExp = new Map<string, number[]>()
  for (const d of s.dislocations) {
    const arr = dislocByExp.get(d.expiry) ?? []
    arr.push(d.strike)
    dislocByExp.set(d.expiry, arr)
  }
  return (
    <div>
      <div className="overflow-x-auto pb-1">
      <div className="grid min-w-[560px] gap-[3px]" style={{ gridTemplateColumns: `92px repeat(${s.grid.moneyness.length}, minmax(0,1fr))` }}>
        <div />
        {s.grid.moneyness.map((m) => (
          <div key={m} className="num pb-1 text-center text-[10px] text-fg-faint">
            {Math.round(m * 100)}
          </div>
        ))}
        {s.grid.expiries.map((e, i) => {
          const sm = s.smiles[i]
          const dk = (dislocByExp.get(e) ?? []).map((K) => K / sm.forward)
          return [
            <button
              key={`l${e}`}
              type="button"
              onClick={() => onPick(e)}
              title="Show this expiry's smile and chain"
              className={cx(
                'flex items-center justify-between rounded-[4px] pr-2 pl-1.5 text-left text-[11px] transition-colors',
                active === e ? 'bg-signal/12 text-fg' : 'text-fg-muted hover:bg-ink-800 hover:text-fg',
              )}
            >
              <span className="font-medium">{fmt.expiry(e)}</span>
              <span className="num text-fg-faint">{sm.tte_days.toFixed(1)}d</span>
            </button>,
            ...s.grid.iv_pct[i].map((v, j) => {
              const m = s.grid.moneyness[j]
              const hot = dk.some((x) => Math.abs(x - m) < 0.0125)
              return (
                <div
                  key={`${e}${j}`}
                  title={v === null ? 'outside quoted strikes (no extrapolation)' : `${fmt.expiry(e)} · K/F ${m.toFixed(3)} · IV ${v.toFixed(1)}%`}
                  className={cx(
                    'num flex h-9 items-center justify-center rounded-[4px] text-[11px] font-semibold',
                    hot && 'ring-2 ring-block ring-offset-1 ring-offset-ink-850',
                    active === e ? 'opacity-100' : active ? 'opacity-80' : '',
                  )}
                  style={{
                    background: v === null ? 'repeating-linear-gradient(45deg,#11161c,#11161c 4px,#151b22 4px,#151b22 8px)' : ivColor(v, lo, hi),
                    color: v === null ? 'transparent' : textOn(ivColor(v, lo, hi)),
                  }}
                >
                  {v === null ? '' : v.toFixed(0)}
                </div>
              )
            }),
          ]
        })}
      </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-fg-faint">
        <span>strike / forward (%) →</span>
        <div className="h-2 w-40 rounded" style={{ background: `linear-gradient(90deg, ${ivColor(0, 0, 1)}, ${ivColor(0.5, 0, 1)}, ${ivColor(1, 0, 1)})` }} />
        <span className="num">
          {lo.toFixed(0)}–{hi.toFixed(0)}% IV
        </span>
        <span className="ml-auto">hatched = no quotes (never extrapolated) · red ring = dislocated contract</span>
      </div>
    </div>
  )
}

function SmileChart({ sm }: { sm: Smile }) {
  // one data array; separate keys so dislocated points get their own series (ComposedChart ignores per-series data)
  const pts = sm.points.map((p) => ({
    k: +((p.strike / sm.forward) * 100).toFixed(2),
    mkt: p.dislocated ? null : p.iv_market * 100,
    bad: p.dislocated ? p.iv_market * 100 : null,
    fit: p.iv_fit ? p.iv_fit * 100 : null,
  }))
  return (
    <ResponsiveContainer width="100%" height={250}>
      <ComposedChart data={pts} margin={{ top: 8, right: 10, bottom: 4, left: -14 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="k" type="number" domain={['dataMin', 'dataMax']} tickLine={false} axisLine={false} unit="%" tickFormatter={(x) => Number(x).toFixed(0)} />
        <YAxis domain={['auto', 'auto']} tickLine={false} axisLine={false} unit="%" />
        <Tooltip
          {...TT_STYLE}
          formatter={(v, n) => [`${Number(v).toFixed(2)}%`, n === 'fit' ? 'fitted smile' : n === 'bad' ? 'market IV - DISLOCATED' : 'market (mark IV)']}
          labelFormatter={(l) => `K/F ${l}%`}
        />
        <Line dataKey="fit" stroke="#5eb1ff" strokeWidth={2} dot={false} isAnimationActive={false} />
        <Scatter dataKey="mkt" fill="#e6ebf1" shape="circle" isAnimationActive={false} />
        <Scatter dataKey="bad" fill="#f0524f" shape="diamond" isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  )
}

function ChainTable({ chain, expiry, kLo, kHi, flagged }: { chain: Chain; expiry: string; kLo: number; kHi: number; flagged: Set<string> }) {
  const { selectContract, selectedSymbol } = useStore()
  const rows = useMemo(() => {
    const by = new Map<number, { call?: Quote; put?: Quote }>()
    for (const q of chain.quotes) {
      if (q.expiry !== expiry) continue
      const m = (q.strike / chain.spot) * 100
      if (m < kLo || m > kHi) continue
      const r = by.get(q.strike) ?? {}
      r[q.option_type] = q
      by.set(q.strike, r)
    }
    return [...by.entries()].sort((a, b) => a[0] - b[0])
  }, [chain, expiry, kLo, kHi])
  const cell = (q: Quote | undefined, side: 'call' | 'put') => {
    if (!q) return Array.from({ length: 7 }, (_, i) => <td key={`${side}${i}`} className="text-fg-faint">—</td>)
    const f = flagged.has(q.symbol)
    const sel = selectedSymbol === q.symbol
    const c = cx('num cursor-pointer hover:!bg-signal/10', sel && '!bg-signal/15 text-fg', f && 'text-block')
    const click = () => selectContract(q.symbol, true)
    const tip = `${q.symbol} - click to preflight`
    return [
      <td key="b" className={c} onClick={click} title={tip}>{fmt.n(q.best_bid, 1)}</td>,
      <td key="a" className={c} onClick={click} title={tip}>{fmt.n(q.best_ask, 1)}</td>,
      <td key="iv" className={c} onClick={click} title={tip}>{fmt.iv(q.mark_iv)}</td>,
      <td key="d" className={c} onClick={click} title={tip}>{fmt.n(q.delta, 3)}</td>,
      <td key="g" className={c} onClick={click} title={tip}>{fmt.sci(q.gamma, 2)}</td>,
      <td key="v" className={c} onClick={click} title={tip}>{fmt.n(q.vega, 2)}</td>,
      <td key="t" className={c} onClick={click} title={tip}>{fmt.n(q.theta, 1)}</td>,
    ].concat(side === 'call' ? [<td key="oi" className="num text-fg-faint">{fmt.int(q.oi_contracts)}</td>] : [])
  }
  return (
    <div className="max-h-[520px] overflow-auto">
      <table className="data">
        <thead>
          <tr>
            <th colSpan={8} className="!text-center !text-fg-muted">
              Calls
            </th>
            <th className="!text-center">ATM ≈ {fmt.int(chain.spot)}</th>
            <th colSpan={7} className="!text-center !text-fg-muted">
              Puts
            </th>
          </tr>
          <tr>
            <th className="!top-[33px]">Bid</th>
            <th className="!top-[33px]">Ask</th>
            <th className="!top-[33px]">IV%</th>
            <th className="!top-[33px]">Δ</th>
            <th className="!top-[33px]">Γ</th>
            <th className="!top-[33px]">Vega</th>
            <th className="!top-[33px]">Θ/day</th>
            <th className="!top-[33px]">OI</th>
            <th className="!top-[33px] text-center">Strike</th>
            <th className="!top-[33px]">Bid</th>
            <th className="!top-[33px]">Ask</th>
            <th className="!top-[33px]">IV%</th>
            <th className="!top-[33px]">Δ</th>
            <th className="!top-[33px]">Γ</th>
            <th className="!top-[33px]">Vega</th>
            <th className="!top-[33px]">Θ/day</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([K, r]) => (
            <tr key={K} className={cx(Math.abs(K - chain.spot) / chain.spot < 0.004 && '[&>td]:!bg-ink-750')}>
              {cell(r.call, 'call')}
              <td className="num bg-ink-800 text-center font-semibold">{fmt.int(K)}</td>
              {cell(r.put, 'put')}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function SurfacePage() {
  const { status, underlying, selectContract } = useStore()
  const v = status!.version
  const surf = useApi<Surface>(`/market/${underlying}/surface`, [v, underlying])
  const chain = useApi<Chain>(`/market/${underlying}/chain`, [v, underlying])
  const [exp, setExp] = useState<string | null>(null)
  const [kLo, setKLo] = useState(90)
  const [kHi, setKHi] = useState(110)
  const s = surf.data
  const fitted = s?.smiles.filter((x) => x.method !== 'none') ?? []
  const expiry = exp && s?.smiles.some((x) => x.expiry === exp) ? exp : (fitted[1]?.expiry ?? fitted[0]?.expiry ?? null)
  const sm = s?.smiles.find((x) => x.expiry === expiry)
  const flagged = new Set((s?.dislocations ?? []).map((d) => d.symbol))

  return (
    <div className="grid grid-cols-12 gap-4">
      {(surf.error || chain.error) && (
        <div className="col-span-12">
          <ErrorNote msg={surf.error || chain.error} />
        </div>
      )}
      <Panel
        className="col-span-12 xl:col-span-7"
        title="Implied-volatility surface"
        subtitle="Per-expiry SVI fit of mark IV on OTM contracts (quadratic fallback, no fit under 3 clean quotes). Rows = expiry (click to inspect), columns = strike / forward."
        actions={s && <SourceBadge s={s.source} />}
      >
        {s ? <Heatmap s={s} active={expiry} onPick={setExp} /> : <Skeleton className="h-72 w-full" />}
      </Panel>

      <Panel
        className="col-span-12 xl:col-span-5"
        title="Smile & local dislocations"
        subtitle="White = market mark IV · blue = fitted smile · red ◆ = |residual z| > 3.5 and > 2 vol pts"
        actions={
          s && (
            <Select
              value={expiry ?? ''}
              onChange={(e) => setExp(e)}
              options={s.smiles.map((x) => ({ value: x.expiry, label: `${fmt.expiry(x.expiry)} (${x.tte_days.toFixed(1)}d) · ${x.method}` }))}
            />
          )
        }
      >
        {sm && sm.method !== 'none' ? (
          <>
            <SmileChart sm={sm} />
            <div className="mt-2 grid grid-cols-4 gap-3 border-t border-ink-700/70 pt-3 text-[12px]">
              <div>
                <div className="label">ATM IV</div>
                <div className="num">{fmt.iv(sm.atm_iv)}%</div>
              </div>
              <div>
                <div className="label">25Δ RR</div>
                <div className="num">{sm.rr25 !== null ? fmt.signed(sm.rr25 * 100, 2) : '—'}</div>
              </div>
              <div>
                <div className="label">25Δ BF</div>
                <div className="num">{sm.bf25 !== null ? fmt.signed(sm.bf25 * 100, 2) : '—'}</div>
              </div>
              <div>
                <div className="label">Fit RMSE</div>
                <div className="num">{fmt.n(sm.rmse_pts, 2)} pts</div>
              </div>
            </div>
          </>
        ) : (
          <Empty>{sm?.warnings?.[0] ?? 'Select an expiry'}</Empty>
        )}
      </Panel>

      <Panel className="col-span-12 lg:col-span-7" title="Term structure & skew" subtitle="ATM IV, 25Δ risk reversal and butterfly per expiry (vol %)" bodyClass="p-0">
        {s && (
          <table className="data">
            <thead>
              <tr>
                <th>Expiry</th>
                <th>TTE</th>
                <th>Forward</th>
                <th>Model</th>
                <th>Pts</th>
                <th>RMSE</th>
                <th>ATM IV</th>
                <th>RR25</th>
                <th>BF25</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {s.smiles.map((x) => (
                <tr key={x.expiry}>
                  <td className="font-medium">{fmt.expiry(x.expiry)}</td>
                  <td className="num">{x.tte_days.toFixed(2)}d</td>
                  <td className="num" title={x.forward_method}>
                    {fmt.n(x.forward, underlying === 'BTC' ? 0 : 2)}
                  </td>
                  <td className={x.method === 'svi' ? 'text-signal' : x.method === 'none' ? 'text-fg-faint' : 'text-review'}>{x.method}</td>
                  <td className="num">{x.n_points}</td>
                  <td className="num">{fmt.n(x.rmse_pts, 2)}</td>
                  <td className="num">{fmt.iv(x.atm_iv)}</td>
                  <td className="num">{x.rr25 !== null ? fmt.signed(x.rr25 * 100, 2) : '—'}</td>
                  <td className="num">{x.bf25 !== null ? fmt.signed(x.bf25 * 100, 2) : '—'}</td>
                  <td className="max-w-48 truncate text-[11px] text-fg-faint" title={x.warnings.join('; ')}>
                    {x.warnings[0] ?? ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {s && (
          <div className="flex flex-wrap gap-4 px-4 py-3 text-[12px] text-fg-muted">
            <span>
              Term structure:{' '}
              {s.term_inverted ? <b className="text-review">inverted (front ATM &gt; next by 2+ pts)</b> : <span className="!top-[33px]">upward/flat</span>}
            </span>
            <span>
              Calendar-arbitrage checks:{' '}
              {s.calendar_violations.length ? <b className="!top-[33px]">{s.calendar_violations.length} violation(s)</b> : <span className="!top-[33px]">none</span>}
            </span>
            <span>
              Fit quality <span className="num text-fg">{s.fit_quality.toFixed(2)}</span>
            </span>
          </div>
        )}
      </Panel>

      <Panel className="col-span-12 lg:col-span-5" title="Dislocated contracts" subtitle="Contracts whose IV deviates from their own smile - possible stale quote, local mispricing or flow" bodyClass="p-0">
        {s && s.dislocations.length ? (
          <table className="data">
            <thead>
              <tr>
                <th>Contract</th>
                <th>Residual</th>
                <th>z</th>
              </tr>
            </thead>
            <tbody>
              {s.dislocations.map((d) => (
                <tr key={d.symbol} className="cursor-pointer" title="Click to preflight" onClick={() => selectContract(d.symbol, true)}>
                  <td className="num">{d.symbol}</td>
                  <td className="num text-block">{fmt.signed(d.residual_pts, 2)} pts</td>
                  <td className="num">{fmt.signed(d.residual_z, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>No contract-level dislocations</Empty>
        )}
      </Panel>

      <Panel
        className="col-span-12"
        title="Options chain"
        subtitle="Click any price to preflight that contract. Greeks per 1 unit of underlying (vega USD/vol pt, theta USD/day) as published by Delta; red = dislocated."
        actions={
          chain.data && (
            <div className="flex items-end gap-2">
              <Input label="Strike % lo" value={kLo} onChange={(x) => setKLo(Number(x) || 0)} type="number" className="w-24" />
              <Input label="Strike % hi" value={kHi} onChange={(x) => setKHi(Number(x) || 0)} type="number" className="w-24" />
            </div>
          )
        }
        bodyClass="p-0"
      >
        {chain.data && (
          <div className="flex gap-1.5 overflow-x-auto border-b border-ink-700 px-4 py-2.5" role="tablist" aria-label="Expiry">
            {chain.data.expiries.map((e) => {
              const tte = chain.data!.quotes.find((q) => q.expiry === e)?.tte_days
              const on = e === expiry
              return (
                <button
                  key={e}
                  role="tab"
                  aria-selected={on}
                  onClick={() => setExp(e)}
                  className={cx(
                    'flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] transition-colors duration-150',
                    on ? 'border-signal/60 bg-signal/10 text-fg' : 'border-ink-600 text-fg-muted hover:border-ink-500 hover:text-fg',
                  )}
                >
                  {fmt.expiry(e)}
                  {tte !== undefined && <span className="num text-[10.5px] text-fg-faint">{tte.toFixed(1)}d</span>}
                </button>
              )
            })}
          </div>
        )}
        {chain.data && expiry ? (
          <ChainTable chain={chain.data} expiry={expiry} kLo={kLo} kHi={kHi} flagged={flagged} />
        ) : (
          <div className="p-4">
            <LoadingBlock rows={6} />
          </div>
        )}
      </Panel>
    </div>
  )
}
