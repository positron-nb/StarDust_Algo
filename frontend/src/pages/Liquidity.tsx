import { cx } from '../lib/cx'
import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Legend } from '../components/charts'
import { stateBands, TT_STYLE } from '../components/chartUtils'
import { Empty, ErrorNote, Kv, Meter, Panel, Select, Skeleton, SourceBadge, Stat } from '../components/ui'
import type { Fill, Quote } from '../lib/api'
import { fmt, STATE_META } from '../lib/format'
import { useApi, useStore } from '../lib/store'

interface Liq {
  symbol: string
  source: string
  quote: Quote
  book: { bids: [number, number][]; asks: [number, number][] } | null
  metrics: {
    mid: number
    spread_bps: number
    iv_spread_pts: number
    top_bid_size: number
    top_ask_size: number
    depth_2pct_bid: number
    depth_2pct_ask: number
    imbalance_5: number | null
    levels_bid: number
    levels_ask: number
  } | null
  spread_z: number | null
  depth_z: number | null
  fills: Fill[]
  spread_history_volpts: number[]
  spread_baseline: { median: number; robust_scale: number; n: number } | null
  timeline: { step: number; spread: number | null; depth: number | null; ofi: number | null; spread_z: number | null; depth_z: number | null; state: string }[]
  symbols: string[]
  note: string
}

function Ladder({ book, mid }: { book: NonNullable<Liq['book']>; mid: number }) {
  const asks = [...book.asks].slice(0, 10).reverse()
  const bids = book.bids.slice(0, 10)
  const max = Math.max(...book.asks.slice(0, 10).map((x) => x[1]), ...bids.map((x) => x[1]), 1)
  const row = (p: number, s: number, side: 'a' | 'b') => (
    <div key={`${side}${p}`} className="relative grid grid-cols-[1fr_1fr_1fr] items-center px-3 py-[3px] text-[12px]">
      <div
        className="absolute inset-y-[2px] right-0 rounded-l-sm"
        style={{ width: `${(s / max) * 100}%`, background: side === 'a' ? '#f0524f22' : '#5eb1ff22' }}
      />
      <span className={cx('num relative', side === 'a' ? 'text-[#f2837f]' : 'text-signal')}>{fmt.n(p, 1)}</span>
      <span className="num relative text-right">{fmt.int(s)}</span>
      <span className="num relative text-right text-fg-faint">{fmt.n(((p - mid) / mid) * 100, 2)}%</span>
    </div>
  )
  return (
    <div>
      <div className="grid grid-cols-[1fr_1fr_1fr] px-3 pb-1.5 text-[10.5px] font-semibold tracking-wider text-fg-faint uppercase">
        <span>Price</span>
        <span className="text-right">Size (contracts)</span>
        <span className="text-right">vs mid</span>
      </div>
      {asks.map(([p, s]) => row(p, s, 'a'))}
      <div className="my-1 border-y border-ink-700 bg-ink-800 px-3 py-1 text-center text-[11.5px] text-fg-muted">
        mid <span className="num text-fg">{fmt.n(mid, 2)}</span>
      </div>
      {bids.map(([p, s]) => row(p, s, 'b'))}
    </div>
  )
}

