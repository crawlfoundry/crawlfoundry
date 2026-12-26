import type { ComparisonRow } from './keywords.ts'

// Standing of two domains in the same search results. An unobserved side stays open.
export type ComparisonSnapshot = ComparisonRow['latest'] & { observed?: boolean[] }
type Compared = Pick<ComparisonSnapshot, 'ranks' | 'observed'>
export function standing({ ranks, observed }: Compared, rival: number, anchor = 0) {
  if (observed?.[anchor] === false || observed?.[rival] === false) return 'dmUncertain'
  const own = ranks[anchor]
  const other = ranks[rival]
  if (own == null) return other == null ? 'dmNeither' : 'dmOnlyRival'
  if (other == null) return 'dmOnlyUs'
  if (own === other) return 'dmEqual'
  return own < other ? 'dmAhead' : 'dmBehind'
}

export type Standing = ReturnType<typeof standing>
export function shared(status: Standing) {
  return status === 'dmAhead' || status === 'dmBehind' || status === 'dmEqual'
}

export function rivalScore(rows: readonly { latest: Compared }[], rival: number, anchor = 0) {
  const counts = {
    dmShared: 0,
    dmOnlyRival: 0,
    dmOnlyUs: 0,
    dmAhead: 0,
    dmBehind: 0,
    dmNeither: 0,
    dmEqual: 0,
  }
  for (const { latest } of rows) {
    const status = standing(latest, rival, anchor)
    if (status === 'dmUncertain') continue
    counts[status]++
    if (shared(status)) counts.dmShared++
  }
  return counts
}
