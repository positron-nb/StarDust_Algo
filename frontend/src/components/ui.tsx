import { AlertTriangle, CheckCircle2, ChevronDown, Info, Loader2, OctagonX } from 'lucide-react'
import { useId, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from '../lib/cx'
import { DECISION_COLOR, STATE_META } from '../lib/format'

/* ================================================================== layout */

/** Card with a compact header. Long subtitles are clamped to two lines; the full text is in the native title tooltip. */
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
  const long = typeof subtitle === 'string' && subtitle.length > 88
  return (
    <section className={cx('panel fade-in flex min-w-0 flex-col', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-ink-700 px-4 py-2.5">
          <div className="min-w-0 flex-1">
            {title && (
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-fg">
                {title}
              </h3>
            )}
            {subtitle && (
              <p className={cx('mt-0.5 text-[11.5px] leading-snug text-fg-faint', long && 'line-clamp-2')} title={long ? (subtitle as string) : undefined}>
                {subtitle}
              </p>
            )}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={cx('min-w-0 flex-1 p-4', bodyClass)}>{children}</div>
    </section>
  )
}

/** Small ⓘ with an accessible hover/focus tooltip, for jargon and methodology. */
export function InfoTip({ text, align = 'center', size = 13 }: { text: ReactNode; align?: 'center' | 'end'; size?: number }) {
  const id = useId()
  return (
    <span className="tip align-middle">
      <button type="button" aria-describedby={id} aria-label="More information" className="inline-flex text-fg-faint transition-colors hover:text-fg-muted">
        <Info size={size} />
      </button>
      <span role="tooltip" id={id} className="tip-bubble" data-align={align}>
        {text}
      </span>
    </span>
  )
}

/** Inline term with a dotted underline that explains itself on hover/focus. */
export function Term({ children, tip }: { children: ReactNode; tip: ReactNode }) {
  const id = useId()
  return (
    <span className="tip">
      <span tabIndex={0} aria-describedby={id} className="cursor-help underline decoration-ink-500 decoration-dotted underline-offset-[3px]">
        {children}
      </span>
      <span role="tooltip" id={id} className="tip-bubble">
        {tip}
      </span>
    </span>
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
      <div className={cx('mt-1 truncate text-[19px] leading-tight font-semibold', mono && 'num')} style={tone ? { color: tone } : undefined}>
        {value}
      </div>
      {sub && <div className="mt-0.5 truncate text-[11.5px] text-fg-muted">{sub}</div>}
    </div>
  )
}

/** KPI tile: one number, one label, one line of context. */
export function Kpi({ label, value, sub, tone, icon }: { label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: string; icon?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col rounded-lg border border-ink-700 bg-ink-850 px-3.5 py-3">
      <div className="flex items-center gap-1.5 text-[11.5px] text-fg-muted">
        {icon}
        <span className="truncate">{label}</span>
      </div>
      <div className="num mt-1.5 truncate text-[22px] leading-none font-semibold" style={tone ? { color: tone } : undefined}>
        {value}
      </div>
      {sub && <div className="mt-1.5 line-clamp-2 text-[11.5px] leading-snug text-fg-faint">{sub}</div>}
    </div>
  )
}

/* ================================================================== badges */

const DECISION_ICON: Record<string, typeof CheckCircle2> = { PASS: CheckCircle2, REVIEW: AlertTriangle, BLOCK: OctagonX }

/** PASS / REVIEW / BLOCK. Colour + icon + text, so it reads without colour. */
export function DecisionBadge({ d, size = 'md' }: { d: string; size?: 'sm' | 'md' | 'lg' }) {
  const c = DECISION_COLOR[d] ?? '#8b93a7'
  const Icon = DECISION_ICON[d]
  const cls = size === 'lg' ? 'h-9 px-3 text-[15px] gap-2' : size === 'sm' ? 'h-5 px-1.5 text-[10px] gap-1' : 'h-6 px-2 text-[11px] gap-1.5'
  const is = size === 'lg' ? 18 : size === 'sm' ? 11 : 13
  return (
    <span
      className={cx('inline-flex shrink-0 items-center rounded-md font-bold tracking-wider', cls)}
      style={{ color: c, background: `${c}1a`, boxShadow: `inset 0 0 0 1px ${c}4d` }}
    >
      {Icon ? <Icon size={is} strokeWidth={2.4} aria-hidden /> : <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />}
      {d}
    </span>
  )
}

export function StateBadge({ s, size = 'md' }: { s: string; size?: 'sm' | 'md' }) {
  const m = STATE_META[s] ?? { label: s, color: '#8b93a7', short: s }
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-md font-semibold tracking-wide whitespace-nowrap',
        size === 'sm' ? 'h-5 px-1.5 text-[10px]' : 'h-6 px-2 text-[11.5px]',
      )}
      style={{ color: m.color, background: `${m.color}16`, boxShadow: `inset 0 0 0 1px ${m.color}40` }}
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
      className={cx('inline-flex h-[18px] shrink-0 items-center gap-1 rounded px-1.5 text-[10px] font-bold tracking-[0.1em]', className)}
      style={{ color: m.c, boxShadow: `inset 0 0 0 1px ${m.c}59`, background: `${m.c}12` }}
    >
      {s}
    </span>
  )
}

