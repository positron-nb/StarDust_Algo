import { cx } from '../lib/cx'
import { ArrowRight, Radar, ShieldCheck } from 'lucide-react'
import { Legend, ZTimeline, type HistRow } from '../components/charts'
import { Button, DecisionBadge, Empty, InfoTip, Kv, Meter, Panel, ScoreRing, Skeleton, SourceBadge, Stat, StateBadge } from '../components/ui'
import type { Status, UnderlyingStatus } from '../lib/api'
import { FEATURE_LABEL, fmt, STATE_META } from '../lib/format'
import { useApi, useStore } from '../lib/store'
import ValuePanel from '../components/ValuePanel'

interface AuditRow {
  id: number
  kind: string
  created_at: string
  summary: string
}

const Z_SERIES = [
  { key: 'rv', label: 'Realised vol', color: '#5eb1ff' },
  { key: 'atm_iv', label: 'ATM IV', color: '#5fd3c6' },
  { key: 'spread', label: 'Spread', color: '#f28b3d' },
  { key: 'depth', label: 'Depth (inverted)', color: '#e8a33c', neg: true },
  { key: 'surface_resid', label: 'Surface residual', color: '#a48bfa' },
]

function UnderlyingCard({ u, s, active, onClick }: { u: string; s: UnderlyingStatus; active: boolean; onClick: () => void }) {
  if (!s?.ready)
    return (
      <div className="panel space-y-2.5 p-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-6 w-full" />
      </div>
    )
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        'panel w-full p-3.5 text-left transition-colors duration-150',
        active ? 'border-signal/50 bg-ink-800/60' : 'hover:border-ink-500',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[14px] font-bold tracking-wide">{u}</span>
          <SourceBadge s={s.source} />
        </div>
        <StateBadge s={s.state.state} size="sm" />
      </div>
      <div className="mt-2.5 grid grid-cols-3 gap-3">
        <Stat label="Index" value={fmt.n(s.spot, 0)} />
        <Stat label="ATM IV" value={s.atm_iv ? `${s.atm_iv.toFixed(1)}%` : '—'} />
        <Stat label="Realised" value={s.rv ? `${s.rv.toFixed(0)}%` : '—'} />
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-fg-muted">
        <span>
          <span className="num text-fg">{s.anomalies}</span> anomalies
        </span>
        <span>
          <span className={cx('num', s.contracts_liquidity_stress > 0 ? 'text-review' : 'text-fg')}>{s.contracts_liquidity_stress}</span>/{s.contracts} liq. stress
        </span>
        <span>
          conf. <span className="num text-fg">{s.model_confidence.toFixed(2)}</span>
        </span>
      </div>
    </button>
  )
}

