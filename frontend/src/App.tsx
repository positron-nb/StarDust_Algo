import { cx } from './lib/cx'
import {
  Activity,
  AlertTriangle,
  BookOpenCheck,
  CheckCircle2,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Droplets,
  FlaskConical,
  Gauge,
  Info,
  Layers,
  Menu,
  OctagonPause,
  Pause,
  Play,
  Radio,
  ShieldCheck,
  SkipForward,
  X,
  Zap,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Segmented, SourceBadge, StateBadge } from './components/ui'
import { api, type Status } from './lib/api'
import { fmt } from './lib/format'
import { useStore, type Page } from './lib/store'
import AuditPage from './pages/Audit'
import CommandCenter from './pages/CommandCenter'
import LiquidityPage from './pages/Liquidity'
import PreflightPage from './pages/Preflight'
import ReplayPage from './pages/Replay'
import StressLab from './pages/StressLab'
import SurfacePage from './pages/Surface'

const NAV: { id: Page; label: string; icon: typeof Gauge; hint: string; group: 'Trade' | 'Market' | 'Evidence' }[] = [
  { id: 'command', label: 'Command Center', icon: Gauge, hint: 'Market state & decisions', group: 'Trade' },
  { id: 'preflight', label: 'Trade Preflight', icon: ShieldCheck, hint: 'PASS · REVIEW · BLOCK', group: 'Trade' },
  { id: 'surface', label: 'Surface Intelligence', icon: Layers, hint: 'IV surface & chain', group: 'Market' },
  { id: 'liquidity', label: 'Liquidity', icon: Droplets, hint: 'Spreads, depth, fills', group: 'Market' },
  { id: 'stress', label: 'Stress Lab', icon: Activity, hint: 'Greeks & scenarios', group: 'Market' },
  { id: 'replay', label: 'Replay & Validation', icon: FlaskConical, hint: 'Scenarios & evidence', group: 'Evidence' },
  { id: 'audit', label: 'Audit & Settings', icon: BookOpenCheck, hint: 'Reproducible decisions', group: 'Evidence' },
]

const DISCLAIMER =
  'Decision support only. Orders are sent only when a human clicks Send on a fresh PASS or acknowledged REVIEW preflight (dry run by default); BLOCK is never sent. Risk scores are indicators, not probabilities of loss. A human operator retains control.'

function Logo({ compact }: { compact: boolean }) {
  return (
    <div className={cx('flex h-14 shrink-0 items-center gap-2.5', compact ? 'justify-center px-0' : 'px-4')}>
      <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden className="shrink-0">
        <path d="M16 3.5l10 3.9v7.4c0 6.1-4.2 10.9-10 12.9-5.8-2-10-6.8-10-12.9V7.4z" fill="#5eb1ff14" stroke="#5eb1ff" strokeWidth="1.8" />
        <path d="M10.5 16.5h3l1.8-4 2.6 8 1.8-4h2.8" fill="none" stroke="#e8edf3" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {!compact && (
        <div className="leading-none whitespace-nowrap">
          <div className="text-[14px] font-bold tracking-[0.18em] text-fg">AEGIS</div>
          <div className="mt-1 text-[9.5px] font-medium tracking-[0.1em] text-fg-faint">OPTIONS RISK INTELLIGENCE</div>
        </div>
      )}
    </div>
  )
}

function NavList({ compact, onNavigate }: { compact: boolean; onNavigate?: () => void }) {
  const { page, go } = useStore()
  return (
    <nav className="flex flex-col gap-0.5 px-2" aria-label="Main">
      {NAV.map((n, i) => {
        const active = page === n.id
        const header = i === 0 || NAV[i - 1].group !== n.group
        return (
          <div key={n.id}>
            {header &&
              (compact ? (
                <div className="mx-2 my-2 h-px bg-ink-700" />
              ) : (
                <div className="label px-2.5 pt-3 pb-1.5 text-[10px]">{n.group}</div>
              ))}
            <button
              onClick={() => {
                go(n.id)
                onNavigate?.()
              }}
              aria-current={active ? 'page' : undefined}
              title={compact ? `${n.label} - ${n.hint}` : undefined}
              className={cx(
                'group relative flex w-full items-center gap-3 rounded-[7px] text-left transition-colors duration-150',
                compact ? 'h-10 justify-center' : 'h-10 px-2.5',
                active ? 'bg-ink-750 text-fg' : 'text-fg-muted hover:bg-ink-800 hover:text-fg',
              )}
            >
              {active && <span className="absolute top-2 bottom-2 left-0 w-[2px] rounded-full bg-signal" aria-hidden />}
              <n.icon size={16} className={cx('shrink-0', active ? 'text-signal' : 'text-fg-faint group-hover:text-fg-muted')} />
              {!compact && (
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium">{n.label}</span>
                  <span className="block truncate text-[10.5px] text-fg-faint">{n.hint}</span>
                </span>
              )}
            </button>
          </div>
        )
      })}
    </nav>
  )
}

