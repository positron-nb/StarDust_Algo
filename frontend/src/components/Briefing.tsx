import { Bot, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { cx } from '../lib/cx'
import { Button, ErrorNote, Panel, Segmented, Skeleton } from './ui'

interface BriefingResp {
  audit_id: number
  decision: string
  summary: string
  reasons: string[]
  next_step: string
  source: 'claude' | 'template'
  model?: string
  note?: string
  cached?: boolean
}

/** Plain-language explanation of a stored AEGIS decision. The LLM explains; the policy decides. */
export default function Briefing({ auditId }: { auditId: number }) {
  const [lang, setLang] = useState<'en' | 'hinglish'>('en')
  const [b, setB] = useState<BriefingResp | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    setB(null)
    setErr(null)
  }, [auditId])

  async function explain(l = lang) {
    setBusy(true)
    setErr(null)
    try {
      setB(await api.post<BriefingResp>(`/audit/${auditId}/briefing`, { language: l }))
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel
      title={
        <span className="flex items-center gap-1.5">
          <Bot size={14} className="text-model" /> AI trader briefing
        </span>
      }
      subtitle="Explains the decision. It cannot change it: every number is checked against the stored decision."
      actions={
        <Segmented
          ariaLabel="Briefing language"
          value={lang}
          onChange={(l) => {
            setLang(l)
            if (b) explain(l)
          }}
          options={[
            { value: 'en', label: 'English' },
            { value: 'hinglish', label: 'Hinglish' },
          ]}
        />
      }
    >
      <ErrorNote msg={err} />
      {busy && !b ? (
        <div className="space-y-2.5" aria-busy="true" aria-label="Writing briefing">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
      ) : !b ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-[12.5px] text-fg-muted">A short briefing a trader can act on: what was decided, the reasons, and the next step.</p>
          <Button onClick={() => explain()} loading={busy}>
            <Bot size={14} /> Explain this decision
          </Button>
        </div>
      ) : (
        <div className={cx('fade-in space-y-3 transition-opacity duration-200', busy && 'opacity-50')}>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span
              className={cx(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium',
                b.source === 'claude' ? 'bg-model/15 text-[#c4b5fd]' : 'bg-ink-750 text-fg-muted',
              )}
            >
              {b.source === 'claude' ? <ShieldCheck size={12} /> : null}
              {b.source === 'claude' ? `${b.model ?? 'Claude'} · numbers verified` : 'Rule-based template'}
            </span>
            <span className="num text-fg-faint">decision #{b.audit_id}</span>
          </div>
          <p className="text-[14px] leading-relaxed text-fg">{b.summary}</p>
          {b.reasons.length > 0 && (
            <ul className="space-y-1.5 text-[12.5px] text-fg-muted">
              {b.reasons.map((r, i) => (
                <li key={i} className="flex gap-2">
                  <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-fg-faint" />
                  {r}
                </li>
              ))}
            </ul>
          )}
          <div className="rounded-[8px] border border-ink-700 bg-ink-900/60 px-3 py-2 text-[12.5px]">
            <span className="font-medium text-fg">Next step: </span>
            <span className="text-fg-muted">{b.next_step}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            {b.note ? <span className="text-[11px] text-fg-faint">{b.note}</span> : <span />}
            <Button size="sm" variant="ghost" onClick={() => explain()} loading={busy}>
              Explain again
            </Button>
          </div>
        </div>
      )}
    </Panel>
  )
}
