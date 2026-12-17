import { Bot, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { cx } from '../lib/cx'
import { Button, Panel } from './ui'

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
      className="col-span-12"
      title="AI trader briefing"
      subtitle="Claude explains the decision in plain words. It cannot change it: every number it writes is checked against the stored decision."
      actions={
        <div className="flex items-center gap-2">
          <div className="flex overflow-hidden rounded-md border border-ink-600 text-[11.5px]">
            {(['en', 'hinglish'] as const).map((l) => (
              <button
                key={l}
                className={cx('px-2.5 py-1', lang === l ? 'bg-ink-600 text-fg' : 'text-fg-muted hover:text-fg')}
                onClick={() => {
                  setLang(l)
                  if (b) explain(l)
                }}
              >
                {l === 'en' ? 'English' : 'Hinglish'}
              </button>
            ))}
          </div>
          <Button onClick={() => explain()} disabled={busy}>
            <Bot size={14} /> {busy ? 'Explaining…' : b ? 'Explain again' : 'Explain this decision'}
          </Button>
        </div>
      }
    >
      {err && <div className="text-[12.5px] text-block">{err}</div>}
      {!b && !err && (
        <div className="text-[12.5px] text-fg-faint">
          {busy ? 'Claude is reading the stored decision…' : 'Click “Explain this decision” for a short briefing a trader can act on.'}
        </div>
      )}
      {b && (
        <div className="fade-in space-y-2.5">
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span
              className={cx(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium',
                b.source === 'claude' ? 'bg-[#a48bfa]/15 text-[#c4b5fd]' : 'bg-white/5 text-fg-muted',
              )}
            >
              {b.source === 'claude' ? <ShieldCheck size={12} /> : null}
              {b.source === 'claude' ? `${b.model ?? 'Claude'} · numbers verified` : 'Rule-based template'}
            </span>
            <span className="text-fg-faint">decision #{b.audit_id}</span>
            {b.note && <span className="text-fg-faint">· {b.note}</span>}
          </div>
          <p className="text-[14px] leading-relaxed text-fg">{b.summary}</p>
          {b.reasons.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-[12.5px] text-fg-muted">
              {b.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
          <p className="text-[12.5px]">
            <span className="font-medium text-fg">Next step: </span>
            <span className="text-fg-muted">{b.next_step}</span>
          </p>
        </div>
      )}
    </Panel>
  )
}