/* ================================================================== controls */

export function Button({
  children,
  variant = 'default',
  size = 'md',
  loading = false,
  className,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'warn'; size?: 'sm' | 'md'; loading?: boolean }) {
  const v = {
    default: 'bg-ink-800 text-fg hover:bg-ink-750 border border-ink-600',
    primary: 'bg-signal text-ink-950 hover:bg-[#7cc0ff] border border-signal font-semibold',
    ghost: 'text-fg-muted hover:text-fg hover:bg-ink-800 border border-transparent',
    danger: 'bg-block/12 text-block hover:bg-block/20 border border-block/40 font-semibold',
    warn: 'bg-review/12 text-review hover:bg-review/20 border border-review/40 font-semibold',
  }[variant]
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-[7px] whitespace-nowrap transition-[background-color,color,border-color,opacity] duration-150 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45',
        size === 'sm' ? 'h-7 px-2.5 text-[12px]' : 'h-9 px-3.5 text-[13px]',
        v,
        className,
      )}
    >
      {loading && <Loader2 size={size === 'sm' ? 12 : 14} className="spin" aria-hidden />}
      {children}
    </button>
  )
}

const FIELD =
  'h-9 w-full rounded-[7px] border border-ink-600 bg-ink-800 px-2.5 text-[13px] text-fg outline-none transition-colors hover:border-ink-500 focus:border-signal focus-visible:outline-none'

export function Select<T extends string | number>({
  value,
  onChange,
  options,
  className,
  label,
  disabled,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string }[]
  className?: string
  label?: string
  disabled?: boolean
}) {
  return (
    <label className={cx('flex min-w-0 flex-col gap-1.5', className)}>
      {label && <span className="label">{label}</span>}
      <span className="relative">
        <select
          value={String(value)}
          disabled={disabled}
          onChange={(e) => {
            const o = options.find((x) => String(x.value) === e.target.value)
            if (o) onChange(o.value)
          }}
          className={cx(FIELD, 'appearance-none pr-8 disabled:opacity-50')}
        >
          {options.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown size={14} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-fg-faint" aria-hidden />
      </span>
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
  invalid,
  hint,
  min,
  inputMode,
  onKeyDown,
}: {
  label?: string
  value: string | number
  onChange: (v: string) => void
  type?: string
  className?: string
  step?: string
  suffix?: string
  invalid?: boolean
  hint?: ReactNode
  min?: number
  inputMode?: 'numeric' | 'decimal' | 'text'
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void
}) {
  return (
    <label className={cx('flex min-w-0 flex-col gap-1.5', className)}>
      {label && <span className="label">{label}</span>}
      <span className="relative">
        <input
          type={type}
          step={step}
          min={min}
          inputMode={inputMode}
          value={value}
          aria-invalid={invalid || undefined}
          onKeyDown={onKeyDown}
          onChange={(e) => onChange(e.target.value)}
          className={cx(FIELD, 'num', suffix && 'pr-12', invalid && 'border-block/70 focus:border-block')}
        />
        {suffix && <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[11px] text-fg-faint">{suffix}</span>}
      </span>
      {hint && <span className={cx('text-[11.5px]', invalid ? 'text-block' : 'text-fg-faint')}>{hint}</span>}
    </label>
  )
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  full,
  ariaLabel,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: ReactNode }[]
  full?: boolean
  ariaLabel?: string
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cx('inline-flex rounded-[8px] border border-ink-600 bg-ink-800 p-0.5', full && 'flex w-full')}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'h-7 rounded-[6px] px-2.5 text-[12px] font-medium transition-colors duration-150',
            full && 'flex-1',
            value === o.value ? 'bg-ink-600 text-fg' : 'text-fg-muted hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Accessible tab strip; content is rendered by the caller for the active id. */
export function Tabs<T extends string>({
  value,
  onChange,
  tabs,
  className,
}: {
  value: T
  onChange: (v: T) => void
  tabs: { id: T; label: ReactNode; badge?: ReactNode }[]
  className?: string
}) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.id === value)
    if (e.key === 'ArrowRight') onChange(tabs[(i + 1) % tabs.length].id)
    if (e.key === 'ArrowLeft') onChange(tabs[(i - 1 + tabs.length) % tabs.length].id)
  }
  return (
    <div role="tablist" onKeyDown={move} className={cx('flex gap-1 overflow-x-auto border-b border-ink-700', className)}>
      {tabs.map((t) => {
        const on = t.id === value
        return (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)}
            className={cx(
              '-mb-px flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 text-[12.5px] font-medium whitespace-nowrap transition-colors duration-150',
              on ? 'border-signal text-fg' : 'border-transparent text-fg-muted hover:text-fg',
            )}
          >
            {t.label}
            {t.badge}
          </button>
        )
      })}
    </div>
  )
}

