import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cx } from '../lib/cx'
import { DECISION_COLOR, STATE_META } from '../lib/format'


export function Panel({
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClass,
}: {
  title?: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  bodyClass?: string
}) {
  return (
    <section className={cx('panel fade-in flex min-w-0 flex-col', className)}>
      {(title || actions) && (
        <header className="flex items-start justify-between gap-3 border-b border-ink-700/70 px-4 py-3">
          <div className="min-w-0">
            {title && <h3 className="text-[13px] font-semibold tracking-tight text-fg">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-[11.5px] leading-snug text-fg-faint">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={cx('min-w-0 flex-1 p-4', bodyClass)}>{children}</div>
    </section>
  )
}

export function Stat({
  label,
  value,
  sub,
  tone,
  mono = true,
}: {
  label: ReactNode
  value: ReactNode
  sub?: ReactNode
  tone?: string
  mono?: boolean
}) {
  return (
    <div className="min-w-0">
      <div className="label">{label}</div>
      <div className={cx('mt-1 truncate text-[20px] font-semibold leading-tight', mono && 'num')} style={tone ? { color: tone } : undefined}>
        {value}
      </div>
      {sub && <div className="mt-0.5 truncate text-[11.5px] text-fg-muted">{sub}</div>}
    </div>
  )
}

export function DecisionBadge({ d, size = 'md' }: { d: string; size?: 'sm' | 'md' | 'lg' }) {
  const c = DECISION_COLOR[d] ?? '#8b93a7'
  const cls = size === 'lg' ? 'px-3.5 py-1.5 text-[15px]' : size === 'sm' ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
  return (
    <span
      className={cx('inline-flex items-center gap-1.5 rounded-md font-bold tracking-wider', cls)}
      style={{ color: c, background: `${c}1f`, boxShadow: `inset 0 0 0 1px ${c}55` }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />
      {d}
    </span>
  )
}

export function StateBadge({ s, size = 'md' }: { s: string; size?: 'sm' | 'md' }) {
  const m = STATE_META[s] ?? { label: s, color: '#8b93a7', short: s }
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md font-semibold tracking-wide',
        size === 'sm' ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-[11.5px]',
      )}
      style={{ color: m.color, background: `${m.color}18`, boxShadow: `inset 0 0 0 1px ${m.color}44` }}
    >
      <span className={cx('h-1.5 w-1.5 rounded-full', s !== 'CALM' && 'pulse-dot')} style={{ background: m.color }} />
      {size === 'sm' ? m.short : m.label}
    </span>
  )
}

const SRC: Record<string, { c: string; t: string }> = {
  SIMULATED: { c: '#e8a33c', t: 'Seeded simulator calibrated to a real Delta snapshot - not live market data' },
  LIVE: { c: '#34d399', t: 'Read-only public Delta Exchange India market data' },
  HISTORICAL: { c: '#6fa8ff', t: 'Real data captured from Delta public APIs' },
}
export function SourceBadge({ s, className }: { s: string; className?: string }) {
  const m = SRC[s] ?? { c: '#8b93a7', t: s }
  return (
    <span
      title={m.t}
      className={cx('inline-flex items-center gap-1 rounded px-1.5 py-[1px] text-[10px] font-bold tracking-[0.1em]', className)}
      style={{ color: m.c, boxShadow: `inset 0 0 0 1px ${m.c}66`, background: `${m.c}12` }}
    >
      {s}
    </span>
  )
}

export function Button({
  children,
  variant = 'default',
  size = 'md',
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'warn'; size?: 'sm' | 'md' }) {
  const v = {
    default: 'bg-ink-750 text-fg hover:bg-ink-700 border border-ink-600/70',
    primary: 'bg-signal text-ink-950 hover:brightness-110 border border-signal font-semibold',
    ghost: 'text-fg-muted hover:text-fg hover:bg-ink-750 border border-transparent',
    danger: 'bg-block/15 text-block hover:bg-block/25 border border-block/40 font-semibold',
    warn: 'bg-review/15 text-review hover:bg-review/25 border border-review/40 font-semibold',
  }[variant]
  return (
    <button
      {...rest}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        size === 'sm' ? 'h-7 px-2.5 text-[12px]' : 'h-8.5 px-3.5 text-[13px]',
        v,
        className,
      )}
    >
      {children}
    </button>
  )
}

