import type { MarketLink } from './documents.ts'
import type { LinkReport } from './link-report.ts'
import { belongsTo } from './market-snapshots.ts'

type Rows<T extends LinkReport['type']> = Extract<LinkReport, { type: T }>['rows']
export type BacklinkCheck = {
  domain: string
  date: string
  totals: Rows<'linkTotals'>[number]
  history?: Rows<'linkHistory'> | undefined
  // Size of the whole list at the supplier next to the rows that were loaded.
  referrers?: { rows: Rows<'referrers'>; total: number } | undefined
  links?: { rows: MarketLink[]; total: number } | undefined
  // Bought on its own. Absent means not checked, an empty list means none.
  lost?: { rows: MarketLink[]; total: number } | undefined
  anchors?: { rows: Rows<'anchors'>; total: number } | undefined
  pages?: { rows: Rows<'linkPages'>; total: number } | undefined
}

// The supplier rates authority from 0 to 1000 and suspicion from 0 to 100.
// A domain is called strong from 60 on, everywhere. The rating counts from ratedFrom.
export const strongFrom = 60
export const ratedFrom = 40
export const suspectFrom = 50
const freshDays = 90
const authority = (rank: number | undefined) => (rank === undefined ? null : Math.round(rank / 10))
const daysBefore = (day: string, days: number) =>
  new Date(Date.parse(day) - days * 86400000).toISOString().slice(0, 10)

export type LinkingDomain = {
  domain: string
  authority: number | null
  spam: number | null
  links: number | null
  first: string | null
  fresh: boolean
  follow: boolean | null
  // Details from the single links, unknown while those were not loaded.
  anchor: string | null
  page: string | null
  kind: string | null
}

// The supplier lists either the host or its main domain. Links from the website
// itself are no backlinks.
function referrer(link: MarketLink, domain: string, known: ReadonlyMap<string, unknown>) {
  const host = new URL(link.from).hostname.replace(/^www\./, '')
  if (belongsTo(host, domain)) return null
  return known.has(host) ? host : ([...known.keys()].find((name) => belongsTo(host, name)) ?? host)
}

export type LostLink = {
  domain: string
  authority: number | null
  spam: number | null
  // The page that carried the link.
  from: string
  anchor: string | null
  page: string
  kind: string | null
  first: string | null
  // The day the supplier saw the link for the last time.
  seen: string | null
  // Another link of this domain is known to work. False says nothing: the
  // loaded domains may be a sample.
  linked: boolean
}
// Links, never domains: a domain with a lost link may still link elsewhere.
function lostLinks(data: BacklinkCheck, domains: LinkingDomain[]) {
  if (!data.lost) return null
  const known = new Map(domains.map((row) => [row.domain, row]))
  const rows = data.lost.rows
    .flatMap((link): LostLink[] => {
      const domain = referrer(link, data.domain, known)
      if (!domain) return []
      const entry = known.get(domain)
      return [
        {
          domain,
          authority: authority(link.domainRank) ?? entry?.authority ?? null,
          spam: link.spam ?? entry?.spam ?? null,
          from: link.from,
          anchor: link.anchor,
          page: new URL(link.to).pathname,
          kind: link.platform ?? null,
          first: link.first,
          seen: link.lost,
          linked: entry !== undefined,
        },
      ]
    })
    .sort(
      (a, b) => (b.seen ?? '').localeCompare(a.seen ?? '') || (b.authority ?? -1) - (a.authority ?? -1),
    )
  const more = data.lost.total - data.lost.rows.length
  return { rows, total: rows.length + Math.max(0, more) }
}

