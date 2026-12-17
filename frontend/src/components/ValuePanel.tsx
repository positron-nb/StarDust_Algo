import { TrendingUp } from 'lucide-react'
import { fmt } from '../lib/format'
import { useApi } from '../lib/store'
import { InfoTip, Kpi, Skeleton } from './ui'

interface Value {
  preflights: number
  pass: number
  review: number
  block: number
  alternatives_offered: number
  orders_prepared: number
  orders_from_alternative: number
  premium_from_alternatives_usd: number
  orders_sent_live: number
  orders_dry_run: number
  blocked_orders_refused: number
  share_blocked_or_review_pct: number
}

/** Session ledger of what AEGIS changed about order flow: numbers produced by this running prototype. */
export default function ValuePanel({ version }: { version: number }) {
  const { data: v } = useApi<Value>('/value', [version])
  return (
    <section aria-label="Value for Delta" className="fade-in">
      <div className="mb-2 flex items-center gap-1.5 px-0.5">
        <TrendingUp size={13} className="text-fg-muted" />
        <h2 className="text-[12.5px] font-semibold text-fg-muted">Value for Delta · this session</h2>
        <InfoTip text="Counted by this running prototype. Without AEGIS a blocked or risky trade is usually abandoned (lost volume) or placed blind (blow-ups hurt retention). AEGIS turns it into a safer order that still reaches Delta's book." />
      </div>
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
        {!v ? (
          Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[86px] rounded-lg" />)
        ) : (
          <>
            <Kpi label="Preflights run" value={fmt.int(v.preflights)} sub={`${fmt.int(v.pass)} pass · ${fmt.int(v.review)} review · ${fmt.int(v.block)} block`} />
            <Kpi label="Risky trades caught" value={fmt.pct(v.share_blocked_or_review_pct, 0)} sub="needed review or were blocked" />
            <Kpi label="Safer alternatives offered" value={fmt.int(v.alternatives_offered)} sub="instead of a dead-end 'no'" />
            <Kpi label="Saved via alternative" value={fmt.int(v.orders_from_alternative)} sub={`${fmt.usd(v.premium_from_alternatives_usd)} premium kept`} />
            <Kpi label="Orders prepared" value={fmt.int(v.orders_prepared)} sub={`${fmt.int(v.orders_sent_live)} live · ${fmt.int(v.orders_dry_run)} dry run`} />
            <Kpi label="Dangerous orders refused" value={fmt.int(v.blocked_orders_refused)} sub="BLOCK never reaches the exchange" />
          </>
        )}
      </div>
    </section>
  )
}
