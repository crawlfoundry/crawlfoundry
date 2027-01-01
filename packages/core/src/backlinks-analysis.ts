import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { authorityOf, pageAuthority, strongFrom } from '@crawlfoundry/contracts/backlink-check'
import {
  domainKey,
  pageKey,
  type BacklinkModule,
  type BacklinkView,
  type AnchorKind,
  type BacklinkPoint,
  type LinkState,
  type ScoreAction,
} from '@crawlfoundry/contracts/backlinks'
import { MarketLinks } from '@crawlfoundry/contracts/documents'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { LinkReport } from '@crawlfoundry/contracts/link-report'
import { LinkReportDocument } from '@crawlfoundry/contracts/market-reports'
import { windowEnding } from '@crawlfoundry/contracts/monitoring'
import { intervals } from '@crawlfoundry/contracts/periods'
import type { backlinks } from '@crawlfoundry/database'

// The backlink situation of a domain from its saved, dated link observations
// (docs/backlinks.md). Each purchase stays one dated document, so every period
// reads the same stored days. Nothing here contacts a supplier.

export const dayMs = 86400000
export const today = () => new Date().toISOString().slice(0, 10)
export const shift = (day: string, days: number) =>
  new Date(Date.parse(day) + days * dayMs).toISOString().slice(0, 10)
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
export { authorityOf, pageAuthority }

// Thresholds of the link strength (0 to 100) and its signals, as in the previous product.
// What the pages call a strong domain is strongFrom, not a limit of this calculation.
export const thresholds = {
  strong: 70,
  developing: 40,
  strongDomain: 40,
  lostStrong: 30,
  spam: 60,
  spamProfile: 40,
  dominantAnchor: 0.5,
} as const
const weights = { strength: 0.4, quality: 0.25, diversity: 0.15, momentum: 0.2 } as const

type LinkReportType = LinkReport['type']
export type Report<T extends LinkReportType> = Extract<LinkReport, { type: T }>
type Saved<T extends LinkReportType> = {
  date: string
  partial: boolean
  total: number | undefined
  report: Report<T>
  excerpt?: Excerpt
}
// The view holds only the first pages of a longer saved list.
type Excerpt = { parts: number; rows: number }
type Observations = {
  reports: { [T in LinkReportType]: Saved<T>[] }
  links: LinkList[]
  // Lists of nothing but lost links.
  lost: LinkList[]
  // The strongest link per domain or the links of one referring domain. They name links and say
  // nothing about others, so only singleLinks reads them.
  selected: LinkList[]
}
type LinkList = MarketLinks & {
  date: string
  // The saved links of the whole list.
  held: number
  excerpt?: Excerpt
  // The list names them itself as links that no longer stand.
  gone: MarketLinks['links']
}

export function sort(
  rows: Awaited<ReturnType<typeof backlinks.linkDocuments>>,
  domain: string,
): Observations {
  const reports: Observations['reports'] = {
    linkTotals: [],
    anchors: [],
    referrers: [],
    linkPages: [],
    linkHistory: [],
    linkDays: [],
    linkChanges: [],
  }
  const links: LinkList[] = []
  const lost: LinkList[] = []
  const selected: LinkList[] = []
  for (const pages of group(
    rows,
    (row) => row.workspace_id + row.list + row.kind + typeOf(row.body),
  ).values()) {
    const [row] = pages
    if (!row) continue
    if (row.kind === 'marketLinks') {
      const read = pages.flatMap((page) => {
        const parsed = MarketLinks.safeParse(page.body)
        return parsed.success && parsed.data.domain === domain ? [parsed.data] : []
      })
      const [first] = read
      if (!first) continue
      const rows = once(
        read.flatMap((page) => page.links),
        linkKey,
      )
      const lists = first.linkScope ? selected : lostOnly(row, first) ? lost : links
      lists.push({
        ...first,
        ...sizeOf(row, read),
        held: row.stored,
        links: rows.filter((link) => !link.lost),
        gone: rows.filter((link) => link.lost),
      })
      continue
    }
    const read = pages.flatMap((page) => {
      const parsed = LinkReportDocument.safeParse(page.body)
      return parsed.success && parsed.data.domain === domain ? [parsed.data] : []
    })
    if (!read[0]) continue
    const report = joined(read.map((page) => page.report))
    ;(reports[report.type] as Saved<LinkReportType>[]).push({ ...sizeOf(row, read), report })
  }
  return { reports, links, lost, selected }
}

