import { linkRow, totalsRow as figureTotals, type Figures } from './competitor-figures.ts'
import { platformHosts } from './competitors.ts'
import type { DomainSegment } from './domain-report.ts'
import { linkSummary, rivalRows, totalsRow, type Docs } from './domain-view.ts'
import { belongsTo } from './market-snapshots.ts'

// The domain among its organic competitors, for the overview in the browser and the short
// answers of the server. Pure functions, no requests.
export type FieldEntry = {
  domain: string
  self: boolean
  keywords: number | null
  traffic: number | null
  authority: number | null
  domains: number | null
}
export function median(values: number[]) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}
export function standing(field: FieldEntry[], pick: (e: FieldEntry) => number | null) {
  const known = field.filter((e) => pick(e) !== null)
  const sorted = [...known].sort((a, b) => pick(b)! - pick(a)!)
  const self = field.find((e) => e.self)
  const own = self ? pick(self) : null
  const others = known.filter((e) => !e.self).map((e) => pick(e)!)
  return {
    own,
    median: median(others),
    rank: self && own !== null ? sorted.indexOf(self) + 1 : null,
    of: sorted.length,
    leader: sorted[0] ?? null,
    values: known.map((e) => ({ domain: e.domain, self: e.self, value: pick(e)! })),
  }
}
export function sharedTop10(s: DomainSegment | undefined) {
  if (!s) return null
  return (s.pos1 ?? 0) + (s.pos2_3 ?? 0) + (s.pos4_10 ?? 0)
}

// Hosts of competitors: platforms never count.
export const sameSite = (a: string, b: string) => belongsTo(a, b) || belongsTo(b, a)
// Organic competitors without platforms and the domain itself, the most shared keywords first.
export const rivalCandidates = (d: Docs, domain: string) =>
  rivalRows(d)
    .filter((r) => !platformHosts.some((p) => belongsTo(r.domain, p)) && !belongsTo(r.domain, domain))
    .sort((a, b) => (b.intersections ?? 0) - (a.intersections ?? 0))
// The domain and the compared competitors with their own saved figures. The full list of
// organic competitors fills in where a competitor has none.
export function fieldOf(
  domain: string,
  d: Docs,
  compared: readonly string[],
  figures: ReadonlyMap<string, Figures>,
): FieldEntry[] {
  const self = totalsRow(d)?.organic
  const links = linkSummary(d)
  const rivals = rivalCandidates(d, domain)
  const authority = (rank: number | undefined) => (rank === undefined ? null : Math.round(rank / 10))
  return [
    {
      domain,
      self: true,
      keywords: self?.keywords ?? d.ranked?.total ?? null,
      traffic: self?.traffic ?? d.ranked?.traffic ?? null,
      authority: authority(links?.rank),
      domains: links?.domains ?? null,
    },
    ...compared.map((host) => {
      const full = rivals.find((x) => x.domain === host)?.full?.organic
      const own = figureTotals(figures.get(host))?.organic
      const link = linkRow(figures.get(host))
      return {
        domain: host,
        self: false,
        keywords: own?.keywords ?? full?.keywords ?? null,
        traffic: own?.traffic ?? full?.traffic ?? null,
        authority: authority(link?.rank),
        domains: link?.domains ?? null,
      }
    }),
  ]
}
