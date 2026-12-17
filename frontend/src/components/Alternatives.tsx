import { AlertTriangle, CheckCircle2, Info, Lightbulb, Send, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type Assessment } from '../lib/api'
import { cx } from '../lib/cx'
import { fmt } from '../lib/format'
import { useStore } from '../lib/store'
import { Button, DecisionBadge, Panel, Skeleton } from './ui'

interface Alt {
  symbol: string
  side: 'buy' | 'sell'
  quantity: number
  kind: string
  change: string
  decision: string
  risk_score: number
  headline: string
  strike: number
  expiry: string
  delta: number | null
  est_premium_usd: number
  premium_kept_pct: number
  slippage_volpts: number | null
  cost_vs_mid_usd: number | null
  post_delta_usd: number | null
  resolves: string[]
  still_triggered: string[]
  order: Record<string, unknown> | null
}
interface AltResp {
  original: { symbol: string; decision: string; risk_score: number; triggered: string[]; est_premium_usd: number; order: Record<string, unknown> | null }
  alternatives: Alt[]
  evaluated: number
  note: string
  source: string
}
interface Account {
  configured: boolean
  order_mode: 'dry_run' | 'live'
}
interface OrderResult {
  decision: string
  mode: string
  sent: boolean
  message?: string
  request?: { url: string; body: Record<string, unknown> }
  result?: Record<string, unknown>
  order_audit_id: number
}

