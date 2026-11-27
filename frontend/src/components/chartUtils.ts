export const TT_STYLE = {
  contentStyle: { background: '#131920', border: '1px solid #2a3542', borderRadius: 8, fontSize: 12, color: '#e6ebf1' },
  labelStyle: { color: '#93a0b1', marginBottom: 4 },
  itemStyle: { padding: 0 },
}

/** Contiguous runs of non-CALM state -> shaded bands. */
export function stateBands(rows: { step: number; state: string }[]) {
  const bands: { x1: number; x2: number; state: string }[] = []
  let cur: { x1: number; x2: number; state: string } | null = null
  for (const r of rows) {
    if (r.state === 'CALM') {
      if (cur) bands.push(cur)
      cur = null
      continue
    }
    if (cur && cur.state === r.state) cur.x2 = r.step
    else {
      if (cur) bands.push(cur)
      cur = { x1: r.step, x2: r.step, state: r.state }
    }
  }
  if (cur) bands.push(cur)
  return bands
}