export function Select<T extends string | number>({
  value,
  onChange,
  options,
  className,
  label,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string }[]
  className?: string
  label?: string
}) {
  return (
    <label className={cx('flex flex-col gap-1', className)}>
      {label && <span className="label">{label}</span>}
      <select
        value={String(value)}
        onChange={(e) => {
          const o = options.find((x) => String(x.value) === e.target.value)
          if (o) onChange(o.value)
        }}
        className="h-8.5 rounded-lg border border-ink-600/70 bg-ink-800 px-2.5 text-[13px] text-fg outline-none focus:border-signal"
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export function Input({
  label,
  value,
  onChange,
  type = 'text',
  className,
  step,
  suffix,
}: {
  label?: string
  value: string | number
  onChange: (v: string) => void
  type?: string
  className?: string
  step?: string
  suffix?: string
}) {
  return (
    <label className={cx('flex flex-col gap-1', className)}>
      {label && <span className="label">{label}</span>}
      <div className="relative">
        <input
          type={type}
          step={step}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="num h-8.5 w-full rounded-lg border border-ink-600/70 bg-ink-800 px-2.5 text-[13px] text-fg outline-none focus:border-signal"
        />
        {suffix && <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[11px] text-fg-faint">{suffix}</span>}
      </div>
    </label>
  )
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: ReactNode }[]
}) {
  return (
    <div className="inline-flex rounded-lg border border-ink-600/70 bg-ink-800 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'h-7 rounded-md px-2.5 text-[12px] font-medium transition-colors',
            value === o.value ? 'bg-ink-600 text-fg shadow-sm' : 'text-fg-muted hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Meter({ value, max = 100, color, height = 6 }: { value: number; max?: number; color?: string; height?: number }) {
  const pct = Math.max(0, Math.min(100, (Math.abs(value) / max) * 100))
  const c = color ?? (pct >= 100 ? '#f0524f' : pct >= 75 ? '#f2b33d' : '#5eb1ff')
  return (
    <div className="w-full overflow-hidden rounded-full bg-ink-700" style={{ height }}>
      <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, background: c }} />
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-24 items-center justify-center text-[12.5px] text-fg-faint">{children}</div>
}

export function ErrorNote({ msg }: { msg: string | null }) {
  if (!msg) return null
  return <div className="rounded-lg border border-block/40 bg-block/10 px-3 py-2 text-[12.5px] text-block">{msg}</div>
}

export function Kv({ k, v, mono = true }: { k: ReactNode; v: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-ink-750 py-1.5 text-[12.5px] last:border-0">
      <span className="text-fg-muted">{k}</span>
      <span className={cx('text-right text-fg', mono && 'num')}>{v}</span>
    </div>
  )
}

export function ScoreRing({ score, label, color }: { score: number; label: string; color: string }) {
  const r = 34
  const c = 2 * Math.PI * r
  const p = Math.max(0, Math.min(100, score)) / 100
  return (
    <div className="flex flex-col items-center">
      <svg width="92" height="92" viewBox="0 0 92 92" role="img" aria-label={`${label} ${score.toFixed(0)} of 100`}>
        <circle cx="46" cy="46" r={r} fill="none" stroke="#1f2833" strokeWidth="7" />
        <circle
          cx="46"
          cy="46"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={`${c * p} ${c}`}
          transform="rotate(-90 46 46)"
          style={{ transition: 'stroke-dasharray .6s ease' }}
        />
        <text x="46" y="50" textAnchor="middle" className="num" fill="#e6ebf1" fontSize="20" fontWeight="600">
          {score.toFixed(0)}
        </text>
      </svg>
      <div className="label -mt-1">{label}</div>
    </div>
  )
}
