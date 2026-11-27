import { cx } from '../lib/cx'
import { CheckCircle2, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import {Button, DecisionBadge, Empty, ErrorNote, Input, Kv, Panel, Segmented } from '../components/ui'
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
  return <pre className="num max-h-80 overflow-auto rounded-lg bg-ink-950 p-3 text-[11px] leading-relaxed text-fg-muted">{JSON.stringify(v, null, 2)}</pre>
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


  const save = async () => {
    try {
      setErr(null)
      const r = await api.put<{ version: string; changes: Record<string, unknown> }>('/policy', { operator, policy: draft })
      toast(`Policy ${r.version} saved (${Object.keys(r.changes).length} change(s), audited)`, 'ok')
      setDraft(null)
      pol.reload()
      list.reload()
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  const r = rec.data
  return (
    <div className="grid grid-cols-12 gap-4">
      <Panel
        className="col-span-12 xl:col-span-7"
        title="Audit trail"
        subtitle="Append-only, SHA-256 hash-chained records: decisions (with full input snapshot + policy), human approvals and system events"
        actions={
          <Segmented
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
        {list.data && (
          <div className={cx('flex items-center gap-2 border-b border-ink-700/70 px-4 py-2 text-[12px]', list.data.chain.valid ? 'text-pass' : 'text-block')}>
            {list.data.chain.valid ? <ShieldCheck size={15} /> : <ShieldAlert size={15} />}
            Hash chain {list.data.chain.valid ? 'verified' : `BROKEN at record ${list.data.chain.broken_at}`} · {list.data.chain.records} records
            {list.data.chain.head && <span className="num ml-auto text-fg-faint">head {list.data.chain.head.slice(0, 16)}…</span>}
          </div>
        )}
        <div className="max-h-[560px] overflow-auto">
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
              {(list.data?.records ?? []).map((x) => (
                <tr key={x.id} onClick={() => { setSel(x.id); setVerify(null) }} className={cx('cursor-pointer', sel === x.id && 'bg-signal/10')}>
                  <td className="num text-fg-faint">{x.id}</td>
                  <td className={cx('text-[11px] font-semibold', x.kind === 'DECISION' ? 'text-signal' : x.kind === 'APPROVAL' ? 'text-model' : 'text-fg-muted')}>{x.kind}</td>
                  <td className="num">{fmt.date(x.created_at)} {fmt.time(x.created_at)}</td>
                  <td className="max-w-[420px] truncate">
                    {x.kind === 'DECISION' ? (
                      <span className="inline-flex items-center gap-2">
                        <DecisionBadge d={x.summary.split(' ')[0]} size="sm" />
                        {x.summary.split(' ').slice(1).join(' ')}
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
        </div>
      </Panel>

      <Panel className="col-span-12 xl:col-span-5" title={r ? `Record #${r.id} · ${r.kind}` : 'Record detail'} subtitle="Select a record to inspect and reproduce it">
        {!r ? (
          <Empty>Select a record</Empty>
        ) : (
          <div className="space-y-3">
            <Kv k="Created" v={`${fmt.date(r.created_at)} ${fmt.time(r.created_at)}`} />
            <Kv k="Idempotency key" v={r.key ?? '—'} />
            <Kv k="Previous hash" v={r.prev_hash.slice(0, 24) + '…'} />
            <Kv k="Record hash" v={r.record_hash.slice(0, 24) + '…'} />
            {r.payload?.assessment && (
              <>
                <Kv k="Decision" v={<DecisionBadge d={r.payload.assessment.decision} size="sm" />} />
                <Kv k="Model / policy" v={`${r.payload.assessment.model_version} / ${r.payload.assessment.policy_version}`} />
                <p className="text-[12.5px] text-fg-muted">{r.payload.assessment.headline}</p>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={async () => setVerify(await api.post(`/audit/${r.id}/verify`))}
                  title="Re-run the pure decision function on the stored input snapshot and stored policy"
                >
                  <CheckCircle2 size={14} /> Reproduce decision from snapshot
                </Button>
                {verify && (
                  <div className={cx('rounded-lg border px-3 py-2 text-[12.5px]', verify.reproduced ? 'border-pass/40 bg-pass/10 text-pass' : 'border-block/40 bg-block/10 text-block')}>
                    {verify.reproduced
                      ? `Reproduced exactly: recomputed ${verify.decision_recomputed}, identical scores, rules and explanation. Chain ${verify.chain.valid ? 'valid' : 'INVALID'}.`
                      : `Mismatch in: ${verify.differences.join(', ')}`}
                  </div>
                )}
                {r.approvals && r.approvals.length > 0 && (
                  <div>
                    <div className="label mb-1">Human approval records</div>
                    {r.approvals.map((a) => (
                      <div key={a.id} className="text-[12px] text-fg-muted">
                        #{a.id} · {a.summary} · {fmt.time(a.created_at)}
                      </div>
                    ))}
                  </div>
                )}
                <details>
                  <summary className="cursor-pointer text-[12px] text-signal">Input data snapshot</summary>
                  <Json v={r.payload.inputs} />
                </details>
                <details>
                  <summary className="cursor-pointer text-[12px] text-signal">Policy configuration at decision time</summary>
                  <Json v={r.payload.config} />
                </details>
                <details>
                  <summary className="cursor-pointer text-[12px] text-signal">Full assessment & explanation</summary>
                  <Json v={r.payload.assessment} />
                </details>
              </>
            )}
            {!r.payload?.assessment && <Json v={r.payload} />}
          </div>
        )}
      </Panel>

      <Panel
        className="col-span-12"
        title="Risk policy & thresholds"
        subtitle={`Deterministic, user-configurable policy · current version ${pol.data?.version ?? '—'}. Saving writes an audited policy-change event; past decisions keep the policy they were made with.`}
        actions={
          <div className="flex items-end gap-2">
            <Input label="Operator" value={operator} onChange={setOperator} className="w-40" />
            <Button variant="primary" onClick={save} disabled={!draft}>
              Save policy
            </Button>
          </div>
        }
      >
        <ErrorNote msg={err} />
        {draft && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
            {FIELDS.map((f) => (
              <Input
                key={f.key}
                label={f.label}
                type="number"
                step={f.step ?? '1'}
                value={String(draft[f.key])}
                onChange={(x) => setDraft({ ...draft, [f.key]: Number(x) })}
              />
            ))}
            {(['block_on_insufficient_depth', 'block_new_risk_in_extreme_stress'] as const).map((k) => (
              <label key={k} className="flex items-center gap-2 self-end pb-2 text-[12.5px] text-fg-muted">
                <input type="checkbox" checked={Boolean(draft[k])} onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })} className="accent-signal" />
                {k === 'block_on_insufficient_depth' ? 'BLOCK if order > visible depth' : 'BLOCK new risk in EXTREME_STRESS'}
              </label>
            ))}
          </div>
        )}
        {draft && (
          <div className="mt-5">
            <div className="label mb-2">Component weights (must sum to 1)</div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
              {Object.entries(draft.weights as Record<string, number>).map(([k, w]) => (
                <Input
                  key={k}
                  label={k.replace('_', ' ')}
                  type="number"
                  step="0.05"
                  value={w}
                  onChange={(x) => setDraft({ ...draft, weights: { ...(draft.weights as Record<string, number>), [k]: Number(x) } })}
                />
              ))}
            </div>
          </div>
        )}
      </Panel>
    </div>
  )
}
