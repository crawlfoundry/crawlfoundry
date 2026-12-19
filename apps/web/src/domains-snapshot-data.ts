import {
  belongsTo,
  type DomainKeyword,
  type DomainSnapshot,
  type MarketHit,
} from '@crawlfoundry/contracts/documents'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import {
  bestHit,
  comparableHit,
  comparableSnapshot,
  type Channel,
} from './domain-overview-snapshot-data.ts'
import { overlaps, type IntentFilter } from './domains-data.ts'

export type BrandFilter = 'all' | 'brand' | 'generic' | 'unknown'

export function brandGroup({ branded }: DomainKeyword) {
  return branded === undefined ? 'unknown' : branded ? 'brand' : 'generic'
}

export function weakerPage(own: MarketHit | null | undefined, rival: MarketHit | null | undefined) {
  const a = own?.authority
  const b = rival?.authority
  return (
    !!own &&
    !!rival &&
    rival.position < own.position &&
    !!a &&
    !!b &&
    a.name === b.name &&
    a.max === b.max &&
    a.value < b.value
  )
}

// Group repeated pages of the same host only once per keyword.
export function suggestedHosts(
  entries: DomainKeyword[],
  channel: Channel,
  excluded: string[],
  depth?: number,
) {
  const counts = new Map<string, number>()
  const samples: { hosts: Set<string>; gap: boolean }[] = []
  const own = excluded[0]
  for (const entry of entries) {
    const hosts = new Set(entry[channel]?.map((hit) => new URL(hit.url).hostname))
    if (!hosts.size) continue
    const gap =
      depth !== undefined &&
      own !== undefined &&
      entry[channel]?.length === depth &&
      ![...hosts].some((host) => belongsTo(host, own))
    samples.push({ hosts, gap })
    for (const host of hosts) {
      if (!overlaps(host, excluded)) counts.set(host, (counts.get(host) ?? 0) + 1)
    }
  }
  return [...counts]
    .filter(([domain]) => WebsiteDomain.safeParse(domain).success)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, 12)
    .map(([domain]) => {
      let keywords = 0
      let gaps = 0
      for (const { hosts, gap } of samples) {
        for (const host of hosts) {
          if (!belongsTo(host, domain)) continue
          keywords++
          if (gap) gaps++
          break
        }
      }
      return { domain, keywords, ...(gaps && { gaps }) }
    })
    .sort((a, b) => b.keywords - a.keywords || a.domain.localeCompare(b.domain))
}

// Never fill in missing channels or missing keywords from another date.
export function snapshotComparison(
  snapshot: DomainSnapshot,
  previous: DomainSnapshot | null,
  domains: string[],
  channel: Channel,
  brand: BrandFilter = 'all',
  intent: IntentFilter = 'all',
) {
  const eligible = snapshot.rows.filter(
    (row) =>
      (brand === 'all' || brandGroup(row) === brand) &&
      (intent === 'all' || (row.stats?.intent ?? 'unknown') === intent),
  )
  const prior = comparableSnapshot(snapshot, previous)
  const basis = domains.indexOf(snapshot.domain)
  const before = new Map(prior?.rows.map((entry) => [normalize(entry.phrase), entry]))
  const paid = domains.map(() => ({ checked: 0, found: 0 }))
  function project(row: DomainKeyword, source: DomainSnapshot) {
    const hits = domains.map((domain) => bestHit(row, domain, channel) ?? null)
    return {
      hits,
      depth: source.depth,
      observedAt: Date.parse(source.date),
      source: 'file' as const,
      ranks: hits.map((hit) => hit?.position ?? null),
      observed: hits.map((hit) => comparableHit(hit, row[channel], source.depth)),
      urls: hits.map((hit) => hit?.url ?? null),
    }
  }
  const rows = eligible.flatMap((entry) => {
    if (entry.paid) {
      domains.forEach((domain, i) => {
        const summary = paid[i]
        const hit = bestHit(entry, domain, 'paid')
        if (!summary || !comparableHit(hit, entry.paid, snapshot.depth)) return
        summary.checked++
        if (hit) summary.found++
      })
    }
    if (!entry[channel]) return []
    const earlier = before.get(normalize(entry.phrase))
    const latest = project(entry, snapshot)
    return [
      {
        phrase: entry.phrase,
        stats: entry.stats,
        branded: entry.branded,
        ...(entry.features && { features: entry.features }),
        ...(entry.serpTypes && { serpTypes: entry.serpTypes }),
        ...(entry.serpLinks && { serpLinks: entry.serpLinks }),
        traffic: channel === 'organic' && latest.hits[basis] ? entry.traffic : undefined,
        latest,
        prior: prior && earlier?.[channel] ? project(earlier, prior) : null,
      },
    ]
  })
  const suggestions = suggestedHosts(eligible, channel, domains, snapshot.depth)
  return { domains, rows, paid, suggestions, prior, total: eligible.length }
}
export type SnapshotComparison = ReturnType<typeof snapshotComparison>
