import type { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { rivalLimit, type Comparison } from '@crawlfoundry/contracts/keywords'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { domainComparison, overlaps, score, type DomainSample } from './domains-data.ts'
import { snapshotComparison, suggestedHosts } from './domains-snapshot-data.ts'

// Only public host names may enter a comparison link. Never accept a URL, a
// private host, two overlapping scopes or a partly valid group from a link.
export function comparisonGroup(value: string, own: string) {
  const entries = value.split(',')
  if (entries.length > rivalLimit) return null
  const group: string[] = []
  for (const name of entries) {
    const host = WebsiteDomain.safeParse(name)
    if (!host.success || overlaps(host.data, [own, ...group])) return null
    group.push(host.data)
  }
  return group
}

export type RivalPoint = {
  domain: string
  found: number
  checked: number
  shared: number | null
  pairSize: number
  union: number
  ahead: number | null
  behind: number | null
}

export function rivalPoints(data: DomainSample, anchor = 0): RivalPoint[] {
  return domainComparison(data, anchor).domains.flatMap((row) => {
    if (row.index === anchor) return []
    const pair = row.shared === null ? null : score(data.rows, row.index, anchor)
    return [{ ...row, ahead: pair?.dmAhead ?? null, behind: pair?.dmBehind ?? null }]
  })
}

function importedRivals(snapshot: DomainSnapshot, site: string) {
  const reference = overlaps(snapshot.domain, [site]) ? snapshot.domain : site
  const domains = [reference]
  if (reference !== snapshot.domain) domains.push(snapshot.domain)
  for (const { domain } of suggestedHosts(snapshot.rows, 'organic', [site, ...domains])) {
    if (domains.length > rivalLimit) break
    if (!overlaps(domain, domains)) domains.push(domain)
  }
  const data = snapshotComparison(snapshot, null, domains, 'organic')
  return { reference, total: data.rows.length, points: rivalPoints(data) }
}

export function overviewRivals(data: DomainSnapshot | Comparison, site: string) {
  if ('kind' in data) return importedRivals(data, site)
  const points = rivalPoints(data)
  const total = data.rows.length
  const own = data.rows.filter(({ latest }) => latest.ranks[0] != null).length
  // Saved suggestions refer to the current result page and the workspace domain.
  for (const { domain, keywords, shared, ahead, behind } of data.suggestions) {
    if (points.length >= rivalLimit) break
    if (overlaps(domain, [site, ...points.map((point) => point.domain)])) continue
    if (keywords > total || (shared !== undefined && shared > Math.min(own, keywords))) continue
    points.push({
      domain,
      found: keywords,
      checked: total,
      shared: shared ?? null,
      pairSize: shared === undefined ? 0 : total,
      union: shared === undefined ? 0 : own + keywords - shared,
      ahead: ahead ?? null,
      behind: behind ?? null,
    })
  }
  return { reference: site, total, points }
}
