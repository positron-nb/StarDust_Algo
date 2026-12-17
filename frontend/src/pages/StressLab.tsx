import { cx } from '../lib/cx'
import { FlaskConical, RotateCcw, Wallet } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button, Empty, ErrorNote, Input, LoadingBlock, Meter, Panel, Segmented, Select, SourceBadge, Stat } from '../components/ui'
import { api } from '../lib/api'
import { fmt } from '../lib/format'
import { useApi, useStore } from '../lib/store'

interface Line {
  symbol: string
  quantity: number
  underlying_units: number
  delta: number
  gamma: number
  vega: number
  theta: number
  mark: number | null
  iv: number | null
}
interface Portfolio {
  label: string
  source?: string
  positions: { symbol: string; quantity: number }[]
  exposure: { spot: number; delta: number; delta_usd: number; gamma: number; gamma_usd_1pct: number; vega: number; theta: number; lines: Line[]; limitations: string[] }
  stress_worst_usd: number
  limits: Record<string, { value: number; limit: number }>
}
interface Cell {
  ds_pct: number
  div_pts: number
  pnl_greek_approx: number
  pnl_full_reval: number | null
  approx_error: number | null
}
interface Grid {
  method: string
  exposure: Portfolio['exposure']
  cells: Cell[]
  worst: Cell
  time_decay: { dt_days: number; pnl: number }[]
}
interface StressRes {
  source: string
  pre: Grid
  post: Grid | null
}

function pnlColor(v: number, scale: number) {
  const t = Math.max(-1, Math.min(1, v / scale))
  return t >= 0 ? `rgba(63,184,160,${0.08 + 0.42 * t})` : `rgba(240,82,79,${0.08 + 0.5 * -t})`
}

function GridTable({ g, scale, view }: { g: Grid; scale: number; view: 'approx' | 'full' | 'error' }) {
  const spots = [...new Set(g.cells.map((c) => c.ds_pct))].sort((a, b) => a - b)
  const ivs = [...new Set(g.cells.map((c) => c.div_pts))].sort((a, b) => b - a)
  const get = (s: number, v: number) => g.cells.find((c) => c.ds_pct === s && c.div_pts === v)!
  return (
    <div className="overflow-x-auto pb-1">
    <div className="grid min-w-[620px] gap-[3px]" style={{ gridTemplateColumns: `78px repeat(${spots.length}, minmax(0,1fr))` }}>
      <div className="label self-end pb-1">IV ↓ / spot →</div>
      {spots.map((s) => (
        <div key={s} className="num pb-1 text-center text-[11px] text-fg-muted">
          {fmt.signed(s, 0)}%
        </div>
      ))}
      {ivs.map((v) => [
        <div key={`l${v}`} className="num flex items-center text-[11px] text-fg-muted">
          {fmt.signed(v, 0)} vol pts
        </div>,
        ...spots.map((s) => {
          const c = get(s, v)
          const val = view === 'approx' ? c.pnl_greek_approx : view === 'full' ? c.pnl_full_reval : c.approx_error
          const worst = c === g.worst
          return (
            <div
              key={`${s}${v}`}
              title={`Greek approx ${fmt.usd(c.pnl_greek_approx)} · full BS reval ${fmt.usd(c.pnl_full_reval)} · error ${fmt.usd(c.approx_error)}`}
              className={cx('num flex h-10 min-w-[64px] items-center justify-center rounded-[5px] text-[12px] font-medium text-fg transition-transform duration-150 hover:scale-[1.04]', worst && 'ring-2 ring-block ring-offset-1 ring-offset-ink-850')}
              style={{ background: val === null ? '#151b22' : pnlColor(val, view === 'error' ? scale / 5 : scale) }}
            >
              {fmt.usd(val)}
            </div>
          )
        }),
      ])}
    </div>
    </div>
  )
}

