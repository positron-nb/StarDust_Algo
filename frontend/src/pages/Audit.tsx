import { cx } from '../lib/cx'
import { CheckCircle2, RotateCcw, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react'
import { useState } from 'react'
import { Button, Collapsible, DecisionBadge, Empty, ErrorNote, Input, Kv, LoadingBlock, Panel, Segmented } from '../components/ui'
import { api } from '../lib/api'
import { fmt } from '../lib/format'
import { useApi, useStore } from '../lib/store'

interface Rec {
  id: number
  kind: string
  key: string | null
  ref_id: number | null
  created_at: string
  summary: string
  prev_hash: string
  record_hash: string
  payload?: Record<string, unknown> & {
    inputs?: Record<string, unknown>
    config?: Record<string, unknown>
    assessment?: { decision: string; headline: string; risk_score: number; policy_version: string; model_version: string }
  }
  approvals?: Rec[]
}
type Policy = Record<string, number | boolean | number[] | Record<string, number>>

const FIELDS: { key: string; label: string; step?: string }[] = [
  { key: 'max_abs_delta_usd', label: 'Max |net delta| (USD)' },
  { key: 'max_abs_vega', label: 'Max |vega| (USD / vol pt)' },
  { key: 'max_abs_gamma_usd_1pct', label: 'Max |Γ P&L per 1% move| (USD)' },
  { key: 'max_stress_loss_usd', label: 'Max stress-cell loss (USD)' },
  { key: 'soft_slippage_volpts', label: 'REVIEW slippage (vol pts)', step: '0.1' },
  { key: 'hard_slippage_volpts', label: 'BLOCK slippage (vol pts)', step: '0.1' },
  { key: 'stale_after_seconds', label: 'Stale after (s)' },
  { key: 'min_model_confidence', label: 'Min model confidence', step: '0.05' },
  { key: 'contract_dislocation_z', label: 'Contract dislocation |z|', step: '0.5' },
  { key: 'review_score', label: 'REVIEW score ≥' },
  { key: 'block_score', label: 'BLOCK score ≥' },
]

function Json({ v }: { v: unknown }) {
  return <pre className="num max-h-80 overflow-auto rounded-[8px] border border-ink-700 bg-ink-950 p-3 text-[11px] leading-relaxed text-fg-muted">{JSON.stringify(v, null, 2)}</pre>
}

export default function AuditPage() {
  const { status, toast } = useStore()
  const [kind, setKind] = useState<'ALL' | 'DECISION' | 'APPROVAL' | 'EVENT'>('ALL')
  const list = useApi<{ records: Rec[]; chain: { valid: boolean; records: number; head?: string; broken_at?: number } }>(
    `/audit?limit=200${kind !== 'ALL' ? `&kind=${kind}` : ''}`,
    [status!.version, kind],
  )
  const [sel, setSel] = useState<number | null>(null)
  const rec = useApi<Rec>(sel ? `/audit/${sel}` : null, [sel])
  const [verify, setVerify] = useState<{ reproduced: boolean; differences: string[]; decision_recomputed: string; chain: { valid: boolean } } | null>(null)
  const pol = useApi<{ policy: Policy; version: string }>('/policy')
  const [edited, setDraft] = useState<Policy | null>(null)
  const draft = edited ?? pol.data?.policy ?? null
  const [operator, setOperator] = useState('risk-manager')
  const [err, setErr] = useState<string | null>(null)


  const [verifying, setVerifying] = useState(false)
  const [saving, setSaving] = useState(false)
  const base = pol.data?.policy ?? null
  const dirtyKeys = draft && base ? Object.keys(draft).filter((k) => JSON.stringify(draft[k]) !== JSON.stringify(base[k])) : []
  const weights = (draft?.weights ?? {}) as Record<string, number>
  const wSum = Object.values(weights).reduce((x, y) => x + (Number.isFinite(y) ? y : 0), 0)
  const wOk = Math.abs(wSum - 1) < 0.005

  const save = async () => {
    setSaving(true)
    try {
      setErr(null)
      const r = await api.put<{ version: string; changes: Record<string, unknown> }>('/policy', { operator, policy: draft })
      toast(`Policy ${r.version} saved (${Object.keys(r.changes).length} change(s), audited)`, 'ok')
      setDraft(null)
      pol.reload()
      list.reload()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const reproduce = async (id: number) => {
    setVerifying(true)
    try {
      setVerify(await api.post(`/audit/${id}/verify`))
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setVerifying(false)
    }
  }

  const r = rec.data
  const chain = list.data?.chain
  return (
    <div className="grid grid-cols-12 gap-4">
      {chain && (
        <div
          role="status"
          className={cx(
            'fade-in col-span-12 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] border px-4 py-3',
            chain.valid ? 'border-ok/35 bg-ok/[0.06]' : 'border-block/50 bg-block/10',
          )}
        >
          {chain.valid ? <ShieldCheck size={18} className="text-ok" /> : <ShieldAlert size={18} className="text-block" />}
          <div>
            <div className={cx('text-[13.5px] font-semibold', chain.valid ? 'text-fg' : 'text-block')}>
              {chain.valid ? 'Hash chain verified' : `Hash chain BROKEN at record ${chain.broken_at}`}
            </div>
            <div className="text-[11.5px] text-fg-muted">
              {chain.records} append-only SHA-256 records: decisions with full input snapshot and policy, human approvals, system events
            </div>
          </div>
          {chain.head && <span className="num ml-auto text-[11px] text-fg-faint">head {chain.head.slice(0, 16)}…</span>}
        </div>
      )}

      <Panel
        className="col-span-12 xl:col-span-7"
        title="Audit trail"
        subtitle="Click a record to inspect it and reproduce the decision"
        actions={
          <Segmented
            ariaLabel="Record kind"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'ALL', label: 'All' },
              { value: 'DECISION', label: 'Decisions' },
              { value: 'APPROVAL', label: 'Approvals' },
              { value: 'EVENT', label: 'Events' },
            ]}
          />
        }
        bodyClass="p-0"
      >
        <div className="max-h-[600px] overflow-auto">
          {!list.data ? (
            <div className="p-4">
              <LoadingBlock rows={8} />
            </div>
          ) : list.data.records.length === 0 ? (
            <Empty>No records of this kind yet.</Empty>
          ) : (
            <table className="data">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Kind</th>
                  <th>Time (UTC)</th>
                  <th>Summary</th>
                  <th>Hash</th>
                </tr>
              </thead>
              <tbody>
                {list.data.records.map((x) => (
                  <tr
                    key={x.id}
                    tabIndex={0}
                    aria-selected={sel === x.id}
                    onKeyDown={(e) => e.key === 'Enter' && (setSel(x.id), setVerify(null))}
                    onClick={() => {
                      setSel(x.id)
                      setVerify(null)
                    }}
                    className={cx('cursor-pointer', sel === x.id && '[&>td]:!bg-signal/10')}
                  >
                    <td className="num text-fg-faint">{x.id}</td>
                    <td>
                      <span
                        className={cx(
                          'rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wider',
                          x.kind === 'DECISION' ? 'bg-signal/10 text-signal' : x.kind === 'APPROVAL' ? 'bg-model/10 text-model' : 'bg-ink-750 text-fg-muted',
                        )}
                      >
                        {x.kind}
                      </span>
                    </td>
                    <td className="num whitespace-nowrap text-fg-muted">
                      {fmt.date(x.created_at)} {fmt.time(x.created_at)}
                    </td>
                    <td className="max-w-[420px] truncate">
                      {x.kind === 'DECISION' ? (
                        <span className="inline-flex items-center gap-2">
                          <DecisionBadge d={x.summary.split(' ')[0]} size="sm" />
                          <span className="num truncate">{x.summary.split(' ').slice(1).join(' ')}</span>
                        </span>
                      ) : (
                        x.summary
                      )}
                    </td>
                    <td className="num text-[11px] text-fg-faint">{x.record_hash.slice(0, 10)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Panel>

      <Panel className="col-span-12 xl:col-span-5" title={r ? `Record #${r.id} · ${r.kind}` : 'Record detail'} subtitle="Inspect, then reproduce from the stored snapshot">
        {!sel ? (
          <Empty>Select a record from the trail.</Empty>
        ) : !r ? (
          <LoadingBlock rows={5} />
        ) : (
          <div className="space-y-3">
            {r.payload?.assessment && (
              <div className="flex flex-wrap items-center gap-2">
                <DecisionBadge d={r.payload.assessment.decision} />
                <span className="text-[12.5px] text-fg-muted">{r.payload.assessment.headline}</span>
              </div>
            )}
            <div>
              <Kv k="Created" v={`${fmt.date(r.created_at)} ${fmt.time(r.created_at)}`} />
              <Kv k="Idempotency key" v={<span className="break-all">{r.key ?? '—'}</span>} />
              <Kv k="Previous hash" v={r.prev_hash.slice(0, 24) + '…'} />
              <Kv k="Record hash" v={r.record_hash.slice(0, 24) + '…'} />
              {r.payload?.assessment && <Kv k="Model / policy" v={`${r.payload.assessment.model_version} / ${r.payload.assessment.policy_version}`} />}
            </div>
            {r.payload?.assessment && (
              <>
                <Button
                  variant="primary"
                  size="sm"
                  loading={verifying}
                  onClick={() => reproduce(r.id)}
                  title="Re-run the pure decision function on the stored input snapshot and stored policy"
                >
                  <RotateCcw size={13} /> Reproduce decision from snapshot
                </Button>
                {verify && (
                  <div
                    role="status"
                    className={cx(
                      'reveal flex items-start gap-2.5 rounded-[8px] border px-3 py-2.5 text-[12.5px]',
                      verify.reproduced ? 'border-ok/40 bg-ok/[0.07]' : 'border-block/50 bg-block/10',
                    )}
                  >
                    {verify.reproduced ? <CheckCircle2 size={17} className="mt-px shrink-0 text-ok" /> : <XCircle size={17} className="mt-px shrink-0 text-block" />}
                    <div>
                      <div className={cx('font-semibold', verify.reproduced ? 'text-fg' : 'text-block')}>
                        {verify.reproduced ? 'Reproduced exactly' : 'Not reproduced'}
                      </div>
                      <div className="mt-0.5 text-fg-muted">
                        {verify.reproduced ? (
                          <>
                            Recomputed <DecisionBadge d={verify.decision_recomputed} size="sm" /> with identical scores, rules and explanation. Chain{' '}
                            {verify.chain.valid ? 'valid' : 'INVALID'}.
                          </>
                        ) : (
                          `Mismatch in: ${verify.differences.join(', ')}`
                        )}
                      </div>
                    </div>
                  </div>
                )}
                {r.approvals && r.approvals.length > 0 && (
                  <div>
                    <div className="label mb-1">Human approval records</div>
                    {r.approvals.map((a) => (
                      <div key={a.id} className="text-[12px] text-fg-muted">
                        <span className="num">#{a.id}</span> · {a.summary} · <span className="num">{fmt.time(a.created_at)}</span>
                      </div>
                    ))}
                  </div>
                )}
                <div>
                  <Collapsible title="Input data snapshot">
                    <Json v={r.payload.inputs} />
                  </Collapsible>
                  <Collapsible title="Policy configuration at decision time">
                    <Json v={r.payload.config} />
                  </Collapsible>
                  <Collapsible title="Full assessment & explanation">
                    <Json v={r.payload.assessment} />
                  </Collapsible>
                </div>
              </>
            )}
            {!r.payload?.assessment && <Json v={r.payload} />}
          </div>
        )}
      </Panel>

      <Panel
        className="col-span-12"
        title={
          <span className="flex items-center gap-2">
            Risk policy & thresholds <span className="num rounded bg-ink-750 px-1.5 text-[11px] font-normal text-fg-muted">{pol.data?.version ?? '—'}</span>
          </span>
        }
        subtitle="Deterministic and user-configurable. Saving writes an audited policy-change event; past decisions keep the policy they were made with."
        actions={
          <div className="flex flex-wrap items-end gap-2">
            {dirtyKeys.length > 0 && (
              <span className="self-center text-[11.5px] text-fg-muted">
                {dirtyKeys.length} unsaved change{dirtyKeys.length > 1 ? 's' : ''}
              </span>
            )}
            <Input label="Operator" value={operator} onChange={setOperator} className="w-36" />
            <Button variant="ghost" onClick={() => setDraft(null)} disabled={dirtyKeys.length === 0}>
              Reset
            </Button>
            <Button variant="primary" onClick={save} loading={saving} disabled={!draft || dirtyKeys.length === 0 || !wOk || !operator.trim()}>
              Save policy
            </Button>
          </div>
        }
      >
        <ErrorNote msg={err} />
        {!draft ? (
          <LoadingBlock rows={3} />
        ) : (
          <>
            <div className="label mb-2">Limits & decision thresholds</div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
              {FIELDS.map((f) => {
                const changed = dirtyKeys.includes(f.key)
                return (
                  <div key={f.key} className={cx('rounded-[8px]', changed && 'ring-1 ring-signal/50 ring-offset-4 ring-offset-ink-850')}>
                    <Input
                      label={f.label}
                      type="number"
                      step={f.step ?? '1'}
                      value={String(draft[f.key])}
                      invalid={!Number.isFinite(Number(draft[f.key]))}
                      hint={changed && base ? <span className="num">was {String(base[f.key])}</span> : undefined}
                      onChange={(x) => setDraft({ ...draft, [f.key]: Number(x) })}
                    />
                  </div>
                )
              })}
            </div>
            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
              {(['block_on_insufficient_depth', 'block_new_risk_in_extreme_stress'] as const).map((k) => (
                <label key={k} className="flex items-center gap-2 text-[12.5px] text-fg-muted">
                  <input type="checkbox" checked={Boolean(draft[k])} onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })} className="h-4 w-4 accent-signal" />
                  {k === 'block_on_insufficient_depth' ? 'BLOCK if order > visible depth' : 'BLOCK new risk in EXTREME_STRESS'}
                  {dirtyKeys.includes(k) && <span className="text-[11px] text-signal">changed</span>}
                </label>
              ))}
            </div>
            <div className="mt-5 border-t border-ink-700 pt-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="label">Component weights</span>
                <span className={cx('num text-[12px]', wOk ? 'text-fg-muted' : 'text-block')}>
                  sum {wSum.toFixed(2)} {wOk ? '✓' : '- must equal 1.00'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
                {Object.entries(weights).map(([k, w]) => (
                  <Input
                    key={k}
                    label={k.replace('_', ' ')}
                    type="number"
                    step="0.05"
                    value={w}
                    invalid={!wOk}
                    onChange={(x) => setDraft({ ...draft, weights: { ...weights, [k]: Number(x) } })}
                  />
                ))}
              </div>
            </div>
          </>
        )}
      </Panel>
    </div>
  )
}