function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const { status } = useStore()
  return (
    <aside
      className={cx(
        'hidden shrink-0 flex-col border-r border-ink-700 bg-ink-950/70 transition-[width] duration-200 ease-out lg:flex',
        collapsed ? 'w-[60px]' : 'w-[228px]',
      )}
    >
      <Logo compact={collapsed} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <NavList compact={collapsed} />
      </div>
      <div className="border-t border-ink-700 p-2">
        {!collapsed && (
          <div className="mb-2 space-y-1 px-2 pt-1 text-[11px] text-fg-faint">
            <div className="flex justify-between gap-2">
              <span>Model</span>
              <span className="num truncate text-fg-muted">{status?.model_version ?? '—'}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span>Policy</span>
              <span className="num truncate text-fg-muted">{status?.policy_version ?? '—'}</span>
            </div>
          </div>
        )}
        <button
          onClick={onToggle}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className={cx(
            'flex h-8 w-full items-center gap-2 rounded-[7px] text-[12px] text-fg-faint transition-colors hover:bg-ink-800 hover:text-fg',
            collapsed ? 'justify-center' : 'px-2.5',
          )}
        >
          {collapsed ? <ChevronsRight size={15} /> : <ChevronsLeft size={15} />}
          {!collapsed && 'Collapse'}
        </button>
      </div>
    </aside>
  )
}

function MobileDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open, onClose])
  return (
    <div className={cx('fixed inset-0 z-[60] lg:hidden', open ? 'pointer-events-auto' : 'pointer-events-none')} aria-hidden={!open}>
      <div className={cx('absolute inset-0 bg-black/60 transition-opacity duration-200', open ? 'opacity-100' : 'opacity-0')} onClick={onClose} />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Navigation"
        className={cx(
          'absolute top-0 bottom-0 left-0 flex w-[264px] flex-col border-r border-ink-700 bg-ink-900 transition-transform duration-200 ease-out',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex items-center justify-between pr-2">
          <Logo compact={false} />
          <button onClick={onClose} aria-label="Close navigation" className="rounded-md p-2 text-fg-muted hover:bg-ink-800 hover:text-fg">
            <X size={18} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-4">
          <NavList compact={false} onNavigate={onClose} />
        </div>
      </aside>
    </div>
  )
}

const INJECT: { kind: string; label: string }[] = [
  { kind: 'vol_shock', label: 'Volatility shock' },
  { kind: 'liquidity_vacuum', label: 'Liquidity vacuum' },
  { kind: 'skew_dislocation', label: 'Skew dislocation' },
  { kind: 'stale_feed', label: 'Stale / disconnected feed' },
]

function TopBar({ onMenu }: { onMenu: () => void }) {
  const { status, feed, underlying, setUnderlying, setStatus, toast } = useStore()
  const [injectOpen, setInjectOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const u = status?.underlyings?.[underlying]
  const demo = status?.mode === 'DEMO'

  const call = async (fn: () => Promise<unknown>, okMsg?: string) => {
    setBusy(true)
    try {
      const r = await fn()
      if (r && typeof r === 'object' && 'underlyings' in (r as object)) setStatus(r as Status)
      if (okMsg) toast(okMsg, 'ok')
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!injectOpen) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setInjectOpen(false)
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [injectOpen])

  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center gap-2.5 border-b border-ink-700 bg-ink-900 px-3 sm:gap-3 sm:px-5">
      <button onClick={onMenu} aria-label="Open navigation" className="-ml-1 rounded-md p-1.5 text-fg-muted hover:bg-ink-800 hover:text-fg lg:hidden">
        <Menu size={18} />
      </button>
      <Segmented ariaLabel="Underlying" value={underlying} onChange={(v) => setUnderlying(v)} options={[{ value: 'BTC', label: 'BTC' }, { value: 'ETH', label: 'ETH' }]} />
      {u?.ready && (
        <div className="hidden items-baseline gap-1.5 sm:flex">
          <span className="num text-[16px] font-semibold">{fmt.n(u.spot, underlying === 'BTC' ? 1 : 2)}</span>
          <span className="hidden text-[11px] text-fg-faint xl:inline">index</span>
        </div>
      )}
      {u?.ready && (
        <span className="hidden xl:inline-flex">
          <StateBadge s={u.state.state} />
        </span>
      )}
      <div className="hidden h-5 w-px bg-ink-700 xl:block" />
      {status && <SourceBadge s={status.data_label} />}
      <div className="hidden items-center gap-1.5 text-[11.5px] text-fg-muted sm:flex" title={`Dashboard ↔ backend stream: ${feed}`}>
        <span
          className={cx(
            'h-1.5 w-1.5 rounded-full transition-colors duration-200',
            feed === 'open' ? 'bg-pass' : feed === 'polling' ? 'bg-review' : 'pulse-dot bg-unknown',
          )}
        />
        <span className="hidden xl:inline">{feed === 'open' ? 'stream' : feed}</span>
      </div>
      {u?.ready && (
        <div className="hidden text-[11.5px] whitespace-nowrap text-fg-muted 2xl:block">
          data age <span className={cx('num', (u.data_age_s ?? 99) > 15 ? 'text-block' : 'text-fg')}>{fmt.age(u.data_age_s)}</span>
          <span className="mx-1.5 text-fg-faint">·</span>
          {demo ? 'market clock' : 'as of'} <span className="num text-fg">{fmt.time(u.clock)}</span>
        </div>
      )}

      <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
        {demo && (
          <>
            <span className="hidden text-[11.5px] whitespace-nowrap text-fg-faint 2xl:inline">
              {status?.scenario?.title} · step <span className="num text-fg-muted">{u?.step ?? 0}</span>
            </span>
            <div className="hidden items-center gap-1 rounded-[8px] border border-ink-700 p-0.5 sm:flex">
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={status?.playing ? 'Pause replay' : 'Play replay'}
                onClick={() => call(() => api.post('/scenario/play', { playing: !status?.playing, speed: status?.speed ?? 1 }))}
                title={status?.playing ? 'Pause replay' : 'Play replay (1 step = 5 s market time)'}
              >
                {status?.playing ? <Pause size={13} /> : <Play size={13} />}
                <span className="hidden xl:inline">{status?.playing ? 'Pause' : 'Play'}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label="Advance 30 seconds"
                onClick={() => call(() => api.post('/scenario/step', { n: 6 }))}
                title="Advance 30 s"
              >
                <SkipForward size={13} /> <span className="hidden xl:inline">+30s</span>
              </Button>
              <div className="relative">
                <Button size="sm" variant="ghost" aria-haspopup="menu" aria-expanded={injectOpen} onClick={() => setInjectOpen((o) => !o)} title="Inject a simulated market event">
                  <Zap size={13} className="text-sim" /> <span className="hidden xl:inline">Inject</span>
                </Button>
                {injectOpen && <div className="fixed inset-0 z-40" onClick={() => setInjectOpen(false)} />}
                {injectOpen && (
                  <div role="menu" className="fade-in absolute right-0 z-50 mt-2 w-64 rounded-[10px] border border-ink-600 bg-ink-800 p-1.5 shadow-xl">
                    <div className="label px-2 py-1.5">Inject a SIMULATED event on {underlying}</div>
                    {INJECT.map((i) => (
                      <button
                        key={i.kind}
                        role="menuitem"
                        className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-2 text-left text-[12.5px] transition-colors hover:bg-ink-700"
                        onClick={async () => {
                          setInjectOpen(false)
                          await call(() => api.post('/scenario/inject', { kind: i.kind, underlying }), `${i.label} injected on ${underlying}`)
                        }}
                      >
                        {i.label} <ChevronRight size={13} className="text-fg-faint" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
        <Button
          size="sm"
          variant="default"
          disabled={busy}
          aria-label={demo ? 'Switch to live data' : 'Switch to demo'}
          title="LIVE = read-only public Delta Exchange India data; DEMO = seeded simulator"
          onClick={() => call(() => api.post('/mode', { mode: demo ? 'LIVE' : 'DEMO' }), demo ? 'Switched to LIVE public data' : 'Back to DEMO')}
        >
          <Radio size={13} className={demo ? undefined : 'text-live'} /> <span className="hidden md:inline">{demo ? 'Live data' : 'Demo'}</span>
        </Button>
        <Button
          size="sm"
          className="shrink-0"
          variant={status?.paused ? 'warn' : 'danger'}
          disabled={busy}
          aria-label={status?.paused ? 'Resume gating' : 'Pause gating'}
          title="Emergency pause of the AEGIS gating workflow: no automated PASS while paused"
          onClick={() =>
            call(() => api.post(status?.paused ? '/control/resume' : '/control/pause', { operator: 'operator', reason: 'dashboard' }).then(() => api.get('/status')))
          }
        >
          <OctagonPause size={13} /> <span className="hidden sm:inline">{status?.paused ? 'Resume' : 'Pause gating'}</span>
        </Button>
      </div>
    </header>
  )
}

function Banner({ tone, children }: { tone: 'sim' | 'live' | 'review'; children: ReactNode }) {
  const cls = {
    sim: 'border-sim/25 bg-sim/[0.06] text-sim',
    live: 'border-live/25 bg-live/[0.05] text-fg-muted',
    review: 'border-review/40 bg-review/10 text-review',
  }[tone]
  return <div className={cx('flex items-start gap-2 border-b px-3 py-1.5 text-[12px] leading-snug sm:px-5', cls)}>{children}</div>
}

function Toasts() {
  const { toasts } = useStore()
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 left-4 z-[100] flex flex-col items-end gap-2 sm:left-auto">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cx(
            'fade-in flex max-w-sm items-start gap-2 rounded-[8px] border bg-ink-800 px-3.5 py-2.5 text-[12.5px] shadow-xl',
            t.tone === 'error' ? 'border-block/50 text-block' : t.tone === 'ok' ? 'border-ink-600 text-fg' : 'border-ink-600 text-fg',
          )}
        >
          {t.tone === 'error' ? (
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          ) : t.tone === 'ok' ? (
            <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-signal" />
          ) : (
            <Info size={14} className="mt-0.5 shrink-0 text-fg-muted" />
          )}
          {t.msg}
        </div>
      ))}
    </div>
  )
}

export default function App() {
  const { page, status } = useStore()
  const mainRef = useRef<HTMLElement>(null)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('aegis.sidebar') === 'collapsed')
  const [drawer, setDrawer] = useState(false)
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [page])
  const toggle = () =>
    setCollapsed((c) => {
      localStorage.setItem('aegis.sidebar', c ? 'expanded' : 'collapsed')
      return !c
    })
  return (
    <div className="flex h-full">
      <Sidebar collapsed={collapsed} onToggle={toggle} />
      <MobileDrawer open={drawer} onClose={() => setDrawer(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setDrawer(true)} />
        {status?.mode === 'DEMO' && (
          <Banner tone="sim">
            <span className="font-bold tracking-[0.08em]">SIMULATED</span>
            <span>Seeded simulator calibrated to a real Delta snapshot - not live market data</span>
          </Banner>
        )}
        {status?.mode === 'LIVE' && (
          <Banner tone="live">
            <span className="font-bold tracking-[0.08em] text-live">LIVE</span>
            <span>
              Read-only public Delta Exchange India data. Baselines learn from scratch, so confidence is low until enough observations accumulate. The
              portfolio is the SIMULATED mock unless you load your Delta positions in Stress Lab.
            </span>
          </Banner>
        )}
        {status?.paused && (
          <Banner tone="review">
            <OctagonPause size={14} className="mt-px shrink-0" />
            AEGIS gating is paused by an operator - every preflight returns REVIEW and no automated PASS is issued.
          </Banner>
        )}
        <main ref={mainRef} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <div className="mx-auto w-full max-w-[1720px] px-3 py-4 sm:px-5 sm:py-5">
            {!status ? (
              <div className="flex h-[60vh] flex-col items-center justify-center gap-3 text-fg-faint">
                <span className="skeleton h-1 w-40" />
                Connecting to AEGIS backend…
              </div>
            ) : (
              <div key={page} className="fade-in">
                {page === 'command' ? (
                  <CommandCenter />
                ) : page === 'surface' ? (
                  <SurfacePage />
                ) : page === 'liquidity' ? (
                  <LiquidityPage />
                ) : page === 'stress' ? (
                  <StressLab />
                ) : page === 'preflight' ? (
                  <PreflightPage />
                ) : page === 'replay' ? (
                  <ReplayPage />
                ) : (
                  <AuditPage />
                )}
              </div>
            )}
            <footer className="mt-6 flex items-start gap-2 border-t border-ink-700 pt-3 text-[11px] leading-snug text-fg-faint">
              <ShieldCheck size={13} className="mt-px shrink-0" aria-hidden />
              <span>{DISCLAIMER}</span>
            </footer>
          </div>
        </main>
      </div>
      <Toasts />
    </div>
  )
}
