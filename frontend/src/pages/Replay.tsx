import { cx } from '../lib/cx'
import { Play } from 'lucide-react'
import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Legend, ZTimeline, type HistRow } from '../components/charts'
import { TT_STYLE } from '../components/chartUtils'
import { Button, Empty, InfoTip, Input, Panel, Segmented, Skeleton, SourceBadge } from '../components/ui'
import { api, type ScenarioSpec, type Status } from '../lib/api'
import { fmt } from '../lib/format'
import { useApi, useStore } from '../lib/store'

type Det = {
  event_recall: number | null
  step_precision: number | null
  step_recall: number | null
  false_positive_rate: number | null
  false_positive_rate_excl_settle: number | null
  median_latency_steps: number | null
  p90_latency_steps: number | null
}
type TradeM = {
  trades_executed: number
  total_pnl_usd: number
  stress_trades: number
  stress_pnl_usd: number
  stress_cvar5_usd: number | null
  worst_trade_usd: number | null
  missed_calm_trades: number
  missed_calm_profitable: number
  forgone_calm_pnl_usd: number
}
interface Validation {
  available?: boolean
  label: string
  generated_at: string
  runtime_s: number
  design: Record<string, unknown> & { seeds_per_scenario: number; static_thresholds: Record<string, number> }
  overall: Record<string, Det>
  market_anomaly_scenarios?: Record<string, Det>
  market_anomaly_note?: string
  per_scenario: Record<string, Record<string, Det>>
  by_background_regime: Record<string, Record<string, Det> & { runs: number }>
  trading: Record<string, TradeM> & {
    execution_cost_estimation: { n: number; book_walk_mae_volpts: number; mark_as_price_mae_volpts: number; note: string }
    greek_limit_violations: { proposed_trades_violating_limits: number; blocked_by_A: number; blocked_by_B: number; blocked_by_C: number }
    execution_feasibility?: { proposed: number; entry_not_executable: number; exit_not_fillable_in_visible_depth: number; exit_unfillable_by_system: Record<string, number> }
  }
}
interface Hist {
  available: boolean
  symbol: string
  from: string
  to: string
  n_candles: number
  regimes: { regime: number; share: number; median: { rv: number; parkinson: number } }[]
  adwin_change_points: { timestamp: string }[]
  walk_forward: { train_end: string; test_start: string; test_end: string; n_regimes: number; share_test_novel_pct: number }[]
  series: { t: string; close: number; rv: number }[]
  rv_percentiles: Record<string, number>
}

