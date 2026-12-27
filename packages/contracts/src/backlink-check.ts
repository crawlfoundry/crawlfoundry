import type { LinkState } from './backlinks.ts'
import type { MarketLink } from './documents.ts'
import type { LinkReport } from './link-report.ts'
import { belongsTo } from './market-snapshots.ts'
import type { TargetLink } from './target-report.ts'

type Rows<T extends LinkReport['type']> = Extract<LinkReport, { type: T }>['rows']
export type BacklinkCheck = {
  domain: string
  date: string
  totals: Rows<'linkTotals'>[number] | undefined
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
// Rank zero means the supplier has no rating.
export const authorityOf = (rank: number | undefined | null) =>
  rank == null || rank <= 0 ? null : Math.round(Math.min(rank / 10, 100))
export const pageAuthority = ({ authority }: MarketLink) =>
  authority && authority.value > 0 ? Math.round((authority.value / authority.max) * 100) : null
// One stored link as the lists show it. What was not delivered stays null.
export function linkRow(link: MarketLink | TargetLink, state: LinkState) {
  return {
    from: link.from,
    to: link.to,
    ...('fromCut' in link && link.fromCut && { fromCut: link.fromCut }),
    ...('toCut' in link && link.toCut && { toCut: link.toCut }),
    anchor: link.anchor,
    follow: link.follow,
    attributes: link.attributes ?? [],
    type: link.type ?? null,
    position: link.position ?? null,
    authority: pageAuthority(link),
    domainAuthority: authorityOf(link.domainRank),
    first: link.first,
    seen: link.seen ?? null,
    state,
    status: link.status ?? null,
    spam: link.spam ?? null,
    title: link.title ?? null,
    before: link.before ?? null,
    after: link.after ?? null,
    outbound: link.outbound ?? null,
    country: link.country ?? null,
  }
}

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
          authority: authorityOf(link.domainRank) ?? entry?.authority ?? null,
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
      authority: authorityOf(row.rank),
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
      authority: authorityOf(best.domainRank),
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

// Every loaded link of its own, the strongest page first. Lost ones have a list of their own.
export function singleLinks(data: BacklinkCheck) {
  const since = daysBefore(data.date, freshDays)
  return (data.links?.rows ?? [])
    .filter((link) => !link.lost && !belongsTo(new URL(link.from).hostname, data.domain))
    .map((link) => linkRow(link, link.first && link.first >= since ? 'new' : 'active'))
    .sort(
      (a, b) =>
        (b.authority ?? -1) - (a.authority ?? -1) ||
        (b.domainAuthority ?? -1) - (a.domainAuthority ?? -1),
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
  const total = data.totals?.domains ?? null
  const history = (data.history ?? []).flatMap((row) =>
    row.domains === undefined ? [] : [{ date: row.date, domains: row.domains }],
  )
  const growth =
    history.length > 1
      ? { from: history[0]!, to: history.at(-1)!, change: history.at(-1)!.domains - history[0]!.domains }
      : null
  const share = growth && growth.change / Math.max(1, growth.from.domains)
  const nofollow = data.totals?.nofollowDomains
  const checked = domains.filter((row) => row.follow !== null)
  const spamShare = tested.length ? suspect / tested.length : null
  const rank = authorityOf(data.totals?.rank)
  return {
    domains,
    // Null: not checked.
    lost: lostLinks(data, domains),
    // The questions use the loaded sample, so they name its size.
    sample: total !== null && total > domains.length ? { rated: domains.length, total } : null,
    total: total ?? (data.totals?.links === 0 ? 0 : null),
    links: data.totals?.links ?? null,
    strength: {
      rank,
      steps,
      strong,
      rated: rated.length,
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
      followSample: checked.length
        ? { count: checked.length, share: checked.filter((row) => row.follow).length / checked.length }
        : null,
      // A domain may have both kinds of links. Totals give only a lower bound.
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
    kinds: (data.totals?.platforms ?? []).map((row) => ({ name: row.name, count: row.count })),
  } as const
}
export type BacklinkReport = ReturnType<typeof backlinkReport>
