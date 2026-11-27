import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, type Status } from './api'

export type Page = 'command' | 'surface' | 'liquidity' | 'stress' | 'preflight' | 'replay' | 'audit'
export type FeedState = 'connecting' | 'open' | 'reconnecting' | 'polling'

interface Ctx {
  status: Status | null
  feed: FeedState
  underlying: 'BTC' | 'ETH'
  setUnderlying: (u: 'BTC' | 'ETH') => void
  page: Page
  go: (p: Page) => void
  selectedSymbol: string | null
  selectContract: (symbol: string, open?: boolean) => void
  refresh: () => Promise<void>
  setStatus: (s: Status) => void
  toast: (msg: string, tone?: 'info' | 'error' | 'ok') => void
  toasts: { id: number; msg: string; tone: string }[]
}

const StoreCtx = createContext<Ctx | null>(null)

function pageFromHash(): Page {
  const h = window.location.hash.replace('#/', '') as Page
  return ['command', 'surface', 'liquidity', 'stress', 'preflight', 'replay', 'audit'].includes(h) ? h : 'command'
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [feed, setFeed] = useState<FeedState>('connecting')
  const [underlying, setUnderlying] = useState<'BTC' | 'ETH'>('BTC')
  const [page, setPage] = useState<Page>(pageFromHash())
  const [selectedSymbol, setSelected] = useState<string | null>(null)
  const [toasts, setToasts] = useState<{ id: number; msg: string; tone: string }[]>([])
  const wsRef = useRef<WebSocket | null>(null)
  const attempt = useRef(0)

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.get<Status>('/status'))
    } catch {
      /* surfaced via feed state */
    }
  }, [])

  const toast = useCallback((msg: string, tone: 'info' | 'error' | 'ok' = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, msg, tone }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200)
  }, [])

  // WebSocket status stream with capped exponential backoff; REST polling while disconnected
  useEffect(() => {
    let stopped = false
    let pollTimer: ReturnType<typeof setInterval> | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const startPolling = () => {
      if (!pollTimer) pollTimer = setInterval(refresh, 2000)
    }
    const stopPolling = () => {
      if (pollTimer) clearInterval(pollTimer)
      pollTimer = null
    }
    const connect = () => {
      if (stopped) return
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
      const ws = new WebSocket(`${proto}://${window.location.host}/ws/stream`)
      wsRef.current = ws
      ws.onopen = () => {
        attempt.current = 0
        setFeed('open')
        stopPolling()
      }
      ws.onmessage = (ev) => {
        try {
          const m = JSON.parse(ev.data)
          if (m.type === 'status') setStatus(m.data)
        } catch {
          /* ignore malformed frames */
        }
      }
      ws.onclose = () => {
        if (stopped) return
        setFeed(attempt.current > 1 ? 'polling' : 'reconnecting')
        startPolling()
        const delay = Math.min(15000, 500 * 2 ** attempt.current) * (0.5 + Math.random() / 2)
        attempt.current += 1
        retryTimer = setTimeout(connect, delay)
      }
    }
    refresh()
    connect()
    const ping = setInterval(() => wsRef.current?.readyState === 1 && wsRef.current.send('ping'), 20000)
    return () => {
      stopped = true
      clearInterval(ping)
      stopPolling()
      if (retryTimer) clearTimeout(retryTimer)
      wsRef.current?.close()
    }
  }, [refresh])

  useEffect(() => {
    const onHash = () => setPage(pageFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const go = useCallback((p: Page) => {
    window.location.hash = `#/${p}`
    setPage(p)
  }, [])

  const selectContract = useCallback(
    (symbol: string, open = false) => {
      setSelected(symbol)
      if (open) go('preflight')
    },
    [go],
  )

  return (
    <StoreCtx.Provider
      value={{ status, feed, underlying, setUnderlying, page, go, selectedSymbol, selectContract, refresh, setStatus, toast, toasts }}
    >
      {children}
    </StoreCtx.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useStore(): Ctx {
  const c = useContext(StoreCtx)
  if (!c) throw new Error('StoreProvider missing')
  return c
}

/** Fetch JSON and refetch whenever any dependency (e.g. status.version) changes. */
// eslint-disable-next-line react-refresh/only-export-components
export function useApi<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const reqId = useRef(0)
  const depKey = JSON.stringify(deps)
  const load = useCallback(async () => {
    if (!path) return
    const id = ++reqId.current
    setLoading(true)
    try {
      const d = await api.get<T>(path)
      if (id === reqId.current) {
        setData(d)
        setError(null)
      }
    } catch (e) {
      if (id === reqId.current) setError((e as Error).message)
    } finally {
      if (id === reqId.current) setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, depKey])
  useEffect(() => {
    load()
  }, [load])
  return { data, error, loading, reload: load }
}