/** Expand/collapse section with an animated height (CSS grid rows, no measuring). */
export function Collapsible({
  title,
  meta,
  defaultOpen = false,
  children,
}: {
  title: ReactNode
  meta?: ReactNode
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  const id = useId()
  return (
    <div className="border-t border-ink-700 first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-3 py-2.5 text-left text-[12.5px] font-medium text-fg-muted transition-colors hover:text-fg"
      >
        <span className="flex items-center gap-2">{title}</span>
        <span className="flex items-center gap-2 text-fg-faint">
          {meta}
          <ChevronDown size={14} className={cx('transition-transform duration-200', open && 'rotate-180')} />
        </span>
      </button>
      <div id={id} className="collapse-body" data-open={open}>
        <div>
          <div className="pb-3">{children}</div>
        </div>
      </div>
    </div>
  )
}

export function Meter({ value, max = 100, color, height = 6 }: { value: number; max?: number; color?: string; height?: number }) {
  const pct = Math.max(0, Math.min(100, (Math.abs(value) / max) * 100))
  const c = color ?? (pct >= 100 ? '#f0524f' : pct >= 75 ? '#f2b33d' : '#5eb1ff')
  return (
    <div className="w-full overflow-hidden rounded-full bg-ink-700" style={{ height }} role="meter" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${pct}%`, background: c }} />
    </div>
  )
}

/* ================================================================== states */

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('skeleton', className ?? 'h-4 w-full')} aria-hidden />
}

/** Placeholder block while data loads. */
export function LoadingBlock({ rows = 4, height }: { rows?: number; height?: number }) {
  if (height) return <Skeleton className="w-full" />
  return (
    <div className="space-y-2.5" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className={cx('h-3.5', i % 3 === 2 ? 'w-2/3' : 'w-full')} />
      ))}
    </div>
  )
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full min-h-24 flex-col items-center justify-center gap-3 px-4 py-6 text-center text-[12.5px] text-fg-faint">
      <div>{children}</div>
      {action}
    </div>
  )
}

export function ErrorNote({ msg }: { msg: string | null }) {
  if (!msg) return null
  return (
    <div role="alert" className="fade-in mt-3 flex items-start gap-2 rounded-[7px] border border-block/40 bg-block/10 px-3 py-2 text-[12.5px] text-block">
      <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
      {msg}
    </div>
  )
}

export function Kv({ k, v, mono = true }: { k: ReactNode; v: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-ink-700/70 py-1.5 text-[12.5px] last:border-0">
      <span className="text-fg-muted">{k}</span>
      <span className={cx('text-right text-fg', mono && 'num')}>{v}</span>
    </div>
  )
}

export function ScoreRing({ score, label, color, size = 92 }: { score: number; label: string; color: string; size?: number }) {
  const s = size
  const sw = Math.max(5, Math.round(s / 13))
  const r = s / 2 - sw - 2
  const c = 2 * Math.PI * r
  const p = Math.max(0, Math.min(100, score)) / 100
  return (
    <div className="flex flex-col items-center">
      <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} role="img" aria-label={`${label} ${score.toFixed(0)} of 100`}>
        <circle cx={s / 2} cy={s / 2} r={r} fill="none" stroke="#1d2530" strokeWidth={sw} />
        <circle
          cx={s / 2}
          cy={s / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={sw}
          strokeLinecap="round"
          strokeDasharray={`${c * p} ${c}`}
          transform={`rotate(-90 ${s / 2} ${s / 2})`}
          style={{ transition: 'stroke-dasharray .4s ease' }}
        />
        <text x={s / 2} y={s / 2 + s * 0.07} textAnchor="middle" className="num" fill="#e8edf3" fontSize={Math.round(s * 0.22)} fontWeight="600">
          {score.toFixed(0)}
        </text>
      </svg>
      <div className="label mt-0.5 text-center">{label}</div>
    </div>
  )
}