export default function LiquidityPage() {
  const { status, underlying, selectedSymbol } = useStore()
  const [sym, setSym] = useState<string | null>(selectedSymbol)
  const path = `/market/${underlying}/liquidity${sym && sym.includes(`-${underlying}-`) ? `?symbol=${encodeURIComponent(sym)}` : ''}`
  const { data: d, error } = useApi<Liq>(path, [status!.version])

  const hist = useMemo(() => {
    if (!d?.spread_history_volpts?.length) return []
    const xs = d.spread_history_volpts
    const lo = Math.min(...xs)
    const hi = Math.max(...xs, d.quote.iv_spread_pts ?? 0)
    const n = 24
    const w = (hi - lo) / n || 0.01
    const bins = Array.from({ length: n }, (_, i) => ({ x: +(lo + (i + 0.5) * w).toFixed(3), c: 0 }))
    for (const x of xs) bins[Math.min(n - 1, Math.floor((x - lo) / w))].c++
    return bins
  }, [d])

  if (error) return <ErrorNote msg={error} />
  if (!d)
    return (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Skeleton className="h-28 lg:col-span-12" />
        <Skeleton className="h-72 lg:col-span-8" />
        <Skeleton className="h-72 lg:col-span-4" />
      </div>
    )
  const m = d.metrics
  const bands = stateBands(d.timeline)

  return (
    <div className="grid grid-cols-12 gap-4">
      <Panel
        className="col-span-12"
        title={
          <span className="flex items-center gap-2">
            Liquidity intelligence · <span className="num">{d.symbol}</span> <SourceBadge s={d.source} />
          </span>
        }
        subtitle="Read from the visible L2 book - the mark price is never treated as executable."
        actions={<Select value={d.symbol} onChange={(s) => setSym(s)} options={d.symbols.map((s) => ({ value: s, label: s }))} />}
      >
        {m ? (
          <div className="grid grid-cols-2 gap-5 md:grid-cols-4">
            <Stat label="Spread" value={`${fmt.n(m.iv_spread_pts, 2)} vol`} sub={`${fmt.n(m.spread_bps, 0)} bps of premium`} />
            <Stat
              label="Spread vs normal"
              value={d.spread_z !== null ? `${fmt.signed(d.spread_z, 1)}σ` : '—'}
              tone={(d.spread_z ?? 0) > 3 ? '#f0524f' : undefined}
              sub={d.spread_baseline ? `normal ${fmt.n(d.spread_baseline.median, 2)} vol · n=${d.spread_baseline.n}` : 'baseline warming up'}
            />
            <Stat
              label="Top-of-book depth"
              value={`${fmt.int(m.top_bid_size)} / ${fmt.int(m.top_ask_size)}`}
              tone={(d.depth_z ?? 0) < -3 ? '#f0524f' : undefined}
              sub={`bid / ask · ${d.depth_z !== null ? `${fmt.signed(d.depth_z, 1)}σ vs normal` : 'warming up'}`}
            />
            <Stat
              label="Depth ±2% of mid"
              value={`${fmt.int(m.depth_2pct_bid)} / ${fmt.int(m.depth_2pct_ask)}`}
              sub={`imbalance ${fmt.signed(m.imbalance_5, 2)} (${(m.imbalance_5 ?? 0) > 0 ? 'bid-heavy' : 'ask-heavy'})`}
            />
          </div>
        ) : (
          <Empty>No order book available for this contract</Empty>
        )}
      </Panel>

      <Panel
        className="col-span-12 lg:col-span-8"
        title="What it costs to trade this contract now"
        subtitle="Market orders walked through the visible book. Unfilled size is reported, never extrapolated."
        actions={
          <span className="flex items-center gap-2 text-[11px] text-fg-faint">
            slippage scale
            <span className="h-1.5 w-4 rounded-full bg-signal" />≤1 vol <span className="h-1.5 w-4 rounded-full bg-review" />1-3 <span className="h-1.5 w-4 rounded-full bg-block" />&gt;3
          </span>
        }
        bodyClass="p-0"
      >
        <table className="data">
          <thead>
            <tr>
              <th>Order</th>
              <th>VWAP</th>
              <th className="w-[28%]">Slippage vs mid</th>
              <th>Cost vs mid</th>
              <th>Levels</th>
              <th>Fill</th>
            </tr>
          </thead>
          <tbody>
            {d.fills.map((f, i) => {
              const sv = f.slippage_vs_mid_volpts ?? 0
              return (
                <tr key={i}>
                  <td className="num whitespace-nowrap">
                    <span className="mr-1.5 rounded bg-ink-750 px-1.5 py-0.5 text-[10.5px] font-semibold text-fg-muted">{f.side.toUpperCase()}</span>
                    {fmt.int(f.requested)}
                  </td>
                  <td className="num">{fmt.n(f.vwap, 2)}</td>
                  <td>
                    <div className="flex items-center gap-2">
                      <span className="num w-14 shrink-0 text-right font-semibold">{fmt.n(f.slippage_vs_mid_volpts, 2)}</span>
                      <div className="min-w-16 flex-1">
                        <Meter value={sv} max={4} color={sv > 3 ? '#f0524f' : sv > 1 ? '#f2b33d' : '#5eb1ff'} />
                      </div>
                    </div>
                    <div className="num mt-0.5 pl-16 text-[10.5px] text-fg-faint">{fmt.n(f.slippage_vs_mid_bps, 0)} bps</div>
                  </td>
                  <td className="num font-semibold">{fmt.usd(f.cost_vs_mid_usd)}</td>
                  <td className="num">{f.levels_consumed}</td>
                  <td className="text-[11.5px]">
                    {f.fully_filled ? (
                      <span className="text-fg-muted">filled</span>
                    ) : (
                      <span className="text-block" title={f.warnings.join(' ')}>
                        {fmt.int(f.unfilled)} unfilled
                      </span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </Panel>

      <Panel className="col-span-12 lg:col-span-4" title="L2 order book" subtitle="Top 10 levels per side">
        {d.book && m ? <Ladder book={d.book} mid={m.mid} /> : <Empty>No book</Empty>}
      </Panel>

      <Panel
        className="col-span-12 lg:col-span-8"
        title="Liquidity deterioration timeline"
        subtitle="Near-ATM spread and log10 top depth · shaded = non-CALM state"
        actions={<Legend items={[{ label: 'Spread (vol pts)', color: '#f28b3d' }, { label: 'Depth (log10)', color: '#5eb1ff' }]} />}
      >
        <ResponsiveContainer width="100%" height={230}>
          <LineChart data={d.timeline} margin={{ top: 6, right: 4, bottom: 0, left: -16 }}>
            <CartesianGrid vertical={false} />
            {bands.map((b, i) => (
              <ReferenceArea key={i} yAxisId="l" x1={b.x1} x2={b.x2} fill={STATE_META[b.state]?.color} fillOpacity={0.09} ifOverflow="hidden" />
            ))}
            <XAxis dataKey="step" type="number" domain={['dataMin', 'dataMax']} tickLine={false} axisLine={false} />
            <YAxis yAxisId="l" tickLine={false} axisLine={false} />
            <YAxis yAxisId="r" orientation="right" tickLine={false} axisLine={false} domain={['auto', 'auto']} />
            <Tooltip {...TT_STYLE} formatter={(v) => fmt.n(v as number, 3)} labelFormatter={(l) => `step ${l}`} />
            <Line yAxisId="l" dataKey="spread" stroke="#f28b3d" dot={false} strokeWidth={1.7} isAnimationActive={false} />
            <Line yAxisId="r" dataKey="depth" stroke="#5eb1ff" dot={false} strokeWidth={1.7} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </Panel>

      <Panel className="col-span-12 lg:col-span-4" title="Historical spread distribution" subtitle={`This contract's baseline (vol pts) vs. now`}>
        {hist.length ? (
          <>
            <ResponsiveContainer width="100%" height={180}>
              <BarChart data={hist} margin={{ top: 6, right: 4, bottom: 0, left: -24 }}>
                <XAxis dataKey="x" tickLine={false} axisLine={false} type="number" domain={['dataMin', 'dataMax']} />
                <YAxis tickLine={false} axisLine={false} />
                <Bar dataKey="c" fill="#3b4f66" isAnimationActive={false} />
                {d.quote.iv_spread_pts !== null && <ReferenceLine x={d.quote.iv_spread_pts} stroke="#f0524f" strokeWidth={2} label={{ value: 'now', fill: '#f0524f', fontSize: 11, position: 'top' }} />}
              </BarChart>
            </ResponsiveContainer>
            <Kv k="Current" v={`${fmt.n(d.quote.iv_spread_pts, 3)} pts`} />
            <Kv k="Baseline median ± robust σ" v={d.spread_baseline ? `${fmt.n(d.spread_baseline.median, 3)} ± ${fmt.n(d.spread_baseline.robust_scale, 3)}` : '—'} />
          </>
        ) : (
          <Empty>Baseline still collecting observations</Empty>
        )}
      </Panel>
    </div>
  )
}
