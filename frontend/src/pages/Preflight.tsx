import { cx } from '../lib/cx'
import { ArrowRight, CheckCircle2, Info, Sparkles, XCircle } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { TT_STYLE } from '../components/chartUtils'
import Alternatives from '../components/Alternatives'
import Briefing from '../components/Briefing'
import {Button, DecisionBadge, Empty, ErrorNote, Input, Kv, Panel, ScoreRing, Select, SourceBadge, StateBadge } from '../components/ui'
import { api, type Assessment, type Chain } from '../lib/api'
import { DECISION_COLOR, FEATURE_LABEL, fmt } from '../lib/format'
import { useApi, useStore } from '../lib/store'

const COMP_LABEL: Record<string, string> = {
  volatility: 'Volatility anomaly',
  surface: 'Surface / skew',
  liquidity: 'Liquidity risk',
  execution: 'Execution cost',
  greeks: 'Greek exposure',
  regime: 'Market regime',
  data_quality: 'Data quality',
  model_uncertainty: 'Model uncertainty',
}

function Contributions({ a }: { a: Assessment }) {
  const data = [...a.components].sort((x, y) => y.contribution - x.contribution).map((c) => ({ ...c, label: COMP_LABEL[c.name] ?? c.name }))
  return (
    <ResponsiveContainer width="100%" height={250}>
      <BarChart data={data} layout="vertical" margin={{ top: 0, right: 14, bottom: 0, left: 8 }}>
        <CartesianGrid horizontal={false} />
        <XAxis type="number" domain={[0, 25]} tickLine={false} axisLine={false} />
        <YAxis type="category" dataKey="label" width={130} tickLine={false} axisLine={false} />
        <Tooltip
          {...TT_STYLE}
          cursor={{ fill: '#ffffff08' }}
          formatter={(v, _n, item) => {
            const c = item.payload as (typeof data)[number]
            return [`${Number(v).toFixed(1)} pts  (score ${c.score.toFixed(0)} × weight ${c.weight})`, 'contribution']
          }}
        />
        <Bar dataKey="contribution" radius={[0, 4, 4, 0]} isAnimationActive={false}>
          {data.map((c) => (
            <Cell key={c.name} fill={c.score >= 70 ? '#f0524f' : c.score >= 40 ? '#f2b33d' : '#5eb1ff'} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

function Compare({ prev, cur }: { prev: Assessment; cur: Assessment }) {
  const rows: [string, (a: Assessment) => string][] = [
    ['Decision', (a) => a.decision],
    ['Risk indicator', (a) => a.risk_score.toFixed(1)],
    ['Market state', (a) => a.volatility_state],
    ['Liquidity score', (a) => a.liquidity_score.toFixed(0)],
    ['Slippage (vol pts)', (a) => fmt.n(a.inputs?.liquidity.fill.slippage_vs_mid_volpts, 2)],
    ['Est. cost vs mid', (a) => fmt.usd(a.inputs?.liquidity.fill.cost_vs_mid_usd)],
    ['Post-trade Δ (USD)', (a) => fmt.usd(a.explanation.greeks_impact.post.delta_usd)],
    ['Worst stress (USD)', (a) => fmt.usd(a.explanation.greeks_impact.stress_worst_post_usd)],
    ['Model confidence', (a) => a.model_confidence.toFixed(2)],
    ['Rules triggered', (a) => String(a.rules.filter((r) => r.triggered).length)],
  ]
  return (
    <table className="data">
      <thead>
        <tr>
          <th />
          <th>Before · audit #{prev.audit_id}</th>
          <th />
          <th>Now · audit #{cur.audit_id}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([k, f]) => {
          const a = f(prev)
          const b = f(cur)
          return (
            <tr key={k}>
              <td className="text-fg-muted">{k}</td>
              <td className="num">{k === 'Decision' ? <DecisionBadge d={a} size="sm" /> : a}</td>
              <td className="text-fg-faint">
                <ArrowRight size={12} />
              </td>
              <td className={cx('num', a !== b && 'font-semibold text-fg')}>{k === 'Decision' ? <DecisionBadge d={b} size="sm" /> : b}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

export default function PreflightPage() {
  const { status, underlying, selectedSymbol, toast, go } = useStore()
  const chain = useApi<Chain>(`/market/${underlying}/chain`, [underlying, status!.version])
  const [type, setType] = useState<'call' | 'put'>('put')
  const [expiry, setExpiry] = useState<string>('')
  const [strike, setStrike] = useState<number>(0)
  const [side, setSide] = useState<'buy' | 'sell'>('sell')
  const [qty, setQty] = useState('1500')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [history, setHistory] = useState<Assessment[]>([])
  const [operator, setOperator] = useState('trader-1')
  const [note, setNote] = useState('')
  const a = history[0]

  const c = chain.data
  const expiries = useMemo(() => (c ? c.expiries.filter((e) => c.quotes.some((q) => q.expiry === e && q.tte_days > 0.3)) : []), [c])
  const strikes = useMemo(
    () => (c ? [...new Set(c.quotes.filter((q) => q.expiry === expiry && q.option_type === type).map((q) => q.strike))].sort((x, y) => x - y) : []),
    [c, expiry, type],
  )
  const symbol = c?.quotes.find((q) => q.expiry === expiry && q.option_type === type && q.strike === strike)?.symbol

  const suggest = () => {
    if (!c) return
    const near = expiries.reduce((b, e) => {
      const t = c.quotes.find((q) => q.expiry === e)!.tte_days
      const tb = c.quotes.find((q) => q.expiry === b)!.tte_days
      return Math.abs(t - 2) < Math.abs(tb - 2) ? e : b
    }, expiries[0])
    const puts = c.quotes.filter((q) => q.expiry === near && q.option_type === 'put' && q.delta !== null)
    const p = puts.reduce((b, q) => (Math.abs((q.delta ?? 0) + 0.2) < Math.abs((b.delta ?? 0) + 0.2) ? q : b), puts[0])
    setType('put')
    setExpiry(near)
    setStrike(p.strike)
    setSide('sell')
    setQty(underlying === 'BTC' ? '1500' : '45000')
  }

  // initialise from a contract clicked elsewhere, else the suggested demo trade
  useEffect(() => {
    if (!c) return
    const q = selectedSymbol ? c.quotes.find((x) => x.symbol === selectedSymbol) : undefined
    if (q) {
      setType(q.option_type)
      setExpiry(q.expiry)
      setStrike(q.strike)
    } else if (!expiry || !c.expiries.includes(expiry)) suggest()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c?.underlying, selectedSymbol])

  const analyse = async (over?: { symbol: string; qty: number }) => {
    const sym = over?.symbol ?? symbol
    if (!sym) return
    setBusy(true)
    setErr(null)
    try {
      const r = await api.post<Assessment>('/preflight', { underlying, symbol: sym, side, quantity: over?.qty ?? Number(qty) })
      setHistory((h) => [r, ...h].slice(0, 6))
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const act = async (action: 'APPROVE' | 'REJECT' | 'ACKNOWLEDGE') => {
    if (!a) return
    try {
      await api.post(`/audit/${a.audit_id}/approval`, { operator, action, note })
      toast(`${action} recorded on decision #${a.audit_id}`, 'ok')
      setNote('')
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  const prevSame = history.slice(1).find((h) => a && h.inputs?.contract.symbol === a.inputs?.contract.symbol)
  const fill = a?.inputs?.liquidity.fill
  const gi = a?.explanation.greeks_impact
  const triggered = a?.rules.filter((r) => r.triggered) ?? []

  return (
    <div className="grid grid-cols-12 gap-4">
      <Panel
        className="col-span-12"
        title="Trade preflight"
        subtitle="Construct a proposed options trade. AEGIS runs the full engine (surface, liquidity, regime, Greeks, policy) and returns an explainable PASS / REVIEW / BLOCK. Orders are only sent from the order ticket below, after a fresh preflight."
      >
        <div className="flex flex-wrap items-end gap-3">
          <Select label="Underlying" value={underlying} onChange={() => {}} options={[{ value: underlying, label: underlying }]} />
          <Select label="Type" value={type} onChange={setType} options={[{ value: 'call', label: 'Call' }, { value: 'put', label: 'Put' }]} />
          <Select
            label="Expiry"
            value={expiry}
            onChange={setExpiry}
            options={expiries.map((e) => ({ value: e, label: `${fmt.expiry(e)} (${c!.quotes.find((q) => q.expiry === e)!.tte_days.toFixed(1)}d)` }))}
          />
          <Select label="Strike" value={strike} onChange={setStrike} options={strikes.map((k) => ({ value: k, label: fmt.int(k) }))} />
          <Select label="Side" value={side} onChange={setSide} options={[{ value: 'sell', label: 'Sell' }, { value: 'buy', label: 'Buy' }]} />
          <Input label={`Contracts (×${c?.quotes[0]?.contract_value ?? 0.001} ${underlying})`} value={qty} onChange={setQty} type="number" className="w-44" />
          <div className="flex flex-col gap-1">
            <span className="label">Contract</span>
            <span className="num flex h-8.5 items-center rounded-lg border border-ink-700 bg-ink-900 px-2.5 text-[13px] text-fg-muted">{symbol ?? '—'}</span>
          </div>
          <Button variant="ghost" onClick={suggest} title="Sell ~20-delta ~2-day put - a common premium-selling trade">
            <Sparkles size={14} /> Demo trade
          </Button>
          <Button variant="primary" onClick={() => analyse()} disabled={busy || !symbol || !(Number(qty) > 0)} className="px-5">
            {busy ? 'Analysing…' : 'Analyse'}
          </Button>
        </div>
        <ErrorNote msg={err || chain.error} />
      </Panel>

      {!a ? (
        <div className="col-span-12">
          <Empty>Run an analysis to see the AEGIS decision, its drivers and the audit record.</Empty>
        </div>
      ) : (
        <>
          <section
            className="panel fade-in col-span-12 flex flex-wrap items-center gap-6 p-5"
            style={{ boxShadow: `inset 4px 0 0 ${DECISION_COLOR[a.decision]}` }}
          >
            <DecisionBadge d={a.decision} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="text-[16px] font-semibold">{a.headline}</div>
              <div className="mt-1 text-[12.5px] text-fg-muted">{a.explanation.rationale}</div>
              <div className="mt-2 flex flex-wrap gap-3 text-[11.5px] text-fg-faint">
                <span>
                  audit <span className="num text-fg-muted">#{a.audit_id}</span>
                </span>
                <span>
                  model recommendation <DecisionBadge d={a.model_recommendation} size="sm" />
                </span>
                {a.policy_override && <span className="text-review">deterministic policy override</span>}
                <span>{a.risk_increasing ? 'risk-increasing trade' : 'risk-reducing trade'}</span>
                <span>
                  policy <span className="num">{a.policy_version}</span> · {a.model_version}
                </span>
                {a.inputs && <SourceBadge s={a.inputs.market.source} />}
              </div>
            </div>
            <div className="flex gap-4">
              <ScoreRing score={a.risk_score} label="Risk indicator" color={DECISION_COLOR[a.decision]} />
              <ScoreRing score={a.liquidity_score} label="Liquidity risk" color={a.liquidity_score >= 70 ? '#f0524f' : a.liquidity_score >= 40 ? '#f2b33d' : '#5eb1ff'} />
              <ScoreRing score={a.model_confidence * 100} label="Model confidence" color="#a48bfa" />
            </div>
          </section>

          <Briefing auditId={a.audit_id} />

          <Alternatives
            a={a}
            underlying={underlying}
            onUse={(s2, q2) => {
              const q = c?.quotes.find((x) => x.symbol === s2)
              if (q) {
                setType(q.option_type)
                setExpiry(q.expiry)
                setStrike(q.strike)
              }
              setQty(String(q2))
              analyse({ symbol: s2, qty: q2 })
            }}
          />

          <Panel className="col-span-12 md:col-span-6 xl:col-span-3" title="Market & surface">
            <div className="mb-2">
              <StateBadge s={a.volatility_state} />
            </div>
            {(a.inputs?.market.state_reasons ?? []).slice(0, 2).map((r, i) => (
              <p key={i} className="mb-1 text-[12px] text-fg-muted">
                {r}
              </p>
            ))}
            <Kv k="Contract mark IV" v={`${fmt.iv(a.inputs?.contract.mark_iv as number)}%`} />
            <Kv
              k="IV vs fitted smile"
              v={
                a.inputs?.contract.residual_pts !== null && a.inputs?.contract.residual_pts !== undefined
                  ? `${fmt.signed(a.inputs.contract.residual_pts as number, 2)} pts (z ${fmt.signed(a.inputs.contract.residual_z as number, 1)})`
                  : '—'
              }
            />
            <Kv k="Data age" v={fmt.age(a.inputs?.market.data_age_s)} />
          </Panel>

          <Panel className="col-span-12 md:col-span-6 xl:col-span-3" title="Expected execution cost" subtitle={a.inputs?.liquidity.book_source}>
            <Kv k="VWAP (book walk)" v={fmt.n(fill?.vwap, 2)} />
            <Kv k="Mid / mark" v={`${fmt.n(fill?.mid, 2)} / ${fmt.n(fill?.mark, 2)}`} />
            <Kv k="Slippage vs mid" v={`${fmt.n(fill?.slippage_vs_mid_bps, 0)} bps · ${fmt.n(fill?.slippage_vs_mid_volpts, 2)} vol`} />
            <Kv k="Cost vs mid" v={fmt.usd(fill?.cost_vs_mid_usd)} />
            <Kv k="Levels consumed" v={fill?.levels_consumed} />
            {fill && !fill.fully_filled && <p className="mt-2 text-[11.5px] text-block">{fill.warnings[0]}</p>}
          </Panel>

          <Panel className="col-span-12 xl:col-span-6" title="Portfolio Greeks impact" subtitle="Mock portfolio (SIMULATED) before and after the proposed trade" bodyClass="p-0">
            {gi && (
              <table className="data">
                <thead>
                  <tr>
                    <th />
                    <th>Existing</th>
                    <th>Trade</th>
                    <th>Post-trade</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ['Δ (USD)', 'delta_usd', fmt.usd],
                    ['Γ P&L / 1% (USD)', 'gamma_usd_1pct', fmt.usd],
                    ['Vega (USD/pt)', 'vega', fmt.usd],
                    ['Theta (USD/day)', 'theta', fmt.usd],
                  ].map(([l, k, f]) => (
                    <tr key={k as string}>
                      <td className="text-fg-muted">{l as string}</td>
                      <td className="num">{(f as (v: number) => string)(gi.pre[k as string])}</td>
                      <td className="num">{(f as (v: number) => string)(gi.incremental[k as string])}</td>
                      <td className="num font-semibold">{(f as (v: number) => string)(gi.post[k as string])}</td>
                    </tr>
                  ))}
                  <tr>
                    <td className="text-fg-muted">Worst stress cell</td>
                    <td className="num">{fmt.usd(gi.stress_worst_pre_usd)}</td>
                    <td className="num">{fmt.usd((gi.stress_worst_post_usd ?? 0) - (gi.stress_worst_pre_usd ?? 0))}</td>
                    <td className="num font-semibold">{fmt.usd(gi.stress_worst_post_usd)}</td>
                  </tr>
                </tbody>
              </table>
            )}
          </Panel>

          <Panel
            className="col-span-12 xl:col-span-5"
            title="Which features influenced the decision"
            subtitle="Contribution = component score (0-100) × configurable weight. Sum = risk indicator."
          >
            <Contributions a={a} />
          </Panel>

          <Panel className="col-span-12 xl:col-span-7" title="Deterministic policy rules" subtitle="Rules set decision floors; they can only make a decision stricter" bodyClass="p-0">
            <table className="data">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Status</th>
                  <th>Observed</th>
                  <th>Threshold</th>
                </tr>
              </thead>
              <tbody>
                {[...a.rules].sort((x, y) => Number(y.triggered) - Number(x.triggered)).map((r) => (
                  <tr key={r.id} title={r.message}>
                    <td>
                      <span className="num mr-2 text-fg-faint">{r.id}</span>
                      {r.name}
                    </td>
                    <td>{r.triggered ? <DecisionBadge d={r.floor} size="sm" /> : <span className="text-[11px] text-fg-faint">ok</span>}</td>
                    <td className="num text-[12px]">{r.observed ?? '—'}</td>
                    <td className="num text-[12px] text-fg-faint">{r.threshold ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <Panel className="col-span-12 xl:col-span-7" title="Explanation" subtitle="What changed, when, which data, which model, how unusual">
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <div>
                <div className="label mb-2">What changed vs. baseline</div>
                {a.explanation.what_changed.length === 0 ? (
                  <p className="text-[12.5px] text-fg-muted">All monitored features within ±2σ of their baseline.</p>
                ) : (
                  a.explanation.what_changed.map((w) => (
                    <div key={w.feature} className="flex justify-between border-b border-ink-750 py-1 text-[12.5px]">
                      <span className="text-fg-muted">{FEATURE_LABEL[w.feature] ?? w.feature}</span>
                      <span className="num">
                        {fmt.n(w.value, 2)} <span className="text-fg-faint">vs {fmt.n(w.baseline_median, 2)}</span>{' '}
                        <b className={Math.abs(w.robust_z) >= 3 ? 'text-block' : 'text-review'}>{fmt.signed(w.robust_z, 1)}σ</b>
                      </span>
                    </div>
                  ))
                )}
                <div className="label mt-4 mb-2">When (ADWIN change points, last 2 min)</div>
                {a.explanation.when.length === 0 ? (
                  <p className="text-[12.5px] text-fg-muted">No recent distribution change detected.</p>
                ) : (
                  a.explanation.when.slice(-6).map((d, i) => (
                    <div key={i} className="text-[12px] text-fg-muted">
                      step <span className="num text-fg">{d.step}</span> · {FEATURE_LABEL[d.feature] ?? d.feature} · window mean{' '}
                      <span className="num">{fmt.n(d.window_mean, 2)}</span>
                    </div>
                  ))
                )}
              </div>
              <div>
                <div className="label mb-2">Top score drivers</div>
                {a.explanation.top_score_drivers.map((t) => (
                  <div key={t.component} className="mb-2 text-[12.5px]">
                    <span className="font-medium">{COMP_LABEL[t.component]}</span> <span className="num text-fg-faint">+{t.contribution.toFixed(1)}</span>
                    <div className="text-fg-muted">{t.drivers.join(' · ')}</div>
                  </div>
                ))}
                <div className="label mt-4 mb-2">Data & models</div>
                <Kv k="Chain" v={String(a.explanation.data_sources.chain)} mono={false} />
                <Kv k="Order book" v={String(a.explanation.data_sources.order_book)} mono={false} />
                <Kv k="Isolation-forest novelty" v={fmt.pct(a.explanation.models.isolation_forest_novelty_pct as number, 0)} />
                <Kv
                  k="Historical regime (GMM)"
                  v={(() => {
                    const r = a.explanation.models.historical_regime_gmm as { regime: number; posterior: number } | null
                    return r ? `#${r.regime} (p=${r.posterior.toFixed(2)})` : '—'
                  })()}
                />
              </div>
            </div>
          </Panel>

          <Panel className="col-span-12 xl:col-span-5" title="Human decision" subtitle="The trader stays in control. BLOCK cannot be approved inside AEGIS - change the audited policy instead.">
            <div className="flex gap-2">
              <Input label="Operator" value={operator} onChange={setOperator} className="w-36" />
              <Input label="Note" value={note} onChange={setNote} className="flex-1" />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button onClick={() => act('ACKNOWLEDGE')}>
                <Info size={14} /> Acknowledge
              </Button>
              <Button variant="warn" disabled={a.decision === 'BLOCK'} onClick={() => act('APPROVE')} title={a.decision === 'BLOCK' ? 'BLOCK cannot be approved' : ''}>
                <CheckCircle2 size={14} /> Approve {a.decision === 'REVIEW' ? 'after review' : ''}
              </Button>
              <Button variant="danger" onClick={() => act('REJECT')}>
                <XCircle size={14} /> Reject trade
              </Button>
              <Button variant="ghost" onClick={() => go('audit')}>
                Open audit trail <ArrowRight size={14} />
              </Button>
            </div>
            {triggered.length > 0 && (
              <ul className="mt-4 space-y-1.5 text-[12px] text-fg-muted">
                {triggered.map((r) => (
                  <li key={r.id}>
                    <b className="text-fg">{r.name}:</b> {r.message || `${r.observed} vs ${r.threshold}`}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {prevSame && (
            <Panel className="col-span-12" title="Before vs. now - same contract" subtitle="How the assessment of the identical trade changed as market conditions changed" bodyClass="p-0">
              <Compare prev={prevSame} cur={a} />
            </Panel>
          )}
        </>
      )}
    </div>
  )
}
