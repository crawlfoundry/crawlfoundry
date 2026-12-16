import type {
  Comparison,
  ComparisonRow,
  ComparisonQuery,
  Detail,
  Market,
  Statistics,
} from '@crawlfoundry/contracts/keywords'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { belongsTo } from './backlinks-data.ts'

// The ranking projection includes subdomains. Overlapping domains can refer to the same organic hit.
export function overlaps(host: string, domains: readonly string[]) {
  return domains.some(
    (domain) => domain === host || host.endsWith('.' + domain) || domain.endsWith('.' + host),
  )
}

export function candidate(text: string, domains: readonly string[]) {
  const parsed = WebsiteDomain.safeParse(
    text
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/$/, ''),
  )
  if (!parsed.success) return { error: 'domainHint' } as const
  if (overlaps(parsed.data, domains)) return { error: 'dmDuplicate' } as const
  return { domain: parsed.data } as const
}

export function comparisonQuery(
  { market, language, device, location }: Market,
  domains: string[],
  page: number,
  since = 0,
  tracking?: ComparisonQuery['tracking'],
): ComparisonQuery {
  return {
    market,
    language,
    device,
    location,
    domains,
    page,
    ...(since ? { since } : {}),
    ...(tracking && { tracking }),
  }
}

export function matchesComparison(
  data: Comparison,
  site: { workspaceId: string; domain: string },
  domains: string[],
  since = 0,
  tracking?: ComparisonQuery['tracking'],
) {
  const expected = [site.domain, ...domains]
  function valid({ ranks, depth, observedAt, urls, absolute }: Snapshot) {
    const hits = ranks.filter((rank) => rank !== null)
    return (
      observedAt >= since &&
      (!tracking?.depth || depth === tracking.depth) &&
      ranks.length === expected.length &&
      hits.every((rank) => rank <= depth) &&
      new Set(hits).size === hits.length &&
      expected.every((domain, i) => {
        const url = urls?.[i]
        const position = absolute?.[i]
        return (
          (!url || belongsTo(new URL(url).hostname, domain)) &&
          (position == null || position >= (ranks[i] ?? Infinity))
        )
      })
    )
  }
  return (
    data.workspaceId === site.workspaceId &&
    data.rows.length <= data.total &&
    new Set(data.rows.map((row) => row.id)).size === data.rows.length &&
    data.domains.length === expected.length &&
    expected.every((domain, i) => data.domains[i] === domain) &&
    data.rows.every(
      ({ tracked, latest, prior }) =>
        valid(latest) &&
        (!prior || valid(prior)) &&
        (!tracking ||
          (tracked &&
            (!prior ||
              Math.floor(latest.observedAt / 86400000) > Math.floor(prior.observedAt / 86400000)))),
    )
  )
}

// Only attribute a landing page to the exact reading used in this comparison.
export function rankedPages(detail: Detail, comparison: Comparison, row: ComparisonRow, market: Market) {
  const { entry, results } = detail
  const { latest } = row
  if (
    detail.workspaceId !== comparison.workspaceId ||
    entry.id !== row.id ||
    entry.version !== row.version ||
    entry.phrase !== row.phrase ||
    entry.market !== market.market ||
    entry.language !== market.language ||
    entry.device !== market.device ||
    entry.engine !== market.engine ||
    entry.location !== market.location ||
    !results ||
    results.observedAt !== latest.observedAt ||
    results.source !== latest.source ||
    results.value.depth !== latest.depth
  )
    return null
  const organic = results.value.results.flatMap((hit) =>
    hit.organic === null ? [] : [{ hit, host: new URL(hit.url).hostname }],
  )
  const pages = comparison.domains.map((domain) => {
    const best = organic.find(({ host }) => belongsTo(host, domain))
    return { domain, hit: best?.hit ?? null }
  })
  return pages.length === latest.ranks.length &&
    pages.every(
      ({ hit }, i) =>
        (hit?.organic ?? null) === latest.ranks[i] &&
        (!latest.urls || (hit?.url ?? null) === latest.urls[i]) &&
        (!latest.absolute || (hit?.absolute ?? null) === latest.absolute[i]),
    )
    ? pages
    : null
}

type Snapshot = ComparisonRow['latest'] & { observed?: boolean[] }
// Imported results carry neither a saved keyword ID nor a tracking setting.
export type MeasuredRow = {
  latest: Snapshot
  prior: Snapshot | null
  stats?: Pick<Statistics, 'intent'> | undefined
}
export type DomainSample = { domains: string[]; rows: (MeasuredRow & { phrase: string })[] }

