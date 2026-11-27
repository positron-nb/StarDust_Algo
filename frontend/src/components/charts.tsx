import { CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { fmt, STATE_META } from '../lib/format'
import { stateBands, TT_STYLE } from './chartUtils'

export interface HistRow {
  step: number
  clock: string
  state: string
  features: Record<string, number | null>
  z: Record<string, number | null>
  drifts: string[]
  confidence: number
  data_age_s: number | null
  connected: boolean
}

export function ZTimeline({
  rows,
  series,
  height = 220,
  truth,
  threshold = 3,
}: {
  rows: HistRow[]
  series: { key: string; label: string; color: string; abs?: boolean; neg?: boolean }[]
  height?: number
  truth?: [number, number][]
  threshold?: number
}) {
  const data = rows.map((r) => {
    const o: Record<string, number | null> = { step: r.step }
    for (const s of series) {
      const v = r.z[s.key]
      o[s.key] = v === null || v === undefined ? null : Math.max(-12, Math.min(12, s.neg ? -v : s.abs ? Math.abs(v) : v))
    }
    return o
  })
  const bands = stateBands(rows)
  const drifts = rows.filter((r) => r.drifts?.length).map((r) => r.step)
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
        <CartesianGrid vertical={false} />
        {truth?.map(([a, b], i) => (
          <ReferenceArea key={`t${i}`} x1={a} x2={b} y1={11.5} y2={12} fill="#e8a33c" fillOpacity={0.8} ifOverflow="hidden" />
        ))}
        {bands.map((b, i) => (
          <ReferenceArea key={i} x1={b.x1} x2={b.x2} fill={STATE_META[b.state]?.color ?? '#888'} fillOpacity={0.09} ifOverflow="hidden" />
        ))}
        {drifts.slice(-30).map((s) => (
          <ReferenceLine key={`d${s}`} x={s} stroke="#a48bfa" strokeOpacity={0.35} strokeDasharray="2 3" />
        ))}
        <ReferenceLine y={threshold} stroke="#f2b33d" strokeOpacity={0.5} strokeDasharray="4 4" />
        <ReferenceLine y={-threshold} stroke="#f2b33d" strokeOpacity={0.25} strokeDasharray="4 4" />
        <XAxis dataKey="step" type="number" domain={['dataMin', 'dataMax']} tickLine={false} axisLine={false} />
        <YAxis domain={[-6, 12]} tickLine={false} axisLine={false} allowDataOverflow />
        <Tooltip {...TT_STYLE} formatter={(v) => fmt.signed(v as number, 2) + 'σ'} labelFormatter={(l) => `step ${l}`} />
        {series.map((s) => (
          <Line key={s.key} dataKey={s.key} name={s.label} stroke={s.color} dot={false} strokeWidth={1.6} isAnimationActive={false} connectNulls />
        ))}
      </LineChart>
    </ResponsiveContainer>
  )
}

export function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-fg-muted">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-3.5" style={{ background: i.color, opacity: i.dashed ? 0.6 : 1 }} />
          {i.label}
        </span>
      ))}
    </div>
  )
}