function linkingDomains(data: BacklinkCheck): LinkingDomain[] {
  const since = daysBefore(data.date, freshDays)
  const found = new Map<string, LinkingDomain>()
  for (const row of data.referrers?.rows ?? [])
    found.set(row.domain, {
      domain: row.domain,
      authority: authority(row.rank),
      spam: row.spam ?? null,
      links: row.links,
      first: row.first ?? null,
      fresh: !!row.first && row.first >= since,
      follow: row.nofollow === undefined ? null : row.nofollow < row.links,
      anchor: null,
      page: null,
      kind: null,
    })
  const single = new Map<string, MarketLink[]>()
  for (const link of data.links?.rows ?? []) {
    const owner = referrer(link, data.domain, found)
    if (!owner || link.lost) continue
    single.set(owner, [...(single.get(owner) ?? []), link])
  }
  for (const [domain, links] of single) {
    const best = [...links].sort(
      (a, b) => Number(b.follow) - Number(a.follow) || (b.domainRank ?? 0) - (a.domainRank ?? 0),
    )[0]!
    const firsts = links.flatMap((link) => link.first ?? []).sort()
    const entry = found.get(domain) ?? {
      domain,
      authority: authority(best.domainRank),
      spam: best.spam ?? null,
      links: links.length,
      first: firsts[0] ?? null,
      fresh: !!firsts[0] && firsts[0] >= since,
      follow: null,
      anchor: null,
      page: null,
      kind: null,
    }
    const to = new URL(best.to)
    found.set(domain, {
      ...entry,
      follow:
        entry.follow ?? (links.some((link) => link.follow) || (best.follow === null ? null : false)),
      anchor: best.anchor,
      page: to.pathname,
      kind: best.platform ?? null,
    })
  }
  return [...found.values()].sort(
    (a, b) => (b.authority ?? -1) - (a.authority ?? -1) || a.domain.localeCompare(b.domain),
  )
}

export const domainFilters = ['all', 'strong', 'fresh', 'suspect'] as const
export type DomainFilter = (typeof domainFilters)[number]
export function filterDomains(rows: LinkingDomain[], filter: DomainFilter) {
  const list = rows.filter((row) =>
    filter === 'all'
      ? true
      : filter === 'strong'
        ? (row.authority ?? 0) >= strongFrom
        : filter === 'fresh'
          ? row.fresh
          : (row.spam ?? 0) >= suspectFrom,
  )
  if (filter === 'fresh') return list.sort((a, b) => b.first!.localeCompare(a.first!))
  if (filter === 'suspect') return list.sort((a, b) => b.spam! - a.spam!)
  return list
}

export function backlinkReport(data: BacklinkCheck) {
  const domains = linkingDomains(data)
  const rated = domains.filter((row) => row.authority !== null)
  const tested = domains.filter((row) => row.spam !== null)
  const steps = [0, 20, 40, 60].map((from, i, all) => ({
    from,
    to: (all[i + 1] ?? 101) - 1,
    count: rated.filter((row) => row.authority! >= from && row.authority! < (all[i + 1] ?? 101)).length,
  }))
  const strong = rated.filter((row) => row.authority! >= ratedFrom).length
  const suspect = filterDomains(domains, 'suspect').length
  const total = data.totals.domains ?? null
  const history = (data.history ?? []).flatMap((row) =>
    row.domains === undefined ? [] : [{ date: row.date, domains: row.domains }],
  )
  const growth =
    history.length > 1
      ? { from: history[0]!, to: history.at(-1)!, change: history.at(-1)!.domains - history[0]!.domains }
      : null
  const share = growth && growth.change / Math.max(1, growth.from.domains)
  const nofollow = data.totals.nofollowDomains
  const spamShare = tested.length ? suspect / tested.length : null
  const rank = authority(data.totals.rank)
  return {
    domains,
    // Null: not checked.
    lost: lostLinks(data, domains),
    // The questions use the loaded sample, so they name its size.
    sample: total !== null && total > domains.length ? { rated: domains.length, total } : null,
    total: total ?? domains.length,
    links: data.totals.links,
    strength: {
      rank,
      steps,
      strong,
      rating: !rated.length ? null : strong >= 20 ? 'good' : strong >= 3 ? 'medium' : 'bad',
    },
    growth: {
      history,
      range: growth,
      fresh: filterDomains(domains, 'fresh').length,
      rating: share === null ? null : share > 0.03 ? 'good' : share < -0.03 ? 'bad' : 'medium',
    },
    clean: {
      suspect,
      tested: tested.length,
      scores: tested.map((row) => row.spam!).sort((a, b) => a - b),
      follow: total && nofollow !== undefined ? (total - nofollow) / total : null,
      rating:
        spamShare === null ? null : spamShare < 0.15 ? 'good' : spamShare < 0.35 ? 'medium' : 'bad',
    },
    anchors: (data.anchors?.rows ?? []).map((row) => ({
      name: row.anchor,
      count: row.domains ?? row.links,
    })),
    pages: (data.pages?.rows ?? []).map((row) => ({
      name: new URL(row.url).pathname,
      count: row.domains ?? row.links,
      status: row.status ?? null,
    })),
    kinds: (data.totals.platforms ?? []).map((row) => ({ name: row.name, count: row.count })),
  } as const
}
export type BacklinkReport = ReturnType<typeof backlinkReport>
