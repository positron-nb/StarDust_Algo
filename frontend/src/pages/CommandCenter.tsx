import { cx } from '../lib/cx'
import { ArrowRight, Radar } from 'lucide-react'
import { Legend, ZTimeline, type HistRow } from '../components/charts'
import {DecisionBadge, Empty, Kv, Meter, Panel, ScoreRing, SourceBadge, Stat, StateBadge } from '../components/ui'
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
  { key: 'atm_iv', label: 'ATM IV', color: '#2fbf71' },
  { key: 'spread', label: 'Spread', color: '#f28b3d' },
  { key: 'depth', label: 'Depth (inverted)', color: '#e8a33c', neg: true },
  { key: 'surface_resid', label: 'Surface residual', color: '#a48bfa' },
]

function riskColor(v: number) {
  return v >= 70 ? '#f0524f' : v >= 40 ? '#f2b33d' : '#2fbf71'
}

function UnderlyingCard({ u, s, active, onClick }: { u: string; s: UnderlyingStatus; active: boolean; onClick: () => void }) {
  if (!s?.ready) return <Panel title={u}>Waiting for data…</Panel>
  const meta = STATE_META[s.state.state]
  return (
    <button
      onClick={onClick}
      className={cx('panel fade-in p-4 text-left transition-colors', active ? 'border-signal/50' : 'hover:border-ink-500')}
      style={{ boxShadow: `inset 3px 0 0 ${meta.color}` }}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-[15px] font-bold tracking-wide">{u}</span>
          <SourceBadge s={s.source} />
        </div>
        <StateBadge s={s.state.state} size="sm" />
      </div>
      <div className="mt-3 grid grid-cols-3 gap-3">
        <Stat label="Index" value={fmt.n(s.spot, 0)} />
        <Stat label="ATM IV" value={s.atm_iv ? `${s.atm_iv.toFixed(1)}%` : '—'} />
        <Stat label="Realised vol" value={s.rv ? `${s.rv.toFixed(0)}%` : '—'} />
      </div>
      <div className="mt-3 grid grid-cols-3 gap-3 text-[11.5px] text-fg-muted">
        <div>
          <span className="num text-fg">{s.anomalies}</span> anomalies
        </div>
        <div>
          <span className={cx('num', s.contracts_liquidity_stress > 0 ? 'text-review' : 'text-fg')}>{s.contracts_liquidity_stress}</span>/
          {s.contracts} liq. stress
        </div>
        <div>
          conf. <span className="num text-fg">{s.model_confidence.toFixed(2)}</span>
        </div>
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
  const decisions = (audit.data?.records ?? []).filter((r) => r.kind === 'DECISION').slice(0, 7)
  const truth = (st.scenario?.events ?? []).map((e) => e.window as [number, number])
  if (!u?.ready) return <Empty>Waiting for market data…</Empty>
  const mri = u.market_risk_indicator
  const zEntries = Object.entries(u.z).filter(([, v]) => v !== null) as [string, number][]

  return (
    <div className="grid grid-cols-12 gap-4">
      <Panel
        className="col-span-12 xl:col-span-5"
        title="Market state"
        subtitle="Live features vs. their gated historical baseline (robust z-scores), ADWIN change detection and transparent state rules"
      >
        <div className="flex items-center gap-5">
          <ScoreRing score={mri} label="AEGIS risk indicator" color={riskColor(mri)} />
          <div className="min-w-0 flex-1">
            <StateBadge s={u.state.state} />
            <ul className="mt-2.5 space-y-1 text-[12.5px] text-fg-muted">
              {u.state.reasons.slice(0, 3).map((r, i) => (
                <li key={i} className="flex gap-2">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-fg-faint" />
                  {r}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-fg-faint">
              Indicator = strongest robust-σ signal ÷ 6, capped at 100; stale data ⇒ 100. An ordinal indicator, not a probability of loss.
            </p>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-3 border-t border-ink-700/70 pt-4">
          {(['volatility', 'liquidity', 'surface'] as const).map((k) => {
            const v = Number(u.market_risk_drivers[k] ?? 0)
            return (
              <div key={k}>
                <div className="flex items-baseline justify-between">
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
      </Panel>

      <div className="col-span-12 grid grid-cols-2 gap-4 xl:col-span-7">
        {(['BTC', 'ETH'] as const).map((k) => (
          <UnderlyingCard key={k} u={k} s={st.underlyings[k]} active={k === underlying} onClick={() => setUnderlying(k)} />
        ))}
        <Panel className="col-span-2" title="Data-source status" bodyClass="grid grid-cols-2 gap-x-8 lg:grid-cols-4">
          <Kv k="Mode" v={<span className="font-semibold">{st.mode}</span>} />
          <Kv k="Label" v={<SourceBadge s={st.data_label} />} />
          <Kv k="Feed" v={u.connected ? <span className="text-pass">connected</span> : <span className="text-block">disconnected</span>} />
          <Kv k="Data age" v={<span className={(u.data_age_s ?? 99) > 15 ? 'text-block' : ''}>{fmt.age(u.data_age_s)}</span>} />
          <Kv k="Last update" v={fmt.time(u.clock)} />
          <Kv k="Baseline" v={u.baseline_ready ? 'ready' : <span className="text-review">warming up</span>} />
          <Kv k="Drift events (2 min)" v={u.recent_drifts} />
          <Kv k="Gating" v={st.paused ? <span className="text-review">PAUSED</span> : <span className="text-pass">active</span>} />
          {st.live && (
            <>
              <Kv k="REST polls / fails" v={`${st.live.polls} / ${st.live.failures}`} />
              <Kv k="WebSocket" v={st.live.ws?.status ?? '—'} />
            </>
          )}
        </Panel>
      </div>

      <Panel
        className="col-span-12 xl:col-span-8"
        title={`${underlying} feature anomalies over time`}
        subtitle="Robust z-score vs. baseline · shaded = non-CALM state · violet dashes = ADWIN drift · amber strip = injected/scripted event (demo ground truth)"
        actions={<Legend items={Z_SERIES.map((s) => ({ label: s.label, color: s.color }))} />}
      >
        {reg.data ? <ZTimeline rows={reg.data.history.slice(-240)} series={Z_SERIES} height={250} truth={truth} /> : <Empty>Loading…</Empty>}
      </Panel>

      <Panel className="col-span-12 xl:col-span-4" title="Feature snapshot" subtitle="Current value · robust z vs. baseline">
        <div className="space-y-2">
          {zEntries.map(([k, z]) => (
            <div key={k} className="grid grid-cols-[1fr_70px_56px] items-center gap-3 text-[12.5px]">
              <span className="text-fg-muted">{FEATURE_LABEL[k] ?? k}</span>
              <span className="num text-right">{fmt.n(u.features[k], k === 'depth' ? 2 : 1)}</span>
              <span className={cx('num text-right', Math.abs(z) >= 3 ? 'text-block' : Math.abs(z) >= 2 ? 'text-review' : 'text-fg-faint')}>
                {fmt.signed(z, 1)}σ
              </span>
            </div>
          ))}
        </div>
      </Panel>

      <Panel
        className="col-span-12"
        title="Recent risk decisions"
        subtitle="Every preflight is stored with its full input snapshot and policy version in a hash-chained audit log"
        actions={
          <button onClick={() => go('preflight')} className="inline-flex items-center gap-1 text-[12px] text-signal hover:underline">
            New preflight <ArrowRight size={13} />
          </button>
        }
        bodyClass="p-0"
      >
        {decisions.length === 0 ? (
          <div className="flex items-center gap-3 px-4 py-6 text-[12.5px] text-fg-faint">
            <Radar size={16} /> No decisions yet - open Trade Preflight and analyse a proposed option trade.
          </div>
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
      <ValuePanel version={st.version} />
    </div>
  )
}
