import { Lightbulb, Send, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type Assessment } from '../lib/api'
import { cx } from '../lib/cx'
import { fmt } from '../lib/format'
import { useStore } from '../lib/store'
import { Button, DecisionBadge, Panel } from './ui'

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

  const modeBadge = acct && (
    <span
      className={cx(
        'rounded px-1.5 py-[1px] text-[10px] font-bold tracking-[0.1em]',
        acct.order_mode === 'live' ? 'bg-block/15 text-block' : 'bg-review/15 text-review',
      )}
      title={acct.configured ? 'Delta API key configured on the server' : 'No API key configured: orders are rehearsed only'}
    >
      {acct.order_mode === 'live' ? 'LIVE ORDERS' : 'DRY RUN'} · {acct.configured ? 'KEY OK' : 'NO KEY'}
    </span>
  )

  return (
    <Panel
      className="col-span-12"
      title={
        <span className="flex items-center gap-2">
          <Lightbulb size={15} className="text-review" /> Safer alternatives &amp; order ticket {modeBadge}
        </span>
      }
      subtitle="AEGIS searches nearby strikes, expiries and sizes and rates each with the SAME policy. Orders go to Delta's /v2/orders only after a fresh preflight; BLOCK is always refused."
      actions={
        a.decision !== 'BLOCK' && (
          <Button size="sm" variant={a.decision === 'PASS' ? 'primary' : 'warn'} onClick={() => open(data?.original.order ?? null, a.decision, false)} disabled={a.decision !== 'PASS' && !data}>
            <Send size={13} /> Order this trade
          </Button>
        )
      }
    >
      {a.decision === 'PASS' ? (
        <p className="text-[12.5px] text-fg-muted">
          This trade passes the policy, so no alternative is needed. Use <b>Order this trade</b> to prepare the Delta order.
        </p>
      ) : loading ? (
        <p className="text-[12.5px] text-fg-muted">Evaluating nearby strikes, expiries and sizes…</p>
      ) : data ? (
        <>
          <p className={cx('mb-3 text-[13px]', data.alternatives[0]?.decision === 'PASS' ? 'text-pass' : 'text-review')}>{data.note}</p>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            {data.alternatives.map((x) => (
              <div key={`${x.symbol}-${x.quantity}`} className="rounded-xl border border-ink-600/70 bg-ink-800 p-3.5">
                <div className="flex items-center justify-between">
                  <DecisionBadge d={x.decision} size="sm" />
                  <span className="num text-[12px] text-fg-muted">risk {x.risk_score.toFixed(0)} (was {data.original.risk_score.toFixed(0)})</span>
                </div>
                <div className="mt-2 text-[13.5px] font-semibold">{x.change}</div>
                <div className="num mt-1 text-[12px] text-fg-muted">
                  {x.side.toUpperCase()} {fmt.int(x.quantity)} × {x.symbol}
                </div>
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]">
                  <span className="text-fg-faint">Premium</span>
                  <span className="num text-right">
                    {fmt.usd(x.est_premium_usd)} <span className="text-fg-faint">({x.premium_kept_pct.toFixed(0)}%)</span>
                  </span>
                  <span className="text-fg-faint">Slippage</span>
                  <span className="num text-right">{fmt.n(x.slippage_volpts, 2)} vol</span>
                  <span className="text-fg-faint">Post-trade Δ</span>
                  <span className="num text-right">{fmt.usd(x.post_delta_usd)}</span>
                </div>
                {x.resolves.length > 0 && (
                  <div className="mt-2 flex items-start gap-1.5 text-[11.5px] text-pass">
                    <ShieldCheck size={13} className="mt-0.5 shrink-0" /> fixes: {x.resolves.join(', ')}
                  </div>
                )}
                {x.still_triggered.length > 0 && <div className="mt-1 text-[11.5px] text-review">still: {x.still_triggered.join(', ')}</div>}
                <div className="mt-3 flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => onUse(x.symbol, x.quantity)}>
                    Use this
                  </Button>
                  <Button size="sm" variant={x.decision === 'PASS' ? 'primary' : 'warn'} onClick={() => open(x.order, x.decision, true)}>
                    <Send size={13} /> One-click order
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-fg-faint">{data.evaluated} candidates evaluated · {data.source} data</p>
        </>
      ) : null}

      {ticket && (
        <div className="mt-4 rounded-xl border border-signal/40 bg-ink-900 p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[13px] font-semibold">Order ticket → POST /v2/orders</span>
            {modeBadge}
          </div>
          <pre className="num overflow-auto rounded-lg bg-ink-950 p-3 text-[11.5px] text-fg-muted">{JSON.stringify(ticket.order, null, 2)}</pre>
          <p className="mt-2 text-[11.5px] text-fg-faint">
            Marketable limit IOC at the worst visible price AEGIS priced, so it cannot fill beyond the liquidity it assessed. AEGIS re-runs the
            preflight on exactly this order before sending.
          </p>
          {ticket.decision === 'REVIEW' && (
            <label className="mt-2 flex items-center gap-2 text-[12.5px] text-review">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="accent-review" />I reviewed the warnings and want to send this order
            </label>
          )}
          <div className="mt-3 flex gap-2">
            <Button variant="primary" onClick={send} disabled={sending || (ticket.decision === 'REVIEW' && !ack)}>
              <Send size={14} /> {acct?.order_mode === 'live' ? 'Send order to Delta' : 'Send (dry run)'}
            </Button>
            <Button variant="ghost" onClick={() => setTicket(null)}>
              Cancel
            </Button>
          </div>
          {result && (
            <div className={cx('mt-3 rounded-lg border px-3 py-2 text-[12.5px]', result.sent ? 'border-pass/40 text-pass' : 'border-review/40 text-review')}>
              {result.sent ? `Sent to Delta (audit #${result.order_audit_id}).` : result.message} Decision at send time: {result.decision}.
            </div>
          )}
        </div>
      )}
    </Panel>
  )
}
