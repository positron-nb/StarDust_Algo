import { cx } from './lib/cx'
import {
  Activity,
  BookOpenCheck,
  ChevronRight,
  Droplets,
  FlaskConical,
  Gauge,
  Layers,
  OctagonPause,
  Pause,
  Play,
  Radio,
  ShieldCheck,
  SkipForward,
  Zap,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {Button, Segmented, SourceBadge, StateBadge } from './components/ui'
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

const NAV: { id: Page; label: string; icon: typeof Gauge; hint: string }[] = [
  { id: 'command', label: 'Command Center', icon: Gauge, hint: 'Market state & decisions' },
  { id: 'surface', label: 'Surface Intelligence', icon: Layers, hint: 'IV surface & chain' },
  { id: 'liquidity', label: 'Liquidity', icon: Droplets, hint: 'Spreads, depth, fills' },
  { id: 'stress', label: 'Stress Lab', icon: Activity, hint: 'Greeks & scenarios' },
  { id: 'preflight', label: 'Trade Preflight', icon: ShieldCheck, hint: 'PASS · REVIEW · BLOCK' },
  { id: 'replay', label: 'Replay & Validation', icon: FlaskConical, hint: 'Scenarios & evidence' },
  { id: 'audit', label: 'Audit & Settings', icon: BookOpenCheck, hint: 'Reproducible decisions' },
]

function Logo() {
  return (
    <div className="flex items-center gap-2.5 px-4 pt-5 pb-6">
      <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden>
        <path d="M16 3.5l10 3.9v7.4c0 6.1-4.2 10.9-10 12.9-5.8-2-10-6.8-10-12.9V7.4z" fill="#5eb1ff14" stroke="#5eb1ff" strokeWidth="1.8" />
        <path d="M10.5 16.5h3l1.8-4 2.6 8 1.8-4h2.8" fill="none" stroke="#e6ebf1" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="leading-none">
        <div className="text-[15px] font-bold tracking-[0.18em] text-fg">AEGIS</div>
        <div className="mt-1 text-[9.5px] font-medium tracking-[0.12em] text-fg-faint">OPTIONS RISK INTELLIGENCE</div>
      </div>
    </div>
  )
}

function Sidebar() {
  const { page, go, status } = useStore()
  return (
    <aside className="flex w-[232px] shrink-0 flex-col border-r border-ink-700/80 bg-ink-950/60">
      <Logo />
      <nav className="flex flex-col gap-0.5 px-2.5">
        {NAV.map((n) => {
          const active = page === n.id
          return (
            <button
              key={n.id}
              onClick={() => go(n.id)}
              className={cx(
                'group flex items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                active ? 'bg-ink-750 text-fg' : 'text-fg-muted hover:bg-ink-800 hover:text-fg',
              )}
            >
              <n.icon size={16} className={active ? 'text-signal' : 'text-fg-faint group-hover:text-fg-muted'} />
              <span className="min-w-0">
                <span className="block text-[13px] font-medium">{n.label}</span>
                <span className="block truncate text-[10.5px] text-fg-faint">{n.hint}</span>
              </span>
            </button>
          )
        })}
      </nav>
      <div className="mt-auto space-y-2 border-t border-ink-700/70 p-4 text-[11px] text-fg-faint">
        <div className="flex justify-between">
          <span>Model</span>
          <span className="num text-fg-muted">{status?.model_version ?? '—'}</span>
        </div>
        <div className="flex justify-between">
          <span>Policy</span>
          <span className="num text-fg-muted">{status?.policy_version ?? '—'}</span>
        </div>
        <p className="pt-1 leading-snug">
          Decision support only. AEGIS never places, modifies or liquidates orders. Risk scores are indicators, not probabilities of loss.
        </p>
      </div>
    </aside>
  )
}

const INJECT: { kind: string; label: string }[] = [
  { kind: 'vol_shock', label: 'Volatility shock' },
  { kind: 'liquidity_vacuum', label: 'Liquidity vacuum' },
  { kind: 'skew_dislocation', label: 'Skew dislocation' },
  { kind: 'stale_feed', label: 'Stale / disconnected feed' },
]

function TopBar() {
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

  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center gap-3 border-b border-ink-700/80 bg-ink-900/90 px-5 backdrop-blur">
      <Segmented value={underlying} onChange={(v) => setUnderlying(v)} options={[{ value: 'BTC', label: 'BTC' }, { value: 'ETH', label: 'ETH' }]} />
      {u?.ready && (
        <div className="flex items-baseline gap-2">
          <span className="num text-[17px] font-semibold">{fmt.n(u.spot, underlying === 'BTC' ? 1 : 2)}</span>
          <span className="text-[11px] text-fg-faint">index</span>
        </div>
      )}
      {u?.ready && <StateBadge s={u.state.state} />}
      <div className="mx-1 h-6 w-px bg-ink-700" />
      {status && <SourceBadge s={status.data_label} />}
      <div className="flex items-center gap-1.5 text-[11.5px] text-fg-muted" title="Dashboard ↔ backend stream">
        <span
          className={cx('h-2 w-2 rounded-full', feed === 'open' ? 'bg-pass' : feed === 'polling' ? 'bg-review' : 'bg-unknown pulse-dot')}
        />
        {feed === 'open' ? 'stream' : feed}
      </div>
      {u?.ready && (
        <div className="hidden whitespace-nowrap text-[11.5px] text-fg-muted 2xl:block">
          data age <span className={cx('num', (u.data_age_s ?? 99) > 15 ? 'text-block' : 'text-fg')}>{fmt.age(u.data_age_s)}</span>
          <span className="mx-1.5 text-fg-faint">·</span>
          {demo ? 'market clock' : 'as of'} <span className="num text-fg">{fmt.time(u.clock)}</span>
        </div>
      )}

      <div className="ml-auto flex items-center gap-2">
        {demo && (
          <>
            <span className="hidden whitespace-nowrap text-[11.5px] text-fg-faint 2xl:inline">
              {status?.scenario?.title} · step <span className="num text-fg-muted">{u?.step ?? 0}</span>
            </span>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => call(() => api.post('/scenario/play', { playing: !status?.playing, speed: status?.speed ?? 1 }))}
              title={status?.playing ? 'Pause replay' : 'Play replay (1 step = 5 s market time)'}
            >
              {status?.playing ? <Pause size={13} /> : <Play size={13} />}
              {status?.playing ? 'Pause' : 'Play'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => call(() => api.post('/scenario/step', { n: 6 }))} title="Advance 30 s">
              <SkipForward size={13} /> +30s
            </Button>
            <div className="relative">
              <Button size="sm" variant="warn" onClick={() => setInjectOpen((o) => !o)}>
                <Zap size={13} /> Inject
              </Button>
              {injectOpen && <div className="fixed inset-0 z-40" onClick={() => setInjectOpen(false)} />}
              {injectOpen && (
                <div className="absolute right-0 z-50 mt-1.5 w-60 rounded-xl border border-ink-600 bg-ink-800 p-1.5 shadow-2xl">
                  <div className="label px-2 py-1.5">Inject a SIMULATED event on {underlying}</div>
                  {INJECT.map((i) => (
                    <button
                      key={i.kind}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12.5px] hover:bg-ink-700"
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
          </>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          title="LIVE = read-only public Delta Exchange India data; DEMO = seeded simulator"
          onClick={() => call(() => api.post('/mode', { mode: demo ? 'LIVE' : 'DEMO' }), demo ? 'Switched to LIVE public data' : 'Back to DEMO')}
        >
          <Radio size={13} /> {demo ? 'Live data' : 'Demo'}
        </Button>
        <Button
          size="sm"
          variant={status?.paused ? 'warn' : 'danger'}
          disabled={busy}
          title="Emergency pause of the AEGIS gating workflow: no automated PASS while paused"
          onClick={() =>
            call(() => api.post(status?.paused ? '/control/resume' : '/control/pause', { operator: 'operator', reason: 'dashboard' }).then(() => api.get('/status')))
          }
        >
          <OctagonPause size={13} /> {status?.paused ? 'Resume' : 'Pause gating'}
        </Button>
      </div>
    </header>
  )
}

function Toasts() {
  const { toasts } = useStore()
  return (
    <div className="pointer-events-none fixed right-5 bottom-5 z-[100] flex flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cx(
            'fade-in rounded-lg border px-3.5 py-2.5 text-[12.5px] shadow-2xl backdrop-blur',
            t.tone === 'error' ? 'border-block/50 bg-ink-800 text-block' : t.tone === 'ok' ? 'border-pass/40 bg-ink-800 text-fg' : 'border-ink-600 bg-ink-800 text-fg',
          )}
        >
          {t.msg}
        </div>
      ))}
    </div>
  )
}

export default function App() {
  const { page, status } = useStore()
  const mainRef = useRef<HTMLElement>(null)
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [page])
  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        {status?.paused && (
          <div className="border-b border-review/40 bg-review/10 px-5 py-1.5 text-[12px] text-review">
            AEGIS gating is paused by an operator - every preflight returns REVIEW and no automated PASS is issued.
          </div>
        )}
        {status?.mode === 'LIVE' && (
          <div className="border-b border-live/30 bg-live/5 px-5 py-1.5 text-[12px] text-fg-muted">
            LIVE: read-only public Delta Exchange India data (no API key, no orders). Baselines learn from scratch, so confidence is low until enough
            observations accumulate. The portfolio remains a SIMULATED mock.
          </div>
        )}
        <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          {!status ? (
            <div className="flex h-full items-center justify-center text-fg-faint">Connecting to AEGIS backend…</div>
          ) : page === 'command' ? (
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
        </main>
      </div>
      <Toasts />
    </div>
  )
}