const SYS = [
  { key: 'A_unmonitored', label: 'A · Unmonitored', color: '#5f6b7b' },
  { key: 'B_static', label: 'B · Static thresholds', color: '#e8a33c' },
  { key: 'C_aegis', label: 'C · AEGIS adaptive', color: '#5eb1ff' },
]
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1)}%`)

function ScenarioCard({ s, active, onLoad, loading }: { s: ScenarioSpec; active: boolean; onLoad: () => void; loading?: boolean }) {
  return (
    <div className={cx('flex flex-col rounded-[10px] border bg-ink-800/50 p-3.5 transition-colors duration-150', active ? 'border-signal/60' : 'border-ink-700 hover:border-ink-500')}>
      <div className="flex items-start justify-between gap-2">
        <div className="text-[13px] font-semibold">{s.title}</div>
        {active && <span className="text-[10px] font-bold tracking-wider text-signal">LOADED</span>}
      </div>
      <p className="mt-1 flex-1 text-[11.5px] leading-snug text-fg-muted">{s.description}</p>
      <div className="mt-2 flex items-center justify-between">
        <span className="num text-[10.5px] text-fg-faint">{s.events.length ? `event @ step ${s.events[0].onset}` : 'no events'}</span>
        <Button size="sm" variant={active ? 'default' : 'primary'} onClick={onLoad} loading={loading}>
          Load
        </Button>
      </div>
    </div>
  )
}

const OUTCOME_SYS = [
  { key: 'A_unmonitored', det: 'A_unmonitored', name: 'A · Unmonitored', desc: 'Executes every proposed trade', color: '#5f6b7b' },
  { key: 'B_static', det: 'B_static', name: 'B · Static thresholds', desc: 'Executes unless a fixed alarm fires', color: '#e8a33c' },
  { key: 'C_aegis_pass_only', det: 'C_aegis', name: 'C · AEGIS adaptive', desc: 'Executes on PASS only', color: '#5eb1ff' },
]

/** The headline evidence: same simulated trader, three gatekeepers. */
function Outcomes({ v }: { v: Validation }) {
  const det = v.market_anomaly_scenarios ?? v.overall
  const money = (x: number | null | undefined) => (
    <span className={cx('num', x !== null && x !== undefined && x < 0 ? 'text-block' : 'text-fg')}>{fmt.usd(x)}</span>
  )
  return (
    <section className="fade-in space-y-3" aria-label="A versus B versus C outcomes">
      <div className="flex flex-wrap items-center gap-2 px-0.5">
        <h2 className="text-[15px] font-semibold">Same trader, three gatekeepers</h2>
        <SourceBadge s="SIMULATED" />
        <InfoTip text="A premium-selling trader proposes 'sell 1,500 × ~20Δ 2-day option' every 50 s; executed trades fill by walking the book and are bought back 150 s later by walking the book. A executes everything, B executes if no static alarm, C executes on PASS. Results over randomised seeds per scenario." />
        <span className="ml-auto text-[11.5px] text-fg-faint">
          {v.design.seeds_per_scenario} seeds per scenario · generated {fmt.date(v.generated_at)}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        {OUTCOME_SYS.map((s) => {
          const m = v.trading[s.key] as TradeM
          const d = det[s.det]
          const isC = s.det === 'C_aegis'
          return (
            <article key={s.key} className={cx('panel flex flex-col p-4', isC && 'border-signal/50')}>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
                <h3 className="text-[13.5px] font-semibold">{s.name}</h3>
              </div>
              <p className="mt-0.5 text-[11.5px] text-fg-faint">{s.desc}</p>
              <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
                <div>
                  <div className="label">P&L in stress</div>
                  <div className="mt-1 text-[20px] leading-none font-semibold">{money(m.stress_pnl_usd)}</div>
                </div>
                <div>
                  <div className="label">Worst trade</div>
                  <div className="mt-1 text-[20px] leading-none font-semibold">{money(m.worst_trade_usd)}</div>
                </div>
              </div>
              <dl className="num mt-3 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-ink-700 pt-3 text-[12px]">
                <dt className="text-fg-faint">Total P&L</dt>
                <dd className="text-right">{money(m.total_pnl_usd)}</dd>
                <dt className="text-fg-faint">Stress CVaR 5%</dt>
                <dd className="text-right">{money(m.stress_cvar5_usd)}</dd>
                <dt className="text-fg-faint">Trades in stress</dt>
                <dd className="text-right">{m.stress_trades}</dd>
                <dt className="text-fg-faint">Calm trades skipped</dt>
                <dd className="text-right">{m.missed_calm_trades}</dd>
                {d && (
                  <>
                    <dt className="text-fg-faint">Event recall</dt>
                    <dd className="text-right">{pct(d.event_recall)}</dd>
                    <dt className="text-fg-faint">False-positive rate*</dt>
                    <dd className="text-right">{pct(d.false_positive_rate_excl_settle)}</dd>
                  </>
                )}
              </dl>
            </article>
          )
        })}
      </div>
      <p className="px-0.5 text-[11px] text-fg-faint">
        * {v.market_anomaly_scenarios ? 'Market-anomaly scenarios; ' : ''}FPR excludes the 60 steps after an event. Full tables below.
      </p>
    </section>
  )
}

export default function ReplayPage() {
  const { status, underlying, setStatus, toast } = useStore()
  const st = status as Status
  const sc = useApi<{ scenarios: ScenarioSpec[] }>('/scenarios')
  const reg = useApi<{ history: HistRow[] }>(`/market/${underlying}/regime`, [st.version, underlying])
  const val = useApi<Validation>('/validation')
  const hist = useApi<Hist>(`/historical/${underlying}`, [underlying])
  const [seed, setSeed] = useState(String(st.seed))
  const [loading, setLoading] = useState<string | null>(null)
  const [metricView, setMetricView] = useState<'recall' | 'fpr' | 'latency'>('recall')

  const load = async (key: string) => {
    setLoading(key)
    try {
      setStatus(await api.post<Status>('/scenario/load', { scenario: key, seed: Number(seed) || 7 }))
      toast(`Scenario loaded (warm-up fast-forwarded)`, 'ok')
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setLoading(null)
    }
  }
  const truth = (st.scenario?.events ?? []).map((e) => e.window as [number, number])
  for (const inj of st.injections) truth.push([inj.step, inj.step + 120])
  const v = val.data && val.data.available !== false ? val.data : null

  const chartData = v
    ? Object.entries(v.per_scenario).map(([k, m]) => ({
        scenario: k.replace('_', ' '),
        ...Object.fromEntries(
          SYS.map((s) => [
            s.key,
            metricView === 'recall'
              ? (m[s.key].event_recall ?? 0) * 100
              : metricView === 'fpr'
                ? (m[s.key].false_positive_rate_excl_settle ?? 0) * 100
                : (m[s.key].median_latency_steps ?? null),
          ]),
        ),
      }))
    : []

  return (
    <div className="grid grid-cols-12 gap-4">
      <div className="col-span-12">
        {v ? <Outcomes v={v} /> : val.loading || !val.data ? <Skeleton className="h-64 w-full" /> : <Empty>No validation results yet. Run: python -m replay_engine.evaluate</Empty>}
      </div>
      <Panel
        className="col-span-12"
        title="Scenario replay"
        subtitle="Six deterministic, seeded scenarios (SIMULATED, calibrated to a real Delta BTC/ETH options snapshot). Warm-up (120 steps × 5 s) is fast-forwarded so baselines are ready; then Play or Inject from the top bar."
        actions={
          <div className="flex items-end gap-2">
            <Input label="Seed" value={seed} onChange={setSeed} type="number" className="w-24" />
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {(sc.data?.scenarios ?? []).map((s) => (
            <ScenarioCard key={s.key} s={s} active={st.scenario?.key === s.key} loading={loading === s.key} onLoad={() => load(s.key)} />
          ))}
        </div>
        {loading && <p className="fade-in mt-3 text-[12px] text-fg-muted">Loading {loading} and fast-forwarding warm-up…</p>}
      </Panel>

      <Panel
        className="col-span-12"
        title={`How AEGIS responds over time - ${st.scenario?.title ?? ''} (${underlying})`}
        subtitle="Robust z-scores of the monitored features; shaded bands = AEGIS market state; amber strip on top = scripted/injected event window (ground truth, demo only); violet dashes = ADWIN drift"
        actions={
          <div className="flex items-center gap-2">
            <Legend
              items={[
                { label: 'Realised vol', color: '#5eb1ff' },
                { label: 'ATM IV', color: '#5fd3c6' },
                { label: 'Spread', color: '#f28b3d' },
                { label: 'Δ risk reversal', color: '#a48bfa' },
              ]}
            />
            <Button size="sm" onClick={() => api.post('/scenario/play', { playing: !st.playing, speed: 2 }).then(() => api.get<Status>('/status')).then(setStatus)}>
              <Play size={13} /> {st.playing ? 'Pause' : 'Play ×2'}
            </Button>
          </div>
        }
      >
        {reg.data ? (
          <ZTimeline
            rows={reg.data.history}
            truth={truth}
            height={260}
            series={[
              { key: 'rv', label: 'Realised vol', color: '#5eb1ff' },
              { key: 'atm_iv', label: 'ATM IV', color: '#5fd3c6' },
              { key: 'spread', label: 'Spread', color: '#f28b3d' },
              { key: 'd_rr25', label: 'Δ risk reversal', color: '#a48bfa', abs: true },
            ]}
          />
        ) : (
          <Skeleton className="h-[260px] w-full" />
        )}
      </Panel>

      <Panel
        className="col-span-12 xl:col-span-7"
        title={
          <span className="flex items-center gap-2">
            Validation: A unmonitored vs B static vs C AEGIS <SourceBadge s="SIMULATED" />
          </span>
        }
        subtitle={
          v
            ? `${v.design.seeds_per_scenario} randomised seeds per scenario (onset & magnitude), background regime drawn from the 4 regimes found in REAL Delta BTC data. Static thresholds calibrated on disjoint seeds. Generated ${fmt.date(v.generated_at)}.`
            : 'Run: python -m replay_engine.evaluate'
        }
        actions={
          <Segmented
            value={metricView}
            onChange={setMetricView}
            options={[
              { value: 'recall', label: 'Event recall' },
              { value: 'fpr', label: 'False-positive rate' },
              { value: 'latency', label: 'Latency (steps)' },
            ]}
          />
        }
      >
        {v ? (
          <>
            <ResponsiveContainer width="100%" height={230}>
              <BarChart data={chartData} margin={{ top: 6, right: 4, bottom: 0, left: -14 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="scenario" tickLine={false} axisLine={false} interval={0} />
                <YAxis tickLine={false} axisLine={false} />
                <Tooltip {...TT_STYLE} cursor={{ fill: '#ffffff08' }} formatter={(x) => (metricView === 'latency' ? `${x} steps` : `${Number(x).toFixed(1)}%`)} />
                {SYS.map((s) => (
                  <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                ))}
              </BarChart>
            </ResponsiveContainer>
            <Legend items={SYS.map((s) => ({ label: s.label, color: s.color }))} />
            {(
              [
                ['Market-anomaly scenarios', v.market_anomaly_scenarios],
                ['All scenarios incl. Greeks-breach trend', v.overall],
              ] as [string, Record<string, Det> | undefined][]
            )
              .filter(([, d]) => d)
              .map(([title, d]) => (
                <table key={title} className="data mt-3">
                  <thead>
                    <tr>
                      <th>{title}</th>
                      <th>Event recall</th>
                      <th>Step precision</th>
                      <th>Step recall</th>
                      <th>FPR</th>
                      <th>FPR excl. settle</th>
                      <th>Median latency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {SYS.map((s) => {
                      const m = d![s.key]
                      return (
                        <tr key={s.key}>
                          <td style={{ color: s.color }}>{s.label}</td>
                          <td className="num">{pct(m.event_recall)}</td>
                          <td className="num">{pct(m.step_precision)}</td>
                          <td className="num">{pct(m.step_recall)}</td>
                          <td className="num">{pct(m.false_positive_rate)}</td>
                          <td className="num">{pct(m.false_positive_rate_excl_settle)}</td>
                          <td className="num">{m.median_latency_steps !== null ? `${m.median_latency_steps} × 5 s` : '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              ))}
            {v.market_anomaly_note && <p className="mt-2 text-[11px] text-fg-faint">{v.market_anomaly_note}</p>}
          </>
        ) : (
          <Empty>No validation results yet</Empty>
        )}
      </Panel>

      <Panel className="col-span-12 xl:col-span-5" title="By background regime" subtitle="Why fixed thresholds struggle: one threshold cannot fit calm (12% RV) and turbulent (95% RV) markets" bodyClass="p-0">
        {v ? (
          <table className="data">
            <thead>
              <tr>
                <th>Base RV</th>
                <th>Runs</th>
                <th>B recall</th>
                <th>B FPR*</th>
                <th>C recall</th>
                <th>C FPR*</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(v.by_background_regime).map(([rv, m]) => (
                <tr key={rv}>
                  <td className="num">{(Number(rv) * 100).toFixed(0)}%</td>
                  <td className="num">{m.runs}</td>
                  <td className="num">{pct(m.B_static.event_recall)}</td>
                  <td className="num">{pct(m.B_static.false_positive_rate_excl_settle)}</td>
                  <td className="num">{pct(m.C_aegis.event_recall)}</td>
                  <td className="num">{pct(m.C_aegis.false_positive_rate_excl_settle)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>—</Empty>
        )}
        <p className="px-4 py-2 text-[11px] text-fg-faint">* FPR excluding the 60 steps after an event (realised-vol lookback still contains the jump).</p>
      </Panel>

      <Panel
        className="col-span-12"
        title={
          <span className="flex items-center gap-2">
            Execution outcomes - full table <SourceBadge s="SIMULATED" />
          </span>
        }
        subtitle="A premium-selling trader proposes 'sell 1,500 × ~20Δ 2-day option' every 50 s; executed trades fill by walking the book and are bought back 150 s later by walking the book. A executes everything, B executes if no static alarm, C executes on PASS (or on PASS+REVIEW)."
        bodyClass="p-0"
      >
        {v ? (
          <>
            <table className="data">
              <thead>
                <tr>
                  <th>System</th>
                  <th>Executed</th>
                  <th>Total P&L</th>
                  <th>Trades in stress</th>
                  <th>Stress P&L</th>
                  <th>Stress CVaR 5%</th>
                  <th>Worst trade</th>
                  <th>Calm trades skipped</th>
                  <th>…of which profitable</th>
                  <th>Forgone calm P&L</th>
                </tr>
              </thead>
              <tbody>
                {['A_unmonitored', 'B_static', 'C_aegis_pass_only', 'C_aegis_review_executes'].map((k) => {
                  const m = v.trading[k] as TradeM
                  return (
                    <tr key={k}>
                      <td>{k.replace(/_/g, ' ')}</td>
                      <td className="num">{m.trades_executed}</td>
                      <td className={cx('num', m.total_pnl_usd < 0 ? 'text-block' : 'text-fg')}>{fmt.usd(m.total_pnl_usd)}</td>
                      <td className="num">{m.stress_trades}</td>
                      <td className={cx('num', m.stress_pnl_usd < 0 ? 'text-block' : 'text-fg')}>{fmt.usd(m.stress_pnl_usd)}</td>
                      <td className="num">{fmt.usd(m.stress_cvar5_usd)}</td>
                      <td className="num">{fmt.usd(m.worst_trade_usd)}</td>
                      <td className="num">{m.missed_calm_trades}</td>
                      <td className="num">{m.missed_calm_profitable}</td>
                      <td className="num">{fmt.usd(m.forgone_calm_pnl_usd)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div className="grid grid-cols-1 gap-4 p-4 md:grid-cols-3">
              <div className="text-[12.5px] text-fg-muted">
                <div className="label mb-1">Execution-cost estimation (MAE, vol pts)</div>
                Book-walk estimate <b className="num text-fg">{fmt.n(v.trading.execution_cost_estimation.book_walk_mae_volpts, 3)}</b> vs. assuming
                mark is executable <b className="num text-fg">{fmt.n(v.trading.execution_cost_estimation.mark_as_price_mae_volpts, 3)}</b>{' '}
                <span className="text-fg-faint">(n={v.trading.execution_cost_estimation.n})</span>
              </div>
              <div className="text-[12.5px] text-fg-muted">
                <div className="label mb-1">Greek-limit violations proposed / blocked</div>
                {v.trading.greek_limit_violations.proposed_trades_violating_limits} proposed · A {v.trading.greek_limit_violations.blocked_by_A} · B{' '}
                {v.trading.greek_limit_violations.blocked_by_B} · C {v.trading.greek_limit_violations.blocked_by_C}
                <span className="block text-[11px] text-fg-faint">B and C share the same deterministic Greek limits by design.</span>
              </div>
              {v.trading.execution_feasibility && (
                <div className="text-[12.5px] text-fg-muted">
                  <div className="label mb-1">Exits not fillable within visible depth</div>A {v.trading.execution_feasibility.exit_unfillable_by_system.A_unmonitored} · B{' '}
                  {v.trading.execution_feasibility.exit_unfillable_by_system.B_static} · C {v.trading.execution_feasibility.exit_unfillable_by_system.C_aegis_pass_only}
                  <span className="block text-[11px] text-fg-faint">Excluded from P&L - we do not invent prices beyond visible liquidity.</span>
                </div>
              )}
            </div>
          </>
        ) : (
          <Empty>—</Empty>
        )}
      </Panel>

      <Panel
        className="col-span-12 xl:col-span-8"
        title={
          <span className="flex items-center gap-2">
            Historical context - real Delta data <SourceBadge s="HISTORICAL" />
          </span>
        }
        subtitle={hist.data?.available ? `${hist.data.symbol} · ${fmt.date(hist.data.from)} → ${fmt.date(hist.data.to)} · ${hist.data.n_candles} candles. 24h realised vol with ADWIN change points (on |hourly returns|).` : 'No captured candles'}
      >
        {hist.data?.available ? (
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={hist.data.series} margin={{ top: 6, right: 6, bottom: 0, left: -14 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="t" tickFormatter={(t) => String(t).slice(5, 10)} tickLine={false} axisLine={false} minTickGap={40} />
              <YAxis tickLine={false} axisLine={false} unit="%" />
              <Tooltip {...TT_STYLE} formatter={(x) => `${Number(x).toFixed(1)}%`} labelFormatter={(l) => String(l).slice(0, 16)} />
              {hist.data.adwin_change_points.map((c) => {
                const near = hist.data!.series.reduce((b, s) => (Math.abs(+new Date(s.t) - +new Date(c.timestamp)) < Math.abs(+new Date(b.t) - +new Date(c.timestamp)) ? s : b))
                return <ReferenceLine key={c.timestamp} x={near.t} stroke="#a48bfa" strokeDasharray="3 3" />
              })}
              <Line dataKey="rv" stroke="#6fa8ff" dot={false} strokeWidth={1.5} isAnimationActive={false} name="24h realised vol" />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <Empty>—</Empty>
        )}
      </Panel>

      <Panel className="col-span-12 xl:col-span-4" title="Historical volatility regimes (GMM, BIC-selected)" subtitle="Walk-forward: fitted only on the past; share of each later block that was novel" bodyClass="p-0">
        {hist.data?.available && (
          <>
            <table className="data">
              <thead>
                <tr>
                  <th>Regime</th>
                  <th>Median RV</th>
                  <th>Share of time</th>
                </tr>
              </thead>
              <tbody>
                {hist.data.regimes.map((r) => (
                  <tr key={r.regime}>
                    <td>#{r.regime}</td>
                    <td className="num">{r.median.rv.toFixed(1)}%</td>
                    <td className="num">{(r.share * 100).toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <table className="data mt-2">
              <thead>
                <tr>
                  <th>Test block</th>
                  <th>K</th>
                  <th>Novel</th>
                </tr>
              </thead>
              <tbody>
                {hist.data.walk_forward.map((w) => (
                  <tr key={w.test_start}>
                    <td className="num text-[11.5px]">
                      {w.test_start.slice(5, 10)} → {w.test_end.slice(5, 10)}
                    </td>
                    <td className="num">{w.n_regimes}</td>
                    <td className="num">{w.share_test_novel_pct.toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Panel>
    </div>
  )
}