export default function CommandCenter() {
  const { status, underlying, setUnderlying, go } = useStore()
  const st = status as Status
  const u = st.underlyings[underlying]
  const reg = useApi<{ history: HistRow[] }>(u?.ready ? `/market/${underlying}/regime` : null, [st.version, underlying])
  const audit = useApi<{ records: AuditRow[]; chain: { valid: boolean; records: number } }>('/audit?limit=12', [st.version])
  const decisions = (audit.data?.records ?? []).filter((r) => r.kind === 'DECISION').slice(0, 6)
  const truth = (st.scenario?.events ?? []).map((e) => e.window as [number, number])
  if (!u?.ready)
    return (
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <Skeleton className="h-56 xl:col-span-7" />
        <Skeleton className="h-56 xl:col-span-5" />
        <p className="text-[12.5px] text-fg-faint xl:col-span-12">Waiting for market data…</p>
      </div>
    )
  const mri = u.market_risk_indicator
  const meta = STATE_META[u.state.state]
  const zEntries = Object.entries(u.z).filter(([, v]) => v !== null) as [string, number][]

  return (
    <div className="space-y-4">
      {/* ---------------------------------------------------------- hero */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <section className="panel fade-in flex flex-col gap-5 p-5 xl:col-span-7" style={{ boxShadow: `inset 3px 0 0 ${meta.color}` }}>
          <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
            <ScoreRing score={mri} label="Market risk" color={meta.color} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="label">{underlying} options market</span>
                <SourceBadge s={u.source} />
              </div>
              <h1 className="mt-1.5 flex flex-wrap items-center gap-2 text-[20px] leading-tight font-semibold tracking-tight">
                <span>{meta.label}</span>
                <InfoTip text="Indicator = strongest robust-σ signal ÷ 6, capped at 100; stale data ⇒ 100. An ordinal indicator, not a probability of loss. Features are compared with their gated historical baseline; ADWIN flags distribution changes." />
              </h1>
              <ul className="mt-2 space-y-1 text-[12.5px] text-fg-muted">
                {u.state.reasons.slice(0, 3).map((r, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-fg-faint" />
                    {r}
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-4 border-t border-ink-700 pt-4">
            {(['volatility', 'liquidity', 'surface'] as const).map((k) => {
              const v = Number(u.market_risk_drivers[k] ?? 0)
              return (
                <div key={k}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="label">{k}</span>
                    <span className="num text-[12px]">{fmt.signed(v, 1)}σ</span>
                  </div>
                  <div className="mt-1.5">
                    <Meter value={Math.max(v, 0)} max={6} />
                  </div>
                </div>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={() => go('preflight')} className="h-10 px-4 text-[13.5px]">
              <ShieldCheck size={15} /> Check a trade <ArrowRight size={15} />
            </Button>
            <Button variant="ghost" onClick={() => go('surface')}>
              Browse the chain
            </Button>
          </div>
        </section>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:col-span-5 xl:grid-cols-1">
          {(['BTC', 'ETH'] as const).map((k) => (
            <UnderlyingCard key={k} u={k} s={st.underlyings[k]} active={k === underlying} onClick={() => setUnderlying(k)} />
          ))}
        </div>
      </div>

      {/* ---------------------------------------------------------- value */}
      <ValuePanel version={st.version} />

      {/* ---------------------------------------------------------- evidence */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <Panel
          className="xl:col-span-8"
          title={`${underlying} feature anomalies`}
          subtitle="Robust z-score vs. baseline · shaded = non-CALM state · violet dashes = ADWIN drift · amber strip = injected/scripted event (demo ground truth)"
          actions={<Legend items={Z_SERIES.map((s) => ({ label: s.label, color: s.color }))} />}
        >
          {reg.data ? <ZTimeline rows={reg.data.history.slice(-240)} series={Z_SERIES} height={250} truth={truth} /> : <Skeleton className="h-[250px] w-full" />}
        </Panel>

        <Panel className="xl:col-span-4" title="Feature snapshot" subtitle="Current value · robust z vs. baseline">
          <div className="space-y-1">
            {zEntries.map(([k, z]) => (
              <div key={k} className="grid grid-cols-[1fr_70px_56px] items-center gap-3 border-b border-ink-700/60 py-1.5 text-[12.5px] last:border-0">
                <span className="truncate text-fg-muted">{FEATURE_LABEL[k] ?? k}</span>
                <span className="num text-right">{fmt.n(u.features[k], k === 'depth' ? 2 : 1)}</span>
                <span className={cx('num text-right', Math.abs(z) >= 3 ? 'text-block' : Math.abs(z) >= 2 ? 'text-review' : 'text-fg-faint')}>
                  {fmt.signed(z, 1)}σ
                </span>
              </div>
            ))}
          </div>
        </Panel>

        <Panel
          className="xl:col-span-7"
          title="Recent risk decisions"
          subtitle="Stored with full inputs and policy version in a hash-chained audit log"
          actions={
            <Button size="sm" variant="ghost" onClick={() => go('audit')}>
              Audit trail <ArrowRight size={13} />
            </Button>
          }
          bodyClass="p-0"
        >
          {decisions.length === 0 ? (
            <Empty
              action={
                <Button size="sm" variant="primary" onClick={() => go('preflight')}>
                  Check a trade <ArrowRight size={13} />
                </Button>
              }
            >
              <span className="inline-flex items-center gap-2">
                <Radar size={15} /> No decisions yet.
              </span>
            </Empty>
          ) : (
            <table className="data">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Time (UTC)</th>
                  <th>Decision</th>
                  <th>Trade</th>
                </tr>
              </thead>
              <tbody>
                {decisions.map((d) => {
                  const dec = d.summary.split(' ')[0]
                  return (
                    <tr key={d.id} className="cursor-pointer" onClick={() => go('audit')}>
                      <td className="num text-fg-faint">{d.id}</td>
                      <td className="num">{fmt.time(d.created_at)}</td>
                      <td>
                        <DecisionBadge d={dec} size="sm" />
                      </td>
                      <td className="num text-fg-muted">{d.summary.slice(dec.length + 1)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel className="xl:col-span-5" title="Data-source status" bodyClass="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
          <Kv k="Mode" v={<span className="font-semibold">{st.mode}</span>} />
          <Kv k="Label" v={<SourceBadge s={st.data_label} />} />
          <Kv k="Feed" v={u.connected ? <span className="text-live">connected</span> : <span className="text-block">disconnected</span>} />
          <Kv k="Data age" v={<span className={(u.data_age_s ?? 99) > 15 ? 'text-block' : ''}>{fmt.age(u.data_age_s)}</span>} />
          <Kv k="Last update" v={fmt.time(u.clock)} />
          <Kv k="Baseline" v={u.baseline_ready ? 'ready' : <span className="text-review">warming up</span>} />
          <Kv k="Drift events (2 min)" v={u.recent_drifts} />
          <Kv k="Gating" v={st.paused ? <span className="text-review">PAUSED</span> : 'active'} />
          {st.live && (
            <>
              <Kv k="REST polls / fails" v={`${st.live.polls} / ${st.live.failures}`} />
              <Kv k="WebSocket" v={st.live.ws?.status ?? '—'} />
            </>
          )}
        </Panel>
      </div>
    </div>
  )
}
