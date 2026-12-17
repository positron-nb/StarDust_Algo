import { cx } from '../lib/cx'
import { ArrowRight, CheckCircle2, History, Info, Sparkles, XCircle } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { TT_STYLE } from '../components/chartUtils'
import Alternatives from '../components/Alternatives'
import Briefing from '../components/Briefing'
import {
  Button,
  DecisionBadge,
  ErrorNote,
  InfoTip,
  Input,
  Kv,
  ScoreRing,
  Segmented,
  Select,
  Skeleton,
  SourceBadge,
  StateBadge,
  Tabs,
  Term,
} from '../components/ui'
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

type DiagTab = 'why' | 'rules' | 'greeks' | 'market' | 'model' | 'approve'

export default function PreflightPage() {
  const { status, underlying, setUnderlying, selectedSymbol, toast, go } = useStore()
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
  const [tab, setTab] = useState<DiagTab>('why')
  const a = history[0]

  const c = chain.data
  const expiries = useMemo(() => (c ? c.expiries.filter((e) => c.quotes.some((q) => q.expiry === e && q.tte_days > 0.3)) : []), [c])
  const strikes = useMemo(
    () => (c ? [...new Set(c.quotes.filter((q) => q.expiry === expiry && q.option_type === type).map((q) => q.strike))].sort((x, y) => x - y) : []),
    [c, expiry, type],
  )
  const quote = c?.quotes.find((q) => q.expiry === expiry && q.option_type === type && q.strike === strike)
  const symbol = quote?.symbol
  const qn = Number(qty)
  const qtyValid = qty.trim() !== '' && Number.isFinite(qn) && qn > 0
  const cv = c?.quotes[0]?.contract_value ?? 0.001
  const spot = status?.underlyings?.[underlying]?.spot
  const base = underlying === 'BTC' ? 1500 : 45000
  const presets = [base / 3, base, base * 2, base * 4]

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

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!busy && symbol && qtyValid) analyse()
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
  const tradeOf = (x: Assessment) => {
    const i = x.inputs as unknown as { side?: string; quantity?: number } | undefined
    return { side: i?.side ?? '', qty: i?.quantity ?? 0, sym: String(x.inputs?.contract.symbol ?? '') }
  }

  /* ------------------------------------------------------------------ trade form */
  const form = (
    <form onSubmit={submit} className="panel flex flex-col" aria-label="Proposed trade">
      <header className="flex items-center justify-between gap-2 border-b border-ink-700 px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Proposed trade</h2>
        <button type="button" onClick={suggest} className="inline-flex items-center gap-1 text-[12px] text-signal hover:underline" title="Sell ~20-delta ~2-day put - a common premium-selling trade">
          <Sparkles size={13} /> Demo trade
        </button>
      </header>
      <div className="space-y-3.5 p-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="label">Underlying</span>
            <Segmented full ariaLabel="Underlying" value={underlying} onChange={(v) => setUnderlying(v)} options={[{ value: 'BTC', label: 'BTC' }, { value: 'ETH', label: 'ETH' }]} />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="label">Side</span>
            <Segmented full ariaLabel="Side" value={side} onChange={setSide} options={[{ value: 'sell', label: 'Sell' }, { value: 'buy', label: 'Buy' }]} />
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="label">Option type</span>
          <Segmented full ariaLabel="Option type" value={type} onChange={setType} options={[{ value: 'put', label: 'Put' }, { value: 'call', label: 'Call' }]} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          {c ? (
            <>
              <Select
                label="Expiry"
                value={expiry}
                onChange={setExpiry}
                options={expiries.map((e) => ({ value: e, label: `${fmt.expiry(e)} · ${c.quotes.find((q) => q.expiry === e)!.tte_days.toFixed(1)}d` }))}
              />
              <Select label="Strike" value={strike} onChange={setStrike} options={strikes.map((k) => ({ value: k, label: fmt.int(k) }))} />
            </>
          ) : (
            <>
              <Skeleton className="h-[58px]" />
              <Skeleton className="h-[58px]" />
            </>
          )}
        </div>
        <div>
          <Input
            label="Contracts"
            value={qty}
            onChange={setQty}
            type="number"
            min={1}
            inputMode="numeric"
            suffix={`× ${cv} ${underlying}`}
            invalid={!qtyValid}
            hint={
              !qtyValid
                ? 'Enter a contract count above 0.'
                : !Number.isInteger(qn)
                  ? 'Orders need whole contracts; the preflight still runs.'
                  : spot
                    ? `≈ ${fmt.n(qn * cv, 3)} ${underlying} · ${fmt.usd(qn * cv * spot)} notional at index`
                    : undefined
            }
          />
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Quantity presets">
            {presets.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setQty(String(p))}
                className={cx(
                  'num h-6 rounded-[6px] border px-2 text-[11.5px] transition-colors',
                  qn === p ? 'border-signal/60 bg-signal/10 text-fg' : 'border-ink-600 text-fg-muted hover:border-ink-500 hover:text-fg',
                )}
              >
                {fmt.int(p)}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-[8px] border border-ink-700 bg-ink-900/60 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="label">Contract</span>
            <span className="num truncate text-[12.5px] text-fg">{symbol ?? '—'}</span>
          </div>
          {quote && (
            <div className="num mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11.5px]">
              <span className="text-fg-faint">Bid / Ask</span>
              <span className="text-right text-fg-muted">
                {fmt.n(quote.best_bid, 1)} / {fmt.n(quote.best_ask, 1)}
              </span>
              <span className="text-fg-faint">Mark IV</span>
              <span className="text-right text-fg-muted">{quote.mark_iv !== null ? `${fmt.iv(quote.mark_iv)}%` : '—'}</span>
              <span className="text-fg-faint">Delta</span>
              <span className="text-right text-fg-muted">{fmt.n(quote.delta, 3)}</span>
            </div>
          )}
        </div>

        <Button type="submit" variant="primary" loading={busy} disabled={!symbol || !qtyValid} className="h-10 w-full text-[13.5px]">
          {busy ? 'Analysing…' : 'Analyse trade'}
          {!busy && <ArrowRight size={15} />}
        </Button>
        <p className="text-center text-[11px] text-fg-faint">Runs surface, liquidity, regime, Greeks and policy checks. Nothing is sent to Delta.</p>
        <ErrorNote msg={err || chain.error} />
      </div>
    </form>
  )

  /* ------------------------------------------------------------------ session history */
  const sessionHistory = history.length > 1 && (
    <div className="panel p-3">
      <div className="label mb-2 flex items-center gap-1.5">
        <History size={12} /> This session
      </div>
      <ul className="space-y-1.5">
        {history.map((h, i) => {
          const t = tradeOf(h)
          return (
            <li key={h.audit_id} className={cx('flex items-center gap-2 text-[11.5px]', i === 0 ? 'text-fg' : 'text-fg-muted')}>
              <DecisionBadge d={h.decision} size="sm" />
              <span className="num min-w-0 flex-1 truncate">
                {t.side} {fmt.int(t.qty)} {t.sym.split('-').slice(1, 3).join('-')}
              </span>
              <span className="num text-fg-faint">#{h.audit_id}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )

  /* ------------------------------------------------------------------ decision card */
  const decisionCard = a && (
    <section key={a.audit_id} className="panel reveal overflow-hidden" aria-live="polite" style={{ boxShadow: `inset 3px 0 0 ${DECISION_COLOR[a.decision]}` }}>
      <div className="flex flex-col gap-4 p-4 sm:p-5 xl:flex-row xl:items-start">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <DecisionBadge d={a.decision} size="lg" />
            <span className="num text-[12.5px] text-fg-muted">
              {tradeOf(a).side.toUpperCase()} {fmt.int(tradeOf(a).qty)} × {tradeOf(a).sym}
            </span>
            {a.inputs && <SourceBadge s={a.inputs.market.source} />}
          </div>
          <h2 className="mt-3 text-[16px] leading-snug font-semibold text-balance">{a.headline.replace(/^(PASS|REVIEW|BLOCK)\s*-\s*/, '')}</h2>

          <div className="mt-3">
            <div className="label mb-1.5">Why</div>
            {triggered.length > 0 ? (
              <ul className="space-y-1.5">
                {triggered.slice(0, 4).map((r) => (
                  <li key={r.id} className="flex gap-2 text-[12.5px] leading-snug">
                    <span className="mt-[3px]">
                      <DecisionBadge d={r.floor} size="sm" />
                    </span>
                    <span className="min-w-0">
                      <span className="text-fg">{r.name}</span>
                      {r.observed && (
                        <span className="num text-fg-muted">
                          {' '}
                          · {r.observed} <span className="text-fg-faint">vs {r.threshold}</span>
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <ul className="space-y-1 text-[12.5px] text-fg-muted">
                {a.explanation.top_score_drivers.slice(0, 3).map((t) => (
                  <li key={t.component}>
                    <span className="text-fg">{COMP_LABEL[t.component] ?? t.component}</span> · {t.drivers.join(' · ') || 'within limits'}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11.5px] text-fg-faint">
            <span className="inline-flex items-center gap-1.5">
              model said <DecisionBadge d={a.model_recommendation} size="sm" />
            </span>
            {a.policy_override && (
              <Term tip="The deterministic policy rules set a stricter floor than the ML risk score. Rules can only make a decision stricter.">
                <span className="text-fg-muted">policy override</span>
              </Term>
            )}
            <span>{a.risk_increasing ? 'risk-increasing trade' : 'risk-reducing trade'}</span>
            <button type="button" className="hover:text-fg" onClick={() => go('audit')}>
              audit <span className="num text-fg-muted">#{a.audit_id}</span>
            </button>
            <span className="tip">
              <InfoTip text={a.explanation.rationale} align="end" />
            </span>
          </div>
        </div>

        <div className="flex shrink-0 justify-around gap-3 border-t border-ink-700 pt-4 xl:border-t-0 xl:border-l xl:pt-0 xl:pl-5">
          <ScoreRing size={72} score={a.risk_score} label="Risk" color={DECISION_COLOR[a.decision]} />
          <ScoreRing size={72} score={a.liquidity_score} label="Liquidity risk" color={a.liquidity_score >= 70 ? '#f0524f' : a.liquidity_score >= 40 ? '#f2b33d' : '#5eb1ff'} />
          <ScoreRing size={72} score={a.model_confidence * 100} label="Confidence" color="#a48bfa" />
        </div>
      </div>
    </section>
  )

  /* ------------------------------------------------------------------ diagnostics */
  const diagnostics = a && (
    <section className="panel fade-in">
      <div className="flex items-center justify-between gap-3 px-4 pt-2">
        <h3 className="text-[13px] font-semibold">Details</h3>
        <span className="text-[11px] text-fg-faint">Everything AEGIS used for decision #{a.audit_id}</span>
      </div>
      <Tabs<DiagTab>
        className="px-2"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'why', label: 'Why exactly?' },
          {
            id: 'rules',
            label: 'Policy rules',
            badge: triggered.length > 0 && <span className="num rounded bg-ink-700 px-1.5 text-[10.5px] text-fg">{triggered.length}</span>,
          },
          { id: 'greeks', label: 'Greeks impact' },
          { id: 'market', label: 'Market & liquidity' },
          { id: 'model', label: 'Model & data' },
          { id: 'approve', label: 'Approve / audit' },
        ]}
      />
      <div key={tab} role="tabpanel" className="fade-in p-4">
        {tab === 'why' && (
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <div>
              <div className="label mb-2 flex items-center gap-1.5">
                Contribution to the risk indicator <InfoTip text="Contribution = component score (0-100) × configurable weight. The sum is the risk indicator (0-100), an ordinal indicator, not a probability of loss." />
              </div>
              <Contributions a={a} />
            </div>
            <div className="space-y-5">
              <div>
                <div className="label mb-2">What changed vs. baseline</div>
                {a.explanation.what_changed.length === 0 ? (
                  <p className="text-[12.5px] text-fg-muted">All monitored features within ±2σ of their baseline.</p>
                ) : (
                  a.explanation.what_changed.map((w) => (
                    <div key={w.feature} className="flex justify-between gap-3 border-b border-ink-700/70 py-1.5 text-[12.5px] last:border-0">
                      <span className="text-fg-muted">{FEATURE_LABEL[w.feature] ?? w.feature}</span>
                      <span className="num">
                        {fmt.n(w.value, 2)} <span className="text-fg-faint">vs {fmt.n(w.baseline_median, 2)}</span>{' '}
                        <b className={Math.abs(w.robust_z) >= 3 ? 'text-block' : 'text-review'}>{fmt.signed(w.robust_z, 1)}σ</b>
                      </span>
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
              </div>
              <div>
                <div className="label mb-2 flex items-center gap-1.5">
                  When <InfoTip text="ADWIN change points in the last 2 minutes: moments where a feature's distribution shifted." />
                </div>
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
              <p className="text-[12px] leading-relaxed text-fg-faint">{a.explanation.rationale}</p>
            </div>
          </div>
        )}

        {tab === 'rules' && (
          <>
            <p className="mb-3 text-[12px] text-fg-faint">Rules set decision floors; they can only make a decision stricter. Hover a row for its message.</p>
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
          </>
        )}

        {tab === 'greeks' && gi && (
          <>
            <p className="mb-3 flex flex-wrap items-center gap-2 text-[12px] text-fg-faint">
              Portfolio before and after the proposed trade. <SourceBadge s="SIMULATED" /> mock portfolio unless real positions were loaded in Stress Lab.
            </p>
            <table className="data">
              <thead>
                <tr>
                  <th />
                  <th>Existing</th>
                  <th>This trade</th>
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
          </>
        )}

        {tab === 'market' && (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div>
              <div className="label mb-2">Market & surface</div>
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
                k={<Term tip="How far this contract's IV sits from the fitted SVI smile of its expiry; large residuals suggest stale or mispriced quotes.">IV vs fitted smile</Term>}
                v={
                  a.inputs?.contract.residual_pts !== null && a.inputs?.contract.residual_pts !== undefined
                    ? `${fmt.signed(a.inputs.contract.residual_pts as number, 2)} pts (z ${fmt.signed(a.inputs.contract.residual_z as number, 1)})`
                    : '—'
                }
              />
              <Kv k="Data age" v={fmt.age(a.inputs?.market.data_age_s)} />
            </div>
            <div>
              <div className="label mb-2 flex items-center gap-1.5">
                Expected execution cost <span className="normal-case tracking-normal text-fg-faint">· {a.inputs?.liquidity.book_source}</span>
              </div>
              <Kv k={<Term tip="Volume-weighted average price from walking the visible order book with this size.">VWAP (book walk)</Term>} v={fmt.n(fill?.vwap, 2)} />
              <Kv k="Mid / mark" v={`${fmt.n(fill?.mid, 2)} / ${fmt.n(fill?.mark, 2)}`} />
              <Kv
                k={<Term tip="Slippage vs mid, in basis points of premium and in implied-volatility points.">Slippage vs mid</Term>}
                v={`${fmt.n(fill?.slippage_vs_mid_bps, 0)} bps · ${fmt.n(fill?.slippage_vs_mid_volpts, 2)} vol`}
              />
              <Kv k="Cost vs mid" v={fmt.usd(fill?.cost_vs_mid_usd)} />
              <Kv k="Levels consumed" v={fill?.levels_consumed} />
              {fill && !fill.fully_filled && <p className="mt-2 text-[11.5px] text-block">{fill.warnings[0]}</p>}
            </div>
          </div>
        )}

        {tab === 'model' && (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div>
              <div className="label mb-2">Data</div>
              <Kv k="Chain" v={String(a.explanation.data_sources.chain)} mono={false} />
              <Kv k="Order book" v={String(a.explanation.data_sources.order_book)} mono={false} />
              <Kv k="Policy · model" v={`${a.policy_version} · ${a.model_version}`} />
            </div>
            <div>
              <div className="label mb-2">Models</div>
              <Kv
                k={<Term tip="Share of recent observations an Isolation Forest flags as unlike anything in the baseline.">Isolation-forest novelty</Term>}
                v={fmt.pct(a.explanation.models.isolation_forest_novelty_pct as number, 0)}
              />
              <Kv
                k={<Term tip="Most likely volatility regime from a Gaussian Mixture fitted on real Delta history (BIC-selected).">Historical regime (GMM)</Term>}
                v={(() => {
                  const r = a.explanation.models.historical_regime_gmm as { regime: number; posterior: number } | null
                  return r ? `#${r.regime} (p=${r.posterior.toFixed(2)})` : '—'
                })()}
              />
              <Kv k="ADWIN drifts" v={String(a.explanation.models.adwin_drifts ?? '—')} />
              <Kv k="Surface model" v={String(a.explanation.models.surface_model ?? '—')} mono={false} />
            </div>
          </div>
        )}

        {tab === 'approve' && (
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <div>
              <p className="mb-3 text-[12px] text-fg-muted">The trader stays in control. Every action is recorded on decision #{a.audit_id}.</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input label="Operator" value={operator} onChange={setOperator} className="sm:w-36" />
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
              {a.decision === 'BLOCK' && (
                <p className="mt-3 text-[12px] text-block">BLOCK cannot be approved inside AEGIS - change the audited policy instead.</p>
              )}
              {triggered.length > 0 && (
                <ul className="mt-4 space-y-1.5 text-[12px] text-fg-muted">
                  {triggered.map((r) => (
                    <li key={r.id}>
                      <b className="text-fg">{r.name}:</b> {r.message || `${r.observed} vs ${r.threshold}`}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <div className="label mb-2">Before vs. now - same contract</div>
              {prevSame ? (
                <Compare prev={prevSame} cur={a} />
              ) : (
                <p className="text-[12px] text-fg-faint">Analyse the same contract again (for example after injecting an event) to compare how the assessment changed.</p>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  )

  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[320px_minmax(0,1fr)] 2xl:grid-cols-[340px_minmax(0,1fr)]">
      <div className="space-y-4 lg:sticky lg:top-0">
        {form}
        {sessionHistory}
      </div>

      <div className="min-w-0 space-y-4">
        {!a ? (
          busy ? (
            <div className="panel space-y-3 p-5" aria-busy="true">
              <Skeleton className="h-9 w-32" />
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
            </div>
          ) : (
            <div className="panel flex flex-col items-start gap-4 p-6">
              <div>
                <h2 className="text-[16px] font-semibold">Check a trade before you send it</h2>
                <p className="mt-1 max-w-xl text-[13px] text-fg-muted">
                  Choose a contract and size on the left. AEGIS returns <b className="text-fg">PASS</b>, <b className="text-fg">REVIEW</b> or{' '}
                  <b className="text-fg">BLOCK</b> with the reasons, then offers safer alternatives and an order ticket.
                </p>
              </div>
              <ol className="grid w-full gap-2 text-[12.5px] text-fg-muted sm:grid-cols-3">
                {['Decision and why', 'Plain-language AI briefing', 'Safer alternative → order ticket'].map((s, i) => (
                  <li key={s} className="flex items-center gap-2 rounded-[8px] border border-ink-700 px-3 py-2">
                    <span className="num flex h-5 w-5 items-center justify-center rounded-full bg-ink-750 text-[11px] text-fg">{i + 1}</span>
                    {s}
                  </li>
                ))}
              </ol>
              <Button variant="primary" onClick={() => analyse()} disabled={!symbol || !qtyValid || busy}>
                Analyse {symbol ? 'this trade' : ''} <ArrowRight size={14} />
              </Button>
            </div>
          )
        ) : (
          <>
            <div className={cx('transition-opacity duration-200', busy && 'opacity-60')}>{decisionCard}</div>
            <div className="grid grid-cols-1 items-start gap-4 2xl:grid-cols-[minmax(0,1fr)_380px]">
              <div className="min-w-0 2xl:order-2">
                <Briefing auditId={a.audit_id} />
              </div>
              <div className="min-w-0 2xl:order-1">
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
              </div>
            </div>
            {diagnostics}
          </>
        )}
      </div>
    </div>
  )
}