export default function StressLab() {
  const { status, underlying, selectedSymbol, toast } = useStore()
  const pf = useApi<Portfolio>(`/portfolio/${underlying}`, [status!.version, underlying])
  const chain = useApi<{ quotes: { symbol: string }[] }>(`/market/${underlying}/chain`, [underlying])
  const [sym, setSym] = useState<string>('')
  const [side, setSide] = useState<'buy' | 'sell'>('sell')
  const [qty, setQty] = useState('1500')
  const [dt, setDt] = useState('0')
  const [view, setView] = useState<'approx' | 'full' | 'error'>('approx')
  const [which, setWhich] = useState<'pre' | 'post'>('post')
  const [res, setRes] = useState<StressRes | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    if (selectedSymbol && selectedSymbol.includes(`-${underlying}-`)) setSym(selectedSymbol)
    else if (chain.data && !chain.data.quotes.some((q) => q.symbol === sym)) setSym(chain.data.quotes[Math.floor(chain.data.quotes.length / 3)]?.symbol ?? '')
  }, [chain.data, selectedSymbol, underlying, sym])

  const run = async () => {
    try {
      setErr(null)
      const r = await api.post<StressRes>('/stress', {
        underlying,
        symbol: sym || null,
        side: sym ? side : null,
        quantity: sym ? Number(qty) : null,
        dt_days: Number(dt),
      })
      setRes(r)
    } catch (e) {
      setErr((e as Error).message)
    }
  }
  useEffect(() => {
    if (sym) run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sym, side, qty, dt, status!.version, underlying])

  const p = pf.data
  const g = res ? (which === 'post' && res.post ? res.post : res.pre) : null
  const scale = g ? Math.max(...g.cells.map((c) => Math.abs(c.pnl_greek_approx)), 1) : 1
  const LIM_LABEL: Record<string, string> = {
    delta_usd: 'Net delta (USD)',
    vega: 'Net vega (USD / vol pt)',
    gamma_usd_1pct: 'Gamma P&L for 1% move (USD)',
    stress_loss_usd: 'Worst stress-cell loss (USD)',
  }

  const real = p?.source === 'account'
  const loadReal = () =>
    api
      .post(`/account/${underlying}/load-positions`)
      .then(() => {
        pf.reload()
        toast('Loaded real positions from your Delta account', 'ok')
      })
      .catch((e) => toast((e as Error).message, 'error'))

  return (
    <div className="grid grid-cols-12 gap-4">
      {(pf.error || err) && (
        <div className="col-span-12">
          <ErrorNote msg={pf.error || err} />
        </div>
      )}
      {p && (
        <div
          role="status"
          className={cx(
            'fade-in col-span-12 flex flex-wrap items-center gap-3 rounded-[10px] border px-4 py-3',
            real ? 'border-live/45 bg-live/[0.06]' : 'border-sim/45 bg-sim/[0.07]',
          )}
        >
          {real ? <Wallet size={18} className="text-live" /> : <FlaskConical size={18} className="text-sim" />}
          <div className="min-w-0 flex-1">
            <div className={cx('text-[13.5px] font-bold tracking-[0.06em]', real ? 'text-live' : 'text-sim')}>
              {real ? 'REAL ACCOUNT POSITIONS' : 'SIMULATED MOCK PORTFOLIO'}
            </div>
            <div className="text-[12px] text-fg-muted">
              {real
                ? `Your ${underlying} option positions, read from your Delta account with your API key (read-only). Preflight and stress use this book.`
                : 'Not your positions: a labelled mock book (short ~25Δ 2-day strangle + long ~28-day straddle). Preflight and stress use this book until you load yours.'}
            </div>
          </div>
          {real ? (
            <Button size="sm" variant="ghost" onClick={() => api.post(`/portfolio/${underlying}/reset`).then(() => { pf.reload(); toast('Switched back to the mock portfolio', 'ok') })}>
              <RotateCcw size={13} /> Use mock book
            </Button>
          ) : (
            <Button size="sm" onClick={loadReal} title="Read your real option positions from your Delta account (needs DELTA_API_KEY on the server)">
              <Wallet size={13} /> Load my Delta positions
            </Button>
          )}
        </div>
      )}
      <Panel
        className="col-span-12 xl:col-span-7"
        title={
          <span className="flex items-center gap-2">
            Portfolio exposure{' '}
            {real ? (
              <span className="inline-flex h-[18px] items-center rounded px-1.5 text-[10px] font-bold tracking-[0.1em] text-live ring-1 ring-live/40">ACCOUNT</span>
            ) : (
              <SourceBadge s="SIMULATED" />
            )}
          </span>
        }
        subtitle={real ? 'Real positions from your Delta account (read-only)' : 'Mock book - not your positions'}
        actions={
          !real && (
            <Button size="sm" variant="ghost" onClick={() => api.post(`/portfolio/${underlying}/reset`).then(() => { pf.reload(); toast('Mock portfolio reset', 'ok') })}>
              <RotateCcw size={13} /> Reset mock
            </Button>
          )
        }
        bodyClass="p-0"
      >
        {p ? (
          <>
            <div className="grid grid-cols-2 gap-4 border-b border-ink-700/70 p-4 md:grid-cols-5">
              <Stat label="Δ (underlying)" value={fmt.n(p.exposure.delta, 3)} sub={fmt.usd(p.exposure.delta_usd)} />
              <Stat label="Γ $ / 1% move" value={fmt.usd(p.exposure.gamma_usd_1pct)} sub={`Γ ${fmt.sci(p.exposure.gamma)}`} />
              <Stat label="Vega" value={fmt.usd(p.exposure.vega)} sub="per vol pt" />
              <Stat label="Theta" value={fmt.usd(p.exposure.theta)} sub="per day" />
              <Stat label="Worst stress cell" value={fmt.usd(p.stress_worst_usd)} tone={p.stress_worst_usd < p.limits.stress_loss_usd.limit ? '#f0524f' : undefined} />
            </div>
            <table className="data">
              <thead>
                <tr>
                  <th>Contract</th>
                  <th>Qty</th>
                  <th>Units</th>
                  <th>Mark</th>
                  <th>IV</th>
                  <th>Δ</th>
                  <th>Γ</th>
                  <th>Vega</th>
                  <th>Θ/day</th>
                </tr>
              </thead>
              <tbody>
                {p.exposure.lines.map((l) => (
                  <tr key={l.symbol}>
                    <td className="num whitespace-nowrap">{l.symbol}</td>
                    <td className="num">{fmt.int(l.quantity)}</td>
                    <td className="num">{fmt.n(l.underlying_units, 2)}</td>
                    <td className="num">{fmt.n(l.mark, 1)}</td>
                    <td className="num">{fmt.iv(l.iv)}</td>
                    <td className="num">{fmt.n(l.delta, 3)}</td>
                    <td className="num">{fmt.sci(l.gamma)}</td>
                    <td className="num">{fmt.n(l.vega, 1)}</td>
                    <td className="num">{fmt.n(l.theta, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {p.exposure.limitations.length > 0 && <div className="px-4 py-2 text-[11.5px] text-review">{p.exposure.limitations.join(' · ')}</div>}
          </>
        ) : (
          <div className="p-4">
            <LoadingBlock rows={5} />
          </div>
        )}
      </Panel>

      <Panel className="col-span-12 xl:col-span-5" title="Configured exposure limits" subtitle="Current utilisation (pre-trade). Limits are editable in Audit & Settings; every change is audited.">
        {p && (
          <div className="space-y-4">
            {Object.entries(p.limits).map(([k, l]) => {
              const u = Math.abs(l.value) / Math.abs(l.limit)
              return (
                <div key={k}>
                  <div className="flex items-baseline justify-between text-[12.5px]">
                    <span className="text-fg-muted">{LIM_LABEL[k] ?? k}</span>
                    <span className="num">
                      {fmt.usd(l.value)} <span className="text-fg-faint">/ {fmt.usd(Math.abs(l.limit))}</span>
                    </span>
                  </div>
                  <div className="mt-1.5">
                    <Meter value={u * 100} />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Panel>

      <Panel
        className="col-span-12"
        title="Stress scenarios"
        subtitle="Greek approximation vs. full Black-Scholes reprice. dP ≈ Δ·dS + ½·Γ·dS² + Vega·dIV + Θ·dt  (dS in USD, dIV in vol points, dt in days; Delta API Greeks per 1 unit of underlying × contracts × contract value). An approximation - hover a cell to compare with full Black-Scholes repricing. Not an exchange margin calculation."
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <Select value={sym} onChange={setSym} options={(chain.data?.quotes ?? []).map((q) => ({ value: q.symbol, label: q.symbol }))} label="Proposed contract" />
            <Select value={side} onChange={setSide} options={[{ value: 'sell', label: 'Sell' }, { value: 'buy', label: 'Buy' }]} label="Side" />
            <Input value={qty} onChange={setQty} type="number" label="Contracts" className="w-24" />
            <Select value={dt} onChange={setDt} options={['0', '1', '3', '7'].map((x) => ({ value: x, label: `${x}d` }))} label="Time decay" />
          </div>
        }
      >
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <Segmented value={which} onChange={setWhich} options={[{ value: 'pre', label: 'Existing book' }, { value: 'post', label: 'With proposed trade' }]} />
          <Segmented
            value={view}
            onChange={setView}
            options={[
              { value: 'approx', label: 'Greek approximation' },
              { value: 'full', label: 'Full BS reprice' },
              { value: 'error', label: 'Approx. error' },
            ]}
          />
          {res && (
            <span className="text-[12px] text-fg-muted">
              Worst cell: <b className="num text-block">{fmt.usd(g?.worst.pnl_greek_approx)}</b> at {fmt.signed(g?.worst.ds_pct, 0)}% spot /{' '}
              {fmt.signed(g?.worst.div_pts, 0)} vol pts
              {res.post && (
                <>
                  {' '}
                  · incremental vs existing book:{' '}
                  <b className="num">{fmt.usd((res.post.worst.pnl_greek_approx ?? 0) - (res.pre.worst.pnl_greek_approx ?? 0))}</b>
                </>
              )}
            </span>
          )}
        </div>
        {g ? <GridTable g={g} scale={scale} view={view} /> : <Empty>Select a contract to run the stress grid</Empty>}
        {g && (
          <div className="mt-4 flex flex-wrap gap-6 border-t border-ink-700/70 pt-3 text-[12px] text-fg-muted">
            {g.time_decay.map((t) => (
              <span key={t.dt_days}>
                Theta only, {t.dt_days}d: <b className="num text-fg">{fmt.usd(t.pnl)}</b>
              </span>
            ))}
          </div>
        )}
      </Panel>
    </div>
  )
}