export function comparable({ latest, prior }: MeasuredRow) {
  return prior &&
    prior.source === latest.source &&
    prior.depth === latest.depth &&
    prior.observedAt < latest.observedAt
    ? prior
    : null
}

export function leadChange(row: ComparisonRow, rival: number) {
  const before = comparable(row)
  if (!before) return null
  const last = standing(before, rival)
  const now = standing(row.latest, rival)
  if (last === 'dmBehind' && now === 'dmAhead') return 'dmWon'
  if (last === 'dmAhead' && now === 'dmBehind') return 'dmLost'
  return null
}

function pairedReading(row: MeasuredRow, domain: number) {
  const prior = comparable(row)
  return prior && prior.observed?.[domain] !== false && row.latest.observed?.[domain] !== false
    ? prior
    : null
}

export function movement(row: MeasuredRow, domain: number) {
  const prior = pairedReading(row, domain)
  if (!prior) return null
  const before = prior.ranks[domain]
  const after = row.latest.ranks[domain]
  if (before == null) return after == null ? null : 'new'
  return after == null ? 'lost' : before - after
}

export function opportunities(rows: ComparisonRow[], rival: number) {
  return rows
    .filter(({ latest }) => {
      const other = latest.ranks[rival]
      const own = latest.ranks[0]
      return other != null && other <= 10 && (own == null || own > other)
    })
    .sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1))
}

export function rankingRivals({ latest }: MeasuredRow, limit = latest.depth) {
  return latest.ranks
    .flatMap((rank, index) => (index > 0 && rank != null && rank <= limit ? [{ index, rank }] : []))
    .sort((a, b) => a.rank - b.rank)
}

// Absence in a short SERP cannot establish that the site missed the top ten.
export function gapRivals(row: MeasuredRow) {
  const { depth, ranks, observed } = row.latest
  if (depth < 10 || observed?.[0] === false || (ranks[0] ?? 101) <= 10) return []
  return rankingRivals(row, 10)
}

export function topTenGaps(rows: ComparisonRow[]) {
  return rows
    .map((row) => ({ row, rivals: gapRivals(row) }))
    .filter(({ rivals }) => rivals.length > 0)
    .sort(
      (a, b) =>
        b.rivals.length - a.rivals.length ||
        (b.row.volume ?? -1) - (a.row.volume ?? -1) ||
        (a.rivals[0]?.rank ?? 11) - (b.rivals[0]?.rank ?? 11) ||
        a.row.phrase.localeCompare(b.row.phrase),
    )
    .map(({ row }) => row)
}

export function standing({ ranks, observed }: Snapshot, rival: number, anchor = 0) {
  if (observed?.[anchor] === false || observed?.[rival] === false) return 'dmUncertain'
  const own = ranks[anchor]
  const other = ranks[rival]
  if (own == null) return other == null ? 'dmNeither' : 'dmOnlyRival'
  if (other == null) return 'dmOnlyUs'
  if (own === other) return 'dmEqual'
  return own < other ? 'dmAhead' : 'dmBehind'
}

export type Standing = ReturnType<typeof standing>
export type Scope =
  | Standing
  | 'dmShared'
  | 'kwTrackAll'
  | 'dmAllShared'
  | 'dmOwnExclusive'
  | 'dmRivalExclusive'
  | 'dmAnyRival'
export type IntentFilter = NonNullable<Statistics['intent']> | 'unknown' | 'all'
export function searchIntent(row: MeasuredRow) {
  return row.stats?.intent ?? 'unknown'
}

export function inScope({ latest }: MeasuredRow, scope: Scope, rival: number) {
  const { ranks } = latest
  if (scope === 'kwTrackAll') return true
  if (scope === 'dmAllShared') return ranks.every((rank) => rank !== null)
  if (scope === 'dmAnyRival')
    return latest.observed?.[0] !== false && ranks[0] == null && ranks.some((rank) => rank !== null)
  if (scope === 'dmOwnExclusive' || scope === 'dmRivalExclusive') {
    const index = scope === 'dmOwnExclusive' ? 0 : rival
    return ranks.every((rank, i) => latest.observed?.[i] !== false && (rank !== null) === (i === index))
  }
  const status = standing(latest, rival)
  return scope === 'dmShared' ? shared(status) : scope === status
}

export function shared(status: Standing) {
  return status === 'dmAhead' || status === 'dmBehind' || status === 'dmEqual'
}

export type MatchGroup = 'dmFound' | 'dmShared' | 'dmGaps' | 'dmExclusive'