export const linkKey = ({ from, to }: { from: string; to: string }) => from + '\n' + to
// As data.domain_module names a saved list. A thinned one keeps what the whole list was.
const lostOnly = ({ thinned }: LinkRow, list: MarketLinks & { delivery?: unknown }) =>
  !!list.lostOnly ||
  (!thinned &&
    list.delivery !== 'purchase' &&
    list.links.length > 0 &&
    list.links.every((link) => !!link.lost))

// Every single link the saved lists name up to a day, each once. The newest list that names it
// says whether it still stands. That a list does not name it proves a loss only between two whole
// lists of the domain.
export function singleLinks({ links, lost, selected }: Observations, at: string) {
  const current = newest(links, at)
  const previous = current && before(links, current.date)
  const whole = (list?: LinkList) => !!list && !list.partial
  const gone = newest(lost, at)
  const lists = [
    ...(current ? [current] : []),
    // A whole list that is as new already holds every link of a selection that still stands.
    ...selected.filter(({ date }) => date <= at && !(whole(current) && current && current.date >= date)),
    ...(gone ? [gone] : []),
  ].toSorted((a, b) => b.date.localeCompare(a.date))
  const found = new Map<string, { link: MarketLinks['links'][number]; lost: boolean }>()
  const add = (rows: MarketLinks['links'], isLost: boolean) => {
    for (const link of rows)
      if (!found.has(linkKey(link))) found.set(linkKey(link), { link, lost: isLost })
  }
  for (const list of lists) {
    add(list.links, false)
    add(list.gone, true)
  }
  if (previous && whole(previous) && whole(current)) add(previous.links, true)
  return {
    current,
    date: current?.date ?? lists[0]?.date ?? null,
    // The newest list that names a standing link.
    day: lists.find((list) => list.links.length)?.date ?? null,
    links: [...found.values()],
  }
}

export type Beside = Pick<Observations, 'lost' | 'selected'>
// What the lost links and the selections name beside a long list of that day, each link once. A
// newer list knows better than the long one whether a link stands.
export function besides({ lost, selected }: Beside, at: string, day: string) {
  const gone = newest(lost, at)
  const lists = [...selected.filter(({ date }) => date <= at), ...(gone ? [gone] : [])].toSorted(
    (a, b) => b.date.localeCompare(a.date),
  )
  const found = new Map<string, { link: MarketLinks['links'][number]; lost: boolean; newer: boolean }>()
  for (const { links, gone, date } of lists)
    for (const [rows, isLost] of [[links, false] as const, [gone, true] as const])
      for (const link of rows)
        if (!found.has(linkKey(link)))
          found.set(linkKey(link), { link, lost: isLost, newer: date > day })
  return found
}

type LinkRow = Awaited<ReturnType<typeof backlinks.linkDocuments>>[number]
const typeOf = (body: unknown) =>
  (body as { report?: { type?: string } } | null)?.report?.type ?? 'links'
// A list of one page says itself how complete it is. A longer one is whole only when every
// saved page was read and nothing is missing.
function sizeOf(row: LinkRow, read: { partial: boolean; total?: number | undefined }[]) {
  if (row.thinned) return { date: row.day, total: row.total ?? undefined, partial: !row.whole }
  const total = row.total ?? undefined
  const all = read.length === row.parts
  return {
    date: row.day,
    total: row.parts === 1 ? read[0]?.total : total,
    partial: row.parts === 1 && row.page === 1 ? !!read[0]?.partial : !all || !row.whole,
    ...(!all && { excerpt: { parts: row.parts, rows: row.stored } }),
  }
}
// The pages of a supplier can overlap. Every entry counts once.
function once<T>(rows: T[], key: (row: T) => string | null) {
  const seen = new Set<string | null>()
  return rows.filter((row) => !seen.has(key(row)) && seen.add(key(row)))
}
function joined(pages: LinkReport[]): LinkReport {
  const [first] = pages
  if (!first) throw new Error('A list has a page')
  if (pages.length === 1) return first
  if (first.type === 'referrers') {
    const rows = pages.flatMap((page) => (page.type === 'referrers' ? page.rows : []))
    return { ...first, rows: once(rows, (row) => row.domain) }
  }
  if (first.type === 'anchors') {
    const rows = pages.flatMap((page) => (page.type === 'anchors' ? page.rows : []))
    return { ...first, rows: once(rows, (row) => row.anchor) }
  }
  if (first.type === 'linkPages') {
    const rows = pages.flatMap((page) => (page.type === 'linkPages' ? page.rows : []))
    return { ...first, rows: once(rows, (row) => row.url) }
  }
  return first
}

export function group<T>(list: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>()
  for (const item of list) {
    const name = key(item)
    groups.set(name, [...(groups.get(name) ?? []), item])
  }
  return groups
}
export const newest = <T extends { date: string }>(list: readonly T[], upTo: string) =>
  list.find((item) => item.date <= upTo)