/** Safer alternatives (same policy) + one-click order ticket for the analysed trade. */
export default function Alternatives({ a, underlying, onUse }: { a: Assessment; underlying: string; onUse: (symbol: string, qty: number) => void }) {
  const { toast } = useStore()
  const [data, setData] = useState<AltResp | null>(null)
  const [loading, setLoading] = useState(false)
  const [acct, setAcct] = useState<Account | null>(null)
  const [ticket, setTicket] = useState<{ order: Record<string, unknown>; decision: string; fromAlt: boolean } | null>(null)
  const [ack, setAck] = useState(false)
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<OrderResult | null>(null)
  const contract = a.inputs?.contract
  const sym = String(contract?.symbol ?? '')
  const qty = Number((a.inputs as unknown as { quantity?: number })?.quantity ?? 0)

  useEffect(() => {
    api.get<Account>('/account/status').then(setAcct).catch(() => setAcct(null))
  }, [])

  useEffect(() => {
    let live = true
    setData(null)
    setResult(null)
    setTicket(null)
    if (!sym || a.decision === 'PASS') return
    setLoading(true)
    const side = (a.inputs as unknown as { side?: string })?.side ?? 'sell'
    api
      .post<AltResp>('/preflight/alternatives', { underlying, symbol: sym, side, quantity: qty })
      .then((r) => live && setData(r))
      .catch((e) => live && toast((e as Error).message, 'error'))
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [a.audit_id, sym, qty, underlying, a.decision, a.inputs, toast])

  const open = (order: Record<string, unknown> | null, decision: string, fromAlt: boolean) => {
    if (!order) {
      toast('No executable order: the size is larger than the visible book', 'error')
      return
    }
    setAck(false)
    setResult(null)
    setTicket({ order, decision, fromAlt })
  }

  const send = async () => {
    if (!ticket) return
    setSending(true)
    try {
      const r = await api.post<OrderResult>('/orders/submit', {
        underlying,
        order: ticket.order,
        client_request_id: `ui-${Date.now()}`,
        acknowledge_review: ack,
        from_alternative: ticket.fromAlt,
        original_symbol: sym,
      })
      setResult(r)
      toast(r.sent ? 'Order sent to Delta' : 'Dry run: signed order built, not sent', 'ok')
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setSending(false)
    }
  }

  // PASS skips the alternatives search, so fetch the signed payload for the original trade on demand
  const [preparing, setPreparing] = useState(false)
  const orderOriginal = async () => {
    if (data) return open(data.original.order, a.decision, false)
    setPreparing(true)
    try {
      const side = (a.inputs as unknown as { side?: string })?.side ?? 'sell'
      const r = await api.post<AltResp>('/preflight/alternatives', { underlying, symbol: sym, side, quantity: qty })
      open(r.original.order, a.decision, false)
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setPreparing(false)
    }
  }
  const live = acct?.order_mode === 'live'
  const modeBadge = acct && (
    <span
      className={cx(
        'inline-flex h-5 items-center gap-1 rounded px-1.5 text-[10px] font-bold tracking-[0.1em] whitespace-nowrap',
        live ? 'bg-block/15 text-block ring-1 ring-block/50' : 'bg-review/12 text-review ring-1 ring-review/35',
      )}
      title={acct.configured ? 'Delta API key configured on the server' : 'No API key configured: orders are rehearsed only'}
    >
      {live && <AlertTriangle size={11} />}
      {live ? 'LIVE ORDERS' : 'DRY RUN'} · {acct.configured ? 'KEY OK' : 'NO KEY'}
    </span>
  )
  const origRisk = data?.original.risk_score ?? a.risk_score
  const best = data?.alternatives.findIndex((x) => x.decision === 'PASS') ?? -1

  return (
    <Panel
      title={
        <span className="flex flex-wrap items-center gap-2">
          <Lightbulb size={14} className="text-signal" /> {a.decision === 'PASS' ? 'Order ticket' : 'What to do instead'} {modeBadge}
        </span>
      }
      subtitle={
        a.decision === 'PASS'
          ? 'This trade passes the policy. Prepare the Delta order below.'
          : 'Nearby strikes, expiries and sizes, each rated with the SAME policy. BLOCK is always refused.'
      }
      actions={
        a.decision !== 'BLOCK' && (
          <Button
            size="sm"
            variant={a.decision === 'PASS' ? 'primary' : 'warn'}
            onClick={orderOriginal}
            loading={preparing}
            disabled={a.decision !== 'PASS' && !data}
          >
            <Send size={13} /> Order this trade
          </Button>
        )
      }
    >
      {a.decision === 'PASS' ? (
        !ticket && (
          <p className="text-[12.5px] text-fg-muted">
            No alternative needed. Use <b className="text-fg">Order this trade</b> to build the signed Delta order; nothing is sent until you press Send.
          </p>
        )
      ) : loading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3" aria-busy="true" aria-label="Evaluating alternatives">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-2.5 rounded-[10px] border border-ink-700 p-3.5">
              <Skeleton className="h-5 w-20" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3.5 w-full" />
              <Skeleton className="h-3.5 w-5/6" />
            </div>
          ))}
        </div>
      ) : data ? (
        <>
          <p className="mb-3 text-[12.5px] text-fg-muted">{data.note}</p>
          {data.alternatives.length === 0 ? (
            <p className="text-[12.5px] text-fg-faint">No nearby trade passes the policy right now. Reduce size or wait for conditions to normalise.</p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {data.alternatives.map((x, i) => (
                <article
                  key={`${x.symbol}-${x.quantity}`}
                  className={cx(
                    'fade-in flex flex-col rounded-[10px] border bg-ink-800/60 p-3.5 transition-colors duration-150 hover:border-ink-500',
                    i === best ? 'border-signal/45' : 'border-ink-700',
                  )}
                  style={{ animationDelay: `${i * 40}ms` }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <DecisionBadge d={x.decision} size="sm" />
                    {i === best && <span className="text-[10.5px] font-semibold tracking-wider text-signal uppercase">Recommended</span>}
                  </div>
                  <h4 className="mt-2 text-[13.5px] leading-snug font-semibold">{x.change}</h4>
                  <div className="num mt-1 truncate text-[11.5px] text-fg-muted" title={x.symbol}>
                    {x.side.toUpperCase()} {fmt.int(x.quantity)} × {x.symbol}
                  </div>

                  <div className="mt-3">
                    <div className="flex items-baseline justify-between text-[11px]">
                      <span className="text-fg-faint">Risk</span>
                      <span className="num">
                        <span className="text-fg-faint line-through">{origRisk.toFixed(0)}</span> <span className="text-fg">→ {x.risk_score.toFixed(0)}</span>
                      </span>
                    </div>
                    <div className="relative mt-1 h-1.5 overflow-hidden rounded-full bg-ink-700">
                      <div className="absolute inset-y-0 left-0 rounded-full bg-ink-500" style={{ width: `${Math.min(100, origRisk)}%` }} />
                      <div className="absolute inset-y-0 left-0 rounded-full bg-signal transition-[width] duration-300" style={{ width: `${Math.min(100, x.risk_score)}%` }} />
                    </div>
                  </div>

                  <dl className="num mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-[11.5px]">
                    <dt className="text-fg-faint">Premium</dt>
                    <dd className="text-right">
                      {fmt.usd(x.est_premium_usd)} <span className="text-fg-faint">({x.premium_kept_pct.toFixed(0)}%)</span>
                    </dd>
                    <dt className="text-fg-faint">Slippage</dt>
                    <dd className="text-right">{fmt.n(x.slippage_volpts, 2)} vol</dd>
                    <dt className="text-fg-faint">Post-trade Δ</dt>
                    <dd className="text-right">{fmt.usd(x.post_delta_usd)}</dd>
                  </dl>
                  {x.resolves.length > 0 && (
                    <div className="mt-2.5 flex items-start gap-1.5 text-[11.5px] text-fg-muted">
                      <ShieldCheck size={13} className="mt-px shrink-0 text-signal" /> <span>fixes {x.resolves.join(', ')}</span>
                    </div>
                  )}
                  {x.still_triggered.length > 0 && (
                    <div className="mt-1 flex items-start gap-1.5 text-[11.5px] text-review">
                      <AlertTriangle size={13} className="mt-px shrink-0" /> <span>still: {x.still_triggered.join(', ')}</span>
                    </div>
                  )}
                  <div className="mt-auto flex gap-2 pt-3">
                    <Button size="sm" variant="ghost" onClick={() => onUse(x.symbol, x.quantity)} title="Load into the form and re-run the preflight">
                      Re-check
                    </Button>
                    <Button
                      size="sm"
                      variant={x.decision === 'PASS' ? 'primary' : 'warn'}
                      disabled={x.decision === 'BLOCK'}
                      onClick={() => open(x.order, x.decision, true)}
                      className="flex-1"
                    >
                      <Send size={13} /> Prepare order
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          )}
          <p className="mt-2.5 text-[11px] text-fg-faint">
            {data.evaluated} candidates evaluated · {data.source} data
          </p>
        </>
      ) : null}

      {ticket && (
        <div
          className={cx(
            'reveal mt-4 overflow-hidden rounded-[10px] border bg-ink-900',
            live ? 'border-block/60' : 'border-ink-600',
          )}
          aria-label="Order ticket"
        >
          {live && (
            <div className="flex items-center gap-2 bg-block/15 px-4 py-2 text-[12px] font-semibold text-block">
              <AlertTriangle size={14} /> LIVE ORDERS: pressing Send places a real order on Delta Exchange.
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-ink-600 px-4 py-3">
            <div>
              <div className="label">Order ticket</div>
              <div className="num mt-0.5 text-[12.5px] text-fg">POST /v2/orders</div>
            </div>
            <div className="flex items-center gap-2">
              <DecisionBadge d={ticket.decision} size="sm" />
              {modeBadge}
            </div>
          </div>
          <dl className="num grid grid-cols-2 gap-x-4 gap-y-1.5 px-4 py-3 text-[12px] sm:grid-cols-4">
            {(
              [
                ['Side', ticket.order.side],
                ['Size', ticket.order.size],
                ['Type', ticket.order.order_type],
                ['Limit', ticket.order.limit_price],
              ] as const
            ).map(([k, v]) => (
              <div key={k}>
                <dt className="text-[10.5px] tracking-wider text-fg-faint uppercase">{k}</dt>
                <dd className="mt-0.5 text-fg">{v === undefined || v === null ? '—' : String(v)}</dd>
              </div>
            ))}
          </dl>
          <div className="px-4">
            <div className="label mb-1.5">Exact payload</div>
            <pre className="num max-h-64 overflow-auto rounded-[8px] border border-ink-700 bg-ink-950 p-3 text-[11.5px] leading-relaxed text-fg-muted">
              {JSON.stringify(ticket.order, null, 2)}
            </pre>
          </div>
          <p className="px-4 pt-2 text-[11.5px] text-fg-faint">
            Marketable limit IOC at the worst visible price AEGIS priced, so it cannot fill beyond the liquidity it assessed. AEGIS re-runs the
            preflight on exactly this order before sending.
          </p>
          <div className="mt-3 border-t border-dashed border-ink-600 px-4 py-3">
            {ticket.decision === 'REVIEW' && (
              <label className="mb-3 flex items-start gap-2 text-[12.5px] text-review">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 h-4 w-4 accent-review" />I reviewed the
                warnings and want to send this order
              </label>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant={live ? 'danger' : 'primary'}
                onClick={send}
                loading={sending}
                disabled={ticket.decision === 'BLOCK' || (ticket.decision === 'REVIEW' && !ack)}
              >
                <Send size={14} /> {live ? 'Send LIVE order to Delta' : 'Send (dry run)'}
              </Button>
              <Button variant="ghost" onClick={() => setTicket(null)}>
                Cancel
              </Button>
              {ticket.decision === 'REVIEW' && !ack && <span className="text-[11.5px] text-fg-faint">Tick the acknowledgement to enable Send.</span>}
            </div>
            {result && (
              <div
                role="status"
                className={cx(
                  'fade-in mt-3 flex items-start gap-2 rounded-[8px] border px-3 py-2 text-[12.5px]',
                  result.sent ? 'border-live/40 text-live' : 'border-review/40 text-review',
                )}
              >
                {result.sent ? <CheckCircle2 size={14} className="mt-px shrink-0" /> : <Info size={14} className="mt-px shrink-0" />}
                <span>
                  {result.sent ? `Sent to Delta (audit #${result.order_audit_id}).` : result.message} Decision at send time: {result.decision}.
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </Panel>
  )
}