// Keep the chosen reference independent of the competitor focused below the table.
export function comparisonMatches(data: DomainSample, index: number, anchor: number, group: MatchGroup) {
  return data.rows.filter((row) => {
    if (row.latest.observed?.[index] === false || row.latest.ranks[index] == null) return false
    if (group === 'dmFound') return true
    if (group === 'dmExclusive') return inScope(row, 'dmRivalExclusive', index)
    if (index === anchor) return false
    const status = standing(row.latest, index, anchor)
    return group === 'dmShared' ? shared(status) : status === 'dmOnlyRival'
  })
}

export function score(rows: MeasuredRow[], rival: number, anchor = 0) {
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

export function rankBand(
  rank: number | null | undefined,
): 'top3' | 'top10' | 'top20' | 'top50' | 'top100' | 'missing' {
  if (rank == null) return 'missing'
  if (rank <= 3) return 'top3'
  if (rank <= 10) return 'top10'
  if (rank <= 20) return 'top20'
  if (rank <= 50) return 'top50'
  return 'top100'
}

export function distribution(rows: MeasuredRow[], domain: number) {
  const result = { top3: 0, top10: 0, top20: 0, top50: 0, top100: 0, missing: 0 }
  for (const { latest } of rows)
    if (latest.observed?.[domain] !== false) result[rankBand(latest.ranks[domain])]++
  return result
}

// A pair with no hits has no denominator. Keep this distinct from zero overlap.
export function overlapRatio(shared: number, own: number, other: number) {
  const union = own + other - shared
  return union ? shared / union : null
}

export function movements(rows: ComparisonRow[], domain: number) {
  const result = { dmEntered: 0, dmImproved: 0, dmFell: 0, dmDropped: 0, dmStable: 0 }
  for (const row of rows) {
    const change = movement(row, domain)
    if (change == null) continue
    if (change === 'new') result.dmEntered++
    else if (change === 'lost') result.dmDropped++
    else if (change > 0) result.dmImproved++
    else if (change < 0) result.dmFell++
    else result.dmStable++
  }
  return result
}

export function headToHead({ domains, rows }: DomainSample, anchor = 0) {
  return domains.map((domain, index) => {
    const { top3, top10, top20, top50, top100 } = distribution(rows, index)
    const pair = index === anchor ? null : score(rows, index, anchor)
    const known = pair && pair.dmShared + pair.dmOnlyRival + pair.dmOnlyUs + pair.dmNeither > 0
    return {
      domain,
      found: top3 + top10 + top20 + top50 + top100,
      top3,
      top10: top3 + top10,
      shared: known ? pair.dmShared : null,
      gaps: known ? pair.dmOnlyRival : null,
    }
  })
}

// Each selected domain contributes at most one match per keyword and channel.
// The denominator is all matches in this sample, never the size of the market.
export function domainComparison(data: DomainSample, anchor = 0) {
  const rows = headToHead(data, anchor)
  const matches = rows.reduce((sum, row) => sum + row.found, 0)
  const paired = data.rows.filter(comparable)
  const domains = rows.map((row, i) => {
    const hits = data.rows.filter(({ latest }) => latest.ranks[i] != null)
    const observed = data.rows.filter(({ latest }) => latest.observed?.[i] !== false)
    const both = observed.filter(({ latest }) => latest.observed?.[anchor] !== false)
    const union = both.filter(({ latest }) => latest.ranks[anchor] != null || latest.ranks[i] != null)
    const urls = hits.flatMap(({ latest }) => latest.urls?.[i] ?? [])
    const trend = paired.filter((entry) => pairedReading(entry, i))
    const eligible = (depth: number) =>
      data.rows.filter(
        ({ latest }) =>
          latest.observed?.[i] !== false && (latest.depth >= depth || latest.ranks[i] != null),
      ).length
    return {
      ...row,
      index: i,
      checked: observed.length,
      pairSize: both.length,
      union: union.length,
      overlap: row.shared === null || !union.length ? null : row.shared / union.length,
      share: matches && observed.length ? row.found / matches : null,
      top3Base: eligible(3),
      top10Base: eligible(10),
      knownIntent: hits.filter((hit) => hit.stats?.intent).length,
      knownUrls: urls.length,
      pages: urls.length ? new Set(urls).size : null,
      trendSize: trend.length,
      trend: trend.length
        ? {
            before: trend.filter(({ prior }) => prior?.ranks[i] != null).length,
            now: trend.filter(({ latest }) => latest.ranks[i] != null).length,
          }
        : null,
    }
  })
  return { domains, matches, paired: paired.length }
}