export const before = <T extends { date: string }>(list: readonly T[], day: string) =>
  list.find((item) => item.date < day)

// ---------------------------------------------------------------- anchors

const twoLevel = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'co.at',
  'or.at',
  'com.au',
  'co.nz',
  'co.jp',
  'com.br',
  'com.mx',
  'com.tr',
  'co.za',
  'co.in',
])
// The name part of a domain: shop.crawl-foundry.co.uk reads as crawl-foundry.
export function brandLabel(domain: string) {
  const labels = domain
    .toLowerCase()
    .replace(/^www\./u, '')
    .split('.')
    .filter(Boolean)
  if (labels.length <= 1) return labels[0] ?? ''
  const index =
    twoLevel.has(labels.slice(-2).join('.')) && labels.length >= 3
      ? labels.length - 3
      : labels.length - 2
  return labels[index] ?? ''
}
const generic = new Set([
  'hier',
  'hier klicken',
  'klicken',
  'klicken sie hier',
  'mehr',
  'mehr erfahren',
  'mehr lesen',
  'weiterlesen',
  'weiter',
  'zur website',
  'zur webseite',
  'website',
  'webseite',
  'homepage',
  'link',
  'quelle',
  'besuchen',
  'jetzt ansehen',
  'here',
  'click here',
  'click',
  'read more',
  'learn more',
  'more',
  'more info',
  'visit',
  'visit website',
  'visit site',
  'source',
  'this',
  'this site',
  'this page',
  'details',
])
const squash = (value: string) => value.replace(/[^\p{L}\p{N}]+/gu, '')
// What an anchor text is made of, relative to the linked domain.
export function anchorKind(anchor: string | null, domain: string): AnchorKind {
  const text = (anchor ?? '').trim().toLowerCase()
  if (!text) return 'empty'
  if (/^https?:\/\//u.test(text) || /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]\S*)?$/u.test(text)) return 'url'
  const brand = squash(brandLabel(domain))
  if (brand.length >= 3 && squash(text).includes(brand)) return 'brand'
  if (generic.has(text.replace(/[\s.!…»>→]+$/u, ''))) return 'generic'
  return 'topic'
}

// ---------------------------------------------------------------- score

type Profile = {
  authority: number | null
  domains: number | null
  links: number
  nofollow: number | null
  spam: number | null
  broken: number | null
  ips: number | null
}
type Insights = { strongShare: number | null; topAnchorShare: number | null; growth: number | null }

function weighted(parts: readonly (readonly [number | null, number])[]) {
  let sum = 0
  let weight = 0
  for (const [value, share] of parts) {
    if (value === null) continue
    sum += value * share
    weight += share
  }
  return weight ? Math.round(sum / weight) : null
}

// Link strength 0 to 100 from strength 40 %, quality 25 %, diversity 15 % and
// momentum 20 %. A part that cannot be measured drops out of the weighting.
// wasted: links that point to error pages by the target page list, when one is
// saved. It decides the redirect advice so the advice and the next step agree.
export function linkScore(profile: Profile, insights: Insights, wasted: number | null = null) {
  const { domains, links } = profile
  if ((domains === null || domains === 0) && links === 0)
    return {
      total: 0,
      parts: { strength: 0, quality: null, diversity: null, momentum: null },
      action: 'earnFirstLinks' as ScoreAction,
    }
  const volume = domains === null ? null : clamp((Math.log10(1 + domains) / 4) * 100, 0, 100)
  const strength = weighted([
    [profile.authority, 0.5],
    [volume, 0.5],
  ])
  const followShare = profile.nofollow === null || !links ? null : (links - profile.nofollow) / links
  const brokenShare = profile.broken === null || !links ? null : profile.broken / links
  const quality = weighted([
    [followShare === null ? null : clamp(followShare / 0.6, 0, 1) * 100, 0.3],
    [profile.spam === null ? null : clamp(1 - profile.spam / 60, 0, 1) * 100, 0.3],
    [insights.strongShare === null ? null : clamp(insights.strongShare / 0.25, 0, 1) * 100, 0.3],
    [brokenShare === null ? null : clamp(1 - brokenShare * 4, 0, 1) * 100, 0.1],
  ])
  const spread = links && domains !== null ? domains / links : null
  const networks = profile.ips === null || !domains ? null : profile.ips / domains
  const anchor = insights.topAnchorShare
  const diversity = weighted([
    [spread === null ? null : clamp(spread / 0.2, 0, 1) * 100, 0.4],
    [networks === null ? null : clamp(networks / 0.7, 0, 1) * 100, 0.3],
    [anchor === null ? null : clamp(1 - Math.max(0, anchor - 0.3) / 0.5, 0, 1) * 100, 0.3],
  ])
  const momentum =
    insights.growth === null ? null : Math.round(clamp(50 + insights.growth * 250, 0, 100))
  const parts = { strength, quality, diversity, momentum }
  const total = weighted(
    (Object.keys(weights) as (keyof typeof weights)[]).map((key) => [parts[key], weights[key]]),
  )
  if (total === null) return null
  let action: ScoreAction = 'keepMomentum'
  if (
    wasted === null ? brokenShare !== null && profile.broken !== null && profile.broken >= 2 : wasted > 0
  )
    action = 'fixBrokenTargets'
  else if ((profile.spam ?? 0) >= thresholds.spamProfile) action = 'reviewSpam'
  else if (momentum !== null && momentum < 35) action = 'stopLosses'
  else if (anchor !== null && anchor > thresholds.dominantAnchor) action = 'diversifyAnchors'
  else if (strength !== null && strength < thresholds.strong) action = 'buildAuthority'
  return { total, parts, action }
}

// ---------------------------------------------------------------- reading

export type Read = {
  domain: string
  own: boolean
  at: string
  window: ReturnType<typeof windowEnding>
  data: Observations
}

export function totalsOf(saved: Saved<'linkTotals'> | undefined) {
  const row = saved?.report.rows[0]
  if (!saved || !row) return null
  return {
    date: saved.date,
    domains: row.domains ?? null,
    links: row.links,
    authority: authorityOf(row.rank),
    nofollow: row.nofollow ?? null,
    nofollowDomains: row.nofollowDomains ?? null,
    broken: row.broken ?? null,
    brokenPages: row.brokenPages ?? null,
    spam: row.spam ?? null,
    ips: row.ips ?? null,
    subnets: row.subnets ?? null,
  }
}

// First day a daily series covers: the purchase asked for `total` days before its date.
const coverage = (saved: { date: string; total: number | undefined; report: { rows: unknown[] } }) =>
  shift(saved.date, -(saved.total ?? saved.report.rows.length))

// Gained and lost links in a window. partial counts from the first covered day when
// the series starts inside the window, otherwise such a window has no answer.
function changesIn(saved: Saved<'linkChanges'> | undefined, from: string, to: string, partial = false) {
  if (!saved || saved.date <= from || coverage(saved) > to || coverage(saved) >= saved.date) return null
  if (!partial && (coverage(saved) > from || saved.date <= to)) return null
  let newLinks = 0
  let lostLinks = 0
  let newDomains: number | null = 0
  let lostDomains: number | null = 0
  for (const row of saved.report.rows) {
    if (row.date < from || row.date > to || row.date >= saved.date || row.date < coverage(saved))
      continue
    newLinks += row.newLinks
    lostLinks += row.lostLinks
    newDomains = row.newDomains === undefined || newDomains === null ? null : newDomains + row.newDomains
    lostDomains =
      row.lostDomains === undefined || lostDomains === null ? null : lostDomains + row.lostDomains
  }
  return { newDomains, lostDomains, newLinks, lostLinks }
}

const days = (from: string, to: string) => intervals({ from, to }, 'day').map((day) => day.from)
// The last days of the months that end inside.
const months = (from: string, to: string) =>
  intervals({ from, to }, 'month')
    .map((month) => month.to)
    .filter((day) => shift(day, 1).endsWith('-01'))

const emptyPoint = (date: string): BacklinkPoint => ({
  date,
  domains: null,
  links: null,
  authority: null,
  newDomains: null,
  lostDomains: null,
  newLinks: null,
  lostLinks: null,
})

// Adds the links and domains gained and lost per day or month to the points.
function withChanges(data: Observations, points: BacklinkPoint[], byMonth: boolean) {
  const changes = data.reports.linkChanges[0]
  if (!changes) return points
  const covered = coverage(changes)
  const index = new Map(points.map((p, i) => [byMonth ? p.date.slice(0, 7) : p.date, i]))
  for (const row of changes.report.rows) {
    const i = index.get(byMonth ? row.date.slice(0, 7) : row.date)
    const target = i === undefined ? undefined : points[i]
    if (!target) continue
    // A missing domain count on any reported day makes that monthly count unknown.
    const add = (sum: number | null, value: number | undefined) =>
      value === undefined || (target.newLinks !== null && sum === null) ? null : (sum ?? 0) + value
    target.newDomains = add(target.newDomains, row.newDomains)
    target.lostDomains = add(target.lostDomains, row.lostDomains)
    target.newLinks = (target.newLinks ?? 0) + row.newLinks
    target.lostLinks = (target.lostLinks ?? 0) + row.lostLinks
  }
  // A covered day without a row had no change. A day or month the series does not
  // cover completely stays unknown.
  for (const p of points) {
    if (p.date >= changes.date || (byMonth ? p.date.slice(0, 7) + '-01' : p.date) < covered) {
      p.newLinks = p.lostLinks = p.newDomains = p.lostDomains = null
    } else if (p.newLinks === null) {
      p.newLinks = 0
      p.lostLinks = 0
    }
  }
  return points
}

function course({ data, window }: Read) {
  // A daily series that starts inside the period still draws its days. Days
  // before it stay empty, the monthly view sits beside it.
  const daily = data.reports.linkDays[0]
  if (daily && coverage(daily) <= shift(window.current.to, -13)) {
    const rows = new Map(daily.report.rows.map((row) => [row.date, row]))
    const fill = (from: string, to: string) =>
      days(from, to).map((date) => {
        const row = rows.get(date)
        return {
          ...emptyPoint(date),
          ...(row && {
            domains: row.domains ?? null,
            links: row.links,
            authority: authorityOf(row.rank),
          }),
        }
      })
    const previous = coverage(daily) <= window.previous.from
    return {
      unit: 'day' as const,
      points: withChanges(data, fill(window.current.from, window.current.to), false),
      previous: previous ? withChanges(data, fill(window.previous.from, window.previous.to), false) : [],
    }
  }
  return monthly(data, window)
}

// The monthly course of a window from the link history, null without a known month.
function monthly(data: Observations, window: Read['window']) {
  const history = data.reports.linkHistory[0]
  if (!history) return null
  const rows = new Map(history.report.rows.map((row) => [row.date, row]))
  // At least the month that ends before the period, so a short period still has a line.
  const fill = (from: string, to: string) =>
    months(shift(from, -31), to).map((date) => {
      const row = rows.get(date)
      return {
        ...emptyPoint(date),
        ...(row && { domains: row.domains ?? null, links: row.links, authority: authorityOf(row.rank) }),
      }
    })
  const points = withChanges(data, fill(window.current.from, window.current.to), true)
  const earlier = withChanges(data, fill(window.previous.from, window.previous.to), true)
  const known = (list: BacklinkPoint[]) => list.some((p) => p.links !== null)
  if (!known(points)) return null
  return {
    unit: 'month' as const,
    points,
    previous: known(earlier) && earlier.length === points.length ? earlier : [],
  }
}

// End on the last completed calendar month, including when a daily series is absent.
function historyCourse({ data, at }: Read) {
  const end = Date.parse(at.slice(0, 7) + '-01') - dayMs
  const course = monthly(data, windowEnding(end, 731))
  return course && { ...course, points: course.points.slice(-24), previous: course.previous.slice(-24) }
}

// The last 24 months of one domain as its newest history has them, for the comparison.
export function monthLine({ reports }: Observations, at: string) {
  const history = reports.linkHistory[0]
  const rows = history?.report.rows.filter((row) => row.date <= at).slice(-24) ?? []
  return {
    date: history?.date ?? null,
    points: rows.map((row) => ({
      ...{ date: row.date, domains: row.domains ?? null, links: row.links },
      authority: authorityOf(row.rank),
    })),
  }
}

type Totals = NonNullable<ReturnType<typeof totalsOf>>
type ScoreFacts = readonly [Profile, Insights]
function scoreFacts(read: Read, t: Totals, upTo: string, points: BacklinkPoint[] | null): ScoreFacts {
  const profile = {
    authority: t.authority,
    domains: t.domains,
    links: t.links,
    nofollow: t.nofollow,
    spam: t.spam,
    broken: t.broken,
    ips: t.ips,
  }
  return [profile, insights(read, upTo, points)]
}
// Which figures of a check are known, in a fixed order.
const measured = (facts: ScoreFacts) =>
  facts.flatMap((part) => Object.values(part).map((value) => value !== null)).join()

// The check before the period grows within its own window. Two checks compare only when
// the same figures were measured in both.
function scoreChange(read: Read, facts: ScoreFacts, total: number, earlier: Totals | null) {
  if (!earlier) return null
  const { from, to } = read.window.current
  const span = (Date.parse(to) - Date.parse(from)) / dayMs + 1
  const window = windowEnding(Date.parse(earlier.date) - dayMs, span)
  const prior = scoreFacts(read, earlier, earlier.date, course({ ...read, window })?.points ?? null)
  if (measured(facts) !== measured(prior)) return null
  const previous = linkScore(...prior)
  return previous && clamp(total - previous.total, -100, 100)
}

function insights(read: Read, upTo: string, growthFrom: BacklinkPoint[] | null): Insights {
  const referrers = newest(read.data.reports.referrers, upTo)
  const anchors = newest(read.data.reports.anchors, upTo)
  const rated = referrers?.report.rows.filter((row) => authorityOf(row.rank) !== null) ?? []
  const strongShare = rated.length
    ? rated.filter((row) => (authorityOf(row.rank) ?? 0) >= thresholds.strongDomain).length /
      rated.length
    : null
  const anchorLinks = anchors?.report.rows.reduce((sum, row) => sum + row.links, 0) ?? 0
  const top = anchors?.report.rows.reduce((max, row) => Math.max(max, row.links), 0) ?? 0
  const known = growthFrom?.filter((p) => p.domains !== null) ?? []
  const first = known[0]?.domains
  const last = known.at(-1)?.domains
  const growth =
    first === undefined || first === null || last === undefined || last === null || known.length < 2
      ? null
      : (last - first) / Math.max(10, first)
  return { strongShare, topAnchorShare: anchorLinks ? top / anchorLinks : null, growth }
}

export function map(read: Pick<Read, 'at' | 'data'> & { window: { current: { from: string } } }) {
  const { reports } = read.data
  const current = newest(reports.referrers, read.at)
  if (!current) return { rows: [], lost: null }
  const previous = before(reports.referrers, current.date)
  const live = new Set(current.report.rows.map((row) => row.domain))
  const state = (first: string | undefined): LinkState =>
    first && first >= read.window.current.from ? 'new' : 'active'
  const rows = current.report.rows.map((row) => ({
    domain: row.domain,
    authority: authorityOf(row.rank),
    first: row.first ?? null,
    links: row.links,
    state: state(row.first),
    ...(row.broken !== undefined && { broken: row.broken }),
    spam: (row.spam ?? 0) >= thresholds.spam,
  }))
  // Lists cut by the supplier's row limit cannot prove a loss.
  const lost =
    previous && !previous.partial && !current.partial
      ? previous.report.rows
          .filter((row) => !live.has(row.domain))
          .map((row) => ({
            domain: row.domain,
            authority: authorityOf(row.rank),
            first: row.first ?? null,
            links: row.links,
            state: 'lost' as const,
            spam: (row.spam ?? 0) >= thresholds.spam,
            ...(row.broken !== undefined && { broken: row.broken }),
          }))
      : null
  return { rows: [...rows, ...(lost ?? [])], lost }
}

const placeNames: Record<string, string> = {
  article: 'content',
  main: 'content',
  section: 'content',
  aside: 'sidebar',
  footer: 'footer',
  nav: 'navigation',
  header: 'header',
}
const typeNames: Record<string, string> = { anchor: 'text', image: 'image', redirect: 'redirect' }
function regroup(list: { name: string; count: number }[] | undefined, names: Record<string, string>) {
  const sums = new Map<string, number>()
  for (const { name, count } of list ?? []) {
    const key = names[name] ?? 'other'
    sums.set(key, (sums.get(key) ?? 0) + count)
  }
  return [...sums].map(([name, count]) => ({ name, count })).toSorted((a, b) => b.count - a.count)
}

export { pageKey }

type LinkSummary = Report<'linkTotals'>['rows'][number]

function anchorOverview(
  anchorsDoc: Saved<'anchors'> | undefined,
  domain: string,
): BacklinkView['anchors'] {
  if (!anchorsDoc) return null
  const rows = anchorsDoc.report.rows.map((row) => ({
    ...row,
    kind: anchorKind(row.anchor, domain),
  }))
  const total = rows.reduce((sum, row) => sum + row.links, 0)
  const groups = (['brand', 'topic', 'url', 'generic', 'empty'] as const).map((kind) => ({
    kind,
    links: rows.filter((row) => row.kind === kind).reduce((sum, row) => sum + row.links, 0),
  }))
  const topic = rows
    .filter((row) => row.kind === 'topic' && row.anchor)
    .toSorted((a, b) => b.links - a.links)[0]
  return {
    total,
    distinct: anchorsDoc.total ?? rows.length,
    groups,
    top: topic ? { anchor: topic.anchor ?? '', links: topic.links, kind: 'topic' } : null,
    leaders: rows
      .filter((row) => row.anchor)
      .toSorted((a, b) => b.links - a.links)
      .slice(0, 3)
      .map((row) => ({ anchor: row.anchor ?? '', links: row.links, kind: row.kind })),
    risk:
      topic && total
        ? Math.round(clamp(topic.links / total / thresholds.dominantAnchor, 0, 1) * 100)
        : 0,
  }
}

function profileFeatures(summary: LinkSummary | undefined) {
  const features =
    summary && (summary.attributes || summary.types || summary.locations)
      ? {
          attributes: [
            ...(summary.nofollow !== undefined
              ? [{ name: 'follow', count: Math.max(0, summary.links - summary.nofollow) }]
              : []),
            ...(summary.attributes ?? []).filter((row) =>
              ['nofollow', 'ugc', 'sponsored'].includes(row.name),
            ),
          ].toSorted((a, b) => b.count - a.count),
          types: regroup(summary.types, typeNames),
          locations: regroup(summary.locations, placeNames),
          links: summary.links,
        }
      : null
  const origin =
    summary && (summary.tlds || summary.countries || summary.platforms)
      ? {
          tlds: summary.tlds ?? [],
          countries: summary.countries ?? [],
          platforms: summary.platforms ?? [],
          links: summary.links,
        }
      : null
  return { features, origin }
}

function referrerOverview(referrersDoc: Saved<'referrers'> | undefined) {
  const listed = referrersDoc?.report.rows ?? []
  const rated = listed.filter((row) => authorityOf(row.rank) !== null)
  const values = rated.map((row) => authorityOf(row.rank) ?? 0).toSorted((a, b) => a - b)
  const authority = values.length
    ? {
        buckets: Array.from(
          { length: 10 },
          (_, i) => values.filter((v) => Math.min(9, Math.floor(v / 10)) === i).length,
        ),
        median: values[Math.floor((values.length - 1) / 2)] ?? 0,
        domains: values.length,
        unrated: listed.length - values.length,
      }
    : null
  const spamRows = listed.filter((row) => row.spam !== undefined)
  const spammy = spamRows.filter((row) => (row.spam ?? 0) >= thresholds.spam)
  const spamDomains = spamRows.length ? spammy.length : null
  const spamLinks = spamRows.length ? spammy.reduce((sum, row) => sum + row.links, 0) : null
  return { authority, spamDomains, spamLinks }
}

function profileSignals(
  summary: LinkSummary | undefined,
  spamDomains: number | null,
  spamLinks: number | null,
): BacklinkView['signals'] {
  const redirects = summary?.types?.find((row) => row.name === 'redirect')?.count ?? null
  return {
    spam: summary?.spam ?? null,
    spamDomains,
    spamLinks,
    follow: summary?.nofollow === undefined ? null : summary.links - summary.nofollow,
    links: summary?.links ?? null,
    brokenLinks: summary?.broken ?? null,
    brokenPages: summary?.brokenPages ?? null,
    redirects,
    ips: summary?.ips ?? null,
    subnets: summary?.subnets ?? null,
    domains: summary?.domains ?? null,
  }
}

// A missing status cannot establish a total, even if the other links work.
export function brokenCount(links: readonly { status?: number | null | undefined }[]) {
  if (!links.length || links.some((link) => link.status == null)) return null
  return links.filter((link) => (link.status ?? 0) >= 400).length
}

export function brokenPage(row: { broken: number | null; status: number | null; links: number }) {
  return (row.broken ?? 0) > 0 || ((row.status ?? 0) >= 400 && row.links > 0)
}

export function targetPages(data: Observations, at: string) {
  const report = newest(data.reports.linkPages, at)
  if (report)
    return report.report.rows.map((row) => ({
      url: row.url,
      authority: authorityOf(row.rank),
      broken: row.broken ?? (row.status === undefined ? null : row.status >= 400 ? row.links : 0),
      links: row.links,
      domains: row.domains ?? null,
      nofollow: row.nofollow ?? null,
      first: row.first ?? null,
      status: row.status ?? null,
    }))
  const active = singleLinks(data, at).links.flatMap(({ link, lost }) => (lost ? [] : [link]))
  return [...group(active, (link) => link.to)].map(([url, list]) => ({
    url,
    links: list.length,
    domains: new Set(list.map((link) => domainKey(link.from) ?? new URL(link.from).hostname)).size,
    status:
      list.find((link) => (link.status ?? 0) >= 400)?.status ??
      list.find((link) => link.status !== undefined)?.status ??
      null,
    nofollow: list.some((link) => link.follow === null)
      ? null
      : list.filter((link) => !link.follow).length,
    first: list.flatMap((link) => link.first ?? []).sort()[0] ?? null,
    authority: null,
    broken: brokenCount(list),
  }))
}

function linkedPages(
  pagesDoc: Saved<'linkPages'> | undefined,
  linksDoc: Observations['links'][number] | undefined,
) {
  const linked = new Set<string>()
  for (const row of pagesDoc?.report.rows ?? []) {
    const key = pageKey(row.url)
    if (key) linked.add(key)
  }
  for (const link of linksDoc?.links ?? []) {
    const key = pageKey(link.to)
    if (key) linked.add(key)
  }
  return [...linked].slice(0, 3000)
}

export function unmatchedPages(clicked: string[], targets: { url: string }[]) {
  const missing = new Set(clicked)
  for (const { url } of targets) {
    const key = pageKey(url)
    if (key) missing.delete(key)
    if (!missing.size) break
  }
  return [...missing]
}

export function readView(read: Read, market: Market, workspaceId: WorkspaceId): BacklinkView {
  const { data, window, at } = read
  const { reports } = data
  const totalsDoc = newest(reports.linkTotals, at)
  const totals = totalsOf(totalsDoc)
  const shape = course(read)
  // The state before the period: a saved overview, else the first point of the course, else the
  // first overview saved within the period.
  const first = shape?.points.find((p) => p.links !== null)
  const earlierTotals = totalsOf(
    before(reports.linkTotals, window.current.from) ??
      (first ? undefined : reports.linkTotals.findLast((list) => totals && list.date < totals.date)),
  )
  const beforeTotals =
    earlierTotals ??
    (first && first.links !== null
      ? {
          date: first.date,
          domains: first.domains,
          links: first.links,
          authority: first.authority,
          nofollow: null,
          nofollowDomains: null,
          broken: null,
          brokenPages: null,
          spam: null,
          ips: null,
          subnets: null,
        }
      : null)
  const changesDoc = reports.linkChanges[0]
  const currentChanges = changesIn(changesDoc, window.current.from, window.current.to, true)
  const changesSince =
    changesDoc && coverage(changesDoc) > window.current.from ? coverage(changesDoc) : null
  const linksDoc = newest(data.links, at)
  const pagesDoc = newest(reports.linkPages, at)
  const anchorsDoc = newest(reports.anchors, at)
  const referrersDoc = newest(reports.referrers, at)
  const summary = totalsDoc?.report.rows[0]
  const targets = targetPages(data, at)
  const brokenPages = targets.filter(brokenPage)
  const wasted = pagesDoc || linksDoc ? brokenPages.reduce((sum, row) => sum + row.links, 0) : null
  const facts = totals && scoreFacts(read, totals, at, shape?.points ?? null)
  const score = facts && linkScore(...facts, wasted)
  const domains = map(read)
  const { authority, spamDomains, spamLinks } = referrerOverview(referrersDoc)
  const steps: BacklinkView['steps'] = []
  if (domains.lost?.length)
    steps.push({
      id: 'lost',
      count: domains.lost.length,
      detail: domains.lost.filter((row) => (row.authority ?? 0) >= strongFrom).length,
    })
  if (pagesDoc || linksDoc) {
    const count = brokenPages.length
    steps.push({ id: 'broken', count, detail: wasted ?? 0 })
  }
  if (spamDomains !== null && spamLinks !== null)
    steps.push({ id: 'spam', count: spamDomains, detail: spamLinks })
  const anchors = anchorOverview(anchorsDoc, read.domain)
  const { features, origin } = profileFeatures(summary)
  const pages = targets
    .toSorted((a, b) => b.links - a.links)
    .slice(0, 6)
    .map(({ url, links, domains, status, broken }) => ({ url, links, domains, status, broken }))
  const linked = linkedPages(pagesDoc, linksDoc)
  const modules: Partial<Record<BacklinkModule, string>> = {}
  for (const [type, list] of Object.entries(reports) as [LinkReportType, { date: string }[]][]) {
    const saved = newest(list, at)
    if (saved) modules[type] = saved.date
  }
  if (linksDoc) modules.links = linksDoc.date
  return {
    failed: [],
    opened: null,
    workspaceId,
    domain: read.domain,
    own: read.own,
    market,
    period: window.current,
    previous: window.previous,
    modules,
    states: [],
    totals,
    before: beforeTotals,
    changes: currentChanges && {
      current: currentChanges,
      previous: changesIn(changesDoc, window.previous.from, window.previous.to),
      since: changesSince,
      ...(changesDoc && changesDoc.date <= window.current.to && { until: shift(changesDoc.date, -1) }),
    },
    course: shape,
    months: historyCourse(read),
    score: facts && score && { ...score, change: scoreChange(read, facts, score.total, earlierTotals) },
    map: domains.rows
      .toSorted(
        (a, b) => (a.state === 'lost' ? 1 : 0) - (b.state === 'lost' ? 1 : 0) || b.links - a.links,
      )
      .slice(0, 1500),
    steps,
    anchors,
    features,
    signals: profileSignals(summary, spamDomains, spamLinks),
    authority,
    origin,
    pages,
    linked,
    partialTargets: !!(pagesDoc?.partial || linksDoc?.partial),
    rivals: [],
  }
}
