import { TrendingUp } from 'lucide-react'
import { fmt } from '../lib/format'
import { useApi } from '../lib/store'
import { Panel, Stat } from './ui'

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
  if (!v) return null
  return (
    <Panel
      className="col-span-12"
      title={
        <span className="flex items-center gap-2">
          <TrendingUp size={15} className="text-pass" /> Value for Delta, live from this session
        </span>
      }
      subtitle="Without AEGIS a blocked or risky trade is usually abandoned (lost volume) or placed blind (trader blow-ups hurt retention). AEGIS turns it into a safer order that still reaches Delta's book."
      bodyClass="grid grid-cols-2 gap-5 md:grid-cols-3 xl:grid-cols-6"
    >
      <Stat label="Preflights run" value={fmt.int(v.preflights)} sub={`${fmt.int(v.pass)} pass · ${fmt.int(v.review)} review · ${fmt.int(v.block)} block`} />
      <Stat label="Risky trades caught" value={fmt.pct(v.share_blocked_or_review_pct, 0)} sub="of preflights needed review or were blocked" tone="#f2b33d" />
      <Stat label="Safer alternatives offered" value={fmt.int(v.alternatives_offered)} sub="instead of a dead-end 'no'" />
      <Stat label="Orders saved via alternative" value={fmt.int(v.orders_from_alternative)} sub={`${fmt.usd(v.premium_from_alternatives_usd)} premium kept on Delta`} tone="#2fbf71" />
      <Stat label="Orders prepared for Delta" value={fmt.int(v.orders_prepared)} sub={`${fmt.int(v.orders_sent_live)} live · ${fmt.int(v.orders_dry_run)} dry run`} />
      <Stat label="Dangerous orders refused" value={fmt.int(v.blocked_orders_refused)} sub="BLOCK never reaches the exchange" tone="#f0524f" />
    </Panel>
  )
}
