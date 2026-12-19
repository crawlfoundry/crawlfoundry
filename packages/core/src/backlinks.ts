import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  BacklinkCheckRemoval,
  BacklinkCheckRemoved,
  BacklinkChecks,
  BacklinkMerged,
  BacklinkMergedQuery,
  BacklinkModule,
  MarketFailure,
  BacklinkPrices,
  SearchLinkImport,
  SearchLinkReceipt,
  domainKey,
  type BacklinkOrigin,
  BacklinkQuery,
  BacklinkTable,
  BacklinkTableQuery,
  BacklinkView,
  type AnchorKind,
  type BacklinkPart,
  type BacklinkPoint,
  type BacklinkSource,
  type LinkState,
  type ScoreAction,
} from '@crawlfoundry/contracts/backlinks'
import { MarketLinks, belongsTo, type MarketLink } from '@crawlfoundry/contracts/documents'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { LinkReport } from '@crawlfoundry/contracts/link-report'
import { LinkReportDocument } from '@crawlfoundry/contracts/market-reports'
import { windowEnding } from '@crawlfoundry/contracts/monitoring'
import { platformHosts } from '@crawlfoundry/contracts/competitors'
import {
  backlinks,
  competitors,
  domainProfile,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { z } from 'zod'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import {
  linkSource,
  mergeSources,
  mergedPage,
  overlapOf,
  searchSource,
  visitSource,
  type LinkEntry,
} from './backlinks-merge.ts'
import { previewMarket, storedMonths } from './market-orders.ts'
import type { StoredMonths } from './market-plan.ts'
import type { SupplierSource } from './providers/market-supplier.ts'

// The backlink situation of a domain from its saved, dated link observations
// (docs/backlinks.md). Each purchase stays one dated document, so every period
// reads the same stored days. Nothing here contacts a supplier.

const dayMs = 86400000
const today = () => new Date().toISOString().slice(0, 10)
const shift = (day: string, days: number) =>
  new Date(Date.parse(day) + days * dayMs).toISOString().slice(0, 10)
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
// The supplier ranks 0 to 1000. Rank 0 means it holds no rank for the domain, which is
// unknown and not the weakest authority (docs/backlinks.md).
const authorityOf = (rank: number | undefined) =>
  rank === undefined || rank <= 0 ? null : Math.round(clamp(rank / 10, 0, 100))

// Thresholds of the link strength (0 to 100) and its signals, as in the previous product.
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
// Rivals compared besides the own website: the most visible confirmed ones of the pool.
// More lines make the comparison unreadable and each one costs a history.
const rivalLimit = 4
// Months of a rival's or the own history bought at once.
export const historyMonths = 24
// Days of a daily series: the longest period and the one before it.
export const seriesDays = 960

type LinkReportType = LinkReport['type']
type Report<T extends LinkReportType> = Extract<LinkReport, { type: T }>
type Saved<T extends LinkReportType> = {
  date: string
  partial: boolean
  total: number | undefined
  report: Report<T>
}
type Observations = {
  reports: { [T in LinkReportType]: Saved<T>[] }
  links: (MarketLinks & { date: string })[]
}

function sort(rows: Awaited<ReturnType<typeof backlinks.linkDocuments>>, domain: string): Observations {
  const reports: Observations['reports'] = {
    linkTotals: [],
    anchors: [],
    referrers: [],
    linkPages: [],
    linkHistory: [],
    linkDays: [],
    linkChanges: [],
  }
  const links: Observations['links'] = []
  for (const row of rows) {
    if (row.kind === 'marketLinks') {
      const parsed = MarketLinks.safeParse(row.body)
      if (parsed.success && parsed.data.domain === domain) links.push(parsed.data)
      continue
    }
    const parsed = LinkReportDocument.safeParse(row.body)
    if (!parsed.success || parsed.data.domain !== domain) continue
    const { date, partial, total, report } = parsed.data
    ;(reports[report.type] as Saved<LinkReportType>[]).push({ date, partial, total, report })
  }
  return { reports, links }
}

function group<T>(list: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>()
  for (const item of list) {
    const name = key(item)
    groups.set(name, [...(groups.get(name) ?? []), item])
  }
  return groups
}
const newest = <T extends { date: string }>(list: readonly T[], upTo: string) =>
  list.find((item) => item.date <= upTo)
const before = <T extends { date: string }>(list: readonly T[], day: string) =>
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
  const domains = profile.domains ?? 0
  const links = profile.links
  if (domains === 0 && links === 0)
    return {
      total: 0,
      parts: { strength: 0, quality: null, diversity: null, momentum: null },
      action: 'earnFirstLinks' as ScoreAction,
    }
  const volume = clamp((Math.log10(1 + domains) / 4) * 100, 0, 100)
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
  const spread = links ? domains / links : null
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
  const total =
    weighted(
      (Object.keys(weights) as (keyof typeof weights)[]).map((key) => [parts[key], weights[key]]),
    ) ?? 0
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

type Read = {
  domain: string
  own: boolean
  at: string
  window: ReturnType<typeof windowEnding>
  data: Observations
}

function totalsOf(saved: Saved<'linkTotals'> | undefined) {
  const row = saved?.report.rows[0]
  if (!saved || !row) return null
  return {
    date: saved.date,
    domains: row.domains ?? null,
    links: row.links,
    authority: authorityOf(row.rank),
    nofollow: row.nofollow ?? null,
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
  if (!saved || coverage(saved) > to || (!partial && coverage(saved) > from)) return null
  let newLinks = 0
  let lostLinks = 0
  let newDomains: number | null = 0
  let lostDomains: number | null = 0
  for (const row of saved.report.rows) {
    if (row.date < from || row.date > to) continue
    newLinks += row.newLinks
    lostLinks += row.lostLinks
    newDomains = row.newDomains === undefined || newDomains === null ? null : newDomains + row.newDomains
    lostDomains =
      row.lostDomains === undefined || lostDomains === null ? null : lostDomains + row.lostDomains
  }
  return { newDomains, lostDomains, newLinks, lostLinks }
}

function days(from: string, to: string) {
  const list: string[] = []
  for (let day = from; day <= to; day = shift(day, 1)) list.push(day)
  return list
}
const monthEnd = (month: string) => {
  const [year, number] = month.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10)
}
function months(from: string, to: string) {
  const list: string[] = []
  let [year, month] = from.split('-').map(Number) as [number, number]
  for (;;) {
    const end = monthEnd(year + '-' + String(month).padStart(2, '0'))
    if (end > to) break
    if (end >= from) list.push(end)
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  return list
}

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
    target.newLinks = (target.newLinks ?? 0) + row.newLinks
    target.lostLinks = (target.lostLinks ?? 0) + row.lostLinks
    if (row.newDomains !== undefined) target.newDomains = (target.newDomains ?? 0) + row.newDomains
    if (row.lostDomains !== undefined) target.lostDomains = (target.lostDomains ?? 0) + row.lostDomains
  }
  // A covered day without a row had no change. A day or month the series does not
  // cover completely stays unknown.
  for (const p of points) {
    if ((byMonth ? p.date.slice(0, 7) + '-01' : p.date) < covered) {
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

// The twelve months up to the day read, offered beside a daily course.
function twelveMonths({ data, at }: Read) {
  return monthly(data, windowEnding(Date.parse(at) - dayMs, 365))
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

function map(read: Read) {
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

export function pageKey(url: string) {
  const parsed = URL.parse(url)
  if (!parsed) return undefined
  const path = parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/+$/u, '') || '/'
  return parsed.hostname.toLowerCase().replace(/^www\./u, '') + path
}

export function readView(read: Read, market: Market, workspaceId: WorkspaceId): BacklinkView {
  const { data, window, at } = read
  const { reports } = data
  const totalsDoc = newest(reports.linkTotals, at)
  const totals = totalsOf(totalsDoc)
  const shape = course(read)
  // The state before the period: a saved overview, else the first point of the course.
  const earlierTotals = totalsOf(before(reports.linkTotals, window.current.from))
  const first = shape?.points.find((p) => p.links !== null)
  const beforeTotals =
    earlierTotals ??
    (first && first.links !== null
      ? {
          date: first.date,
          domains: first.domains,
          links: first.links,
          authority: first.authority,
          nofollow: null,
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
  const profile = (t: NonNullable<ReturnType<typeof totalsOf>>): Profile => ({
    authority: t.authority,
    domains: t.domains,
    links: t.links,
    nofollow: t.nofollow,
    spam: t.spam,
    broken: t.broken,
    ips: t.ips,
  })
  // An error page counts only while links still point to it: count and links agree.
  const brokenPages =
    pagesDoc?.report.rows.filter((row) => (row.status ?? 0) >= 400 && row.links > 0) ?? []
  const brokenLinks = linksDoc?.links.filter((link) => (link.status ?? 0) >= 400) ?? []
  const wasted =
    pagesDoc || linksDoc
      ? pagesDoc
        ? brokenPages.reduce((sum, row) => sum + row.links, 0)
        : brokenLinks.length
      : null
  const score = totals && linkScore(profile(totals), insights(read, at, shape?.points ?? null), wasted)
  const priorScore =
    earlierTotals && linkScore(profile(earlierTotals), insights(read, earlierTotals.date, null))
  const domains = map(read)
  const spamRows = referrersDoc?.report.rows.filter((row) => row.spam !== undefined) ?? []
  const spammy = spamRows.filter((row) => (row.spam ?? 0) >= thresholds.spam)
  const steps: BacklinkView['steps'] = []
  if (domains.lost?.length)
    steps.push({
      id: 'lost',
      count: domains.lost.length,
      detail: domains.lost.filter((row) => (row.authority ?? 0) >= thresholds.lostStrong).length,
    })
  if (pagesDoc || linksDoc) {
    const count = pagesDoc ? brokenPages.length : new Set(brokenLinks.map((link) => link.to)).size
    steps.push({ id: 'broken', count, detail: wasted ?? 0 })
  }
  if (spamRows.length)
    steps.push({
      id: 'spam',
      count: spammy.length,
      detail: spammy.reduce((sum, row) => sum + row.links, 0),
    })
  let anchors: BacklinkView['anchors'] = null
  if (anchorsDoc) {
    const rows = anchorsDoc.report.rows.map((row) => ({
      ...row,
      kind: anchorKind(row.anchor, read.domain),
    }))
    const total = rows.reduce((sum, row) => sum + row.links, 0)
    const groups = (['brand', 'topic', 'url', 'generic', 'empty'] as const).map((kind) => ({
      kind,
      links: rows.filter((row) => row.kind === kind).reduce((sum, row) => sum + row.links, 0),
    }))
    const topic = rows
      .filter((row) => row.kind === 'topic' && row.anchor)
      .toSorted((a, b) => b.links - a.links)[0]
    anchors = {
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
  const redirects = summary?.types?.find((row) => row.name === 'redirect')?.count ?? null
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
  const origin =
    summary && (summary.tlds || summary.countries || summary.platforms)
      ? {
          tlds: summary.tlds ?? [],
          countries: summary.countries ?? [],
          platforms: summary.platforms ?? [],
          links: summary.links,
        }
      : null
  const pages = pagesDoc
    ? pagesDoc.report.rows
        .toSorted((a, b) => b.links - a.links)
        .slice(0, 6)
        .map((row) => ({
          url: row.url,
          links: row.links,
          domains: row.domains ?? null,
          status: row.status ?? null,
        }))
    : linksDoc
      ? [...group(linksDoc.links, (link) => link.to)]
          .map(([url, list]) => ({
            url,
            links: list.length,
            domains: new Set(list.map((link) => new URL(link.from).hostname)).size,
            status: list[0]?.status ?? null,
          }))
          .toSorted((a, b) => b.links - a.links)
          .slice(0, 6)
      : []
  const linked = new Set<string>()
  for (const row of pagesDoc?.report.rows ?? []) {
    const key = pageKey(row.url)
    if (key) linked.add(key)
  }
  for (const link of linksDoc?.links ?? []) {
    const key = pageKey(link.to)
    if (key) linked.add(key)
  }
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
    },
    course: shape,
    months: shape?.unit === 'day' ? twelveMonths(read) : null,
    score: score && {
      ...score,
      change: priorScore ? clamp(score.total - priorScore.total, -100, 100) : null,
    },
    map: domains.rows
      .toSorted(
        (a, b) => (a.state === 'lost' ? 1 : 0) - (b.state === 'lost' ? 1 : 0) || b.links - a.links,
      )
      .slice(0, 1500),
    steps,
    anchors,
    features,
    signals: {
      spam: summary?.spam ?? null,
      spamDomains: spamRows.length ? spammy.length : null,
      spamLinks: spamRows.length ? spammy.reduce((sum, row) => sum + row.links, 0) : null,
      follow: summary?.nofollow === undefined ? null : summary.links - summary.nofollow,
      links: summary?.links ?? null,
      brokenLinks: summary?.broken ?? null,
      brokenPages: summary?.brokenPages ?? null,
      redirects,
      ips: summary?.ips ?? null,
      subnets: summary?.subnets ?? null,
      domains: summary?.domains ?? null,
    },
    authority,
    origin,
    pages,
    linked: [...linked].slice(0, 3000),
    rivals: [],
  }
}

// ---------------------------------------------------------------- tables

type TableRead = Read & { query: z.output<typeof BacklinkTableQuery>; workspaceId: WorkspaceId }
const search = (text: string, ...values: (string | null | undefined)[]) =>
  !text || values.some((value) => value?.toLowerCase().includes(text.toLowerCase()))

function paged<T>(
  rows: T[],
  query: TableRead['query'],
  filters: Record<string, (row: T) => boolean>,
  keys: Record<string, (row: T) => number | string | null>,
  text: (row: T) => (string | null | undefined)[],
  fallback: string,
) {
  const counts = Object.fromEntries(
    Object.entries(filters).map(([id, test]) => [id, rows.filter(test).length]),
  )
  const matching = rows.filter(
    (row) => (filters[query.filter] ?? (() => true))(row) && search(query.text, ...text(row)),
  )
  const key = keys[query.sort ?? fallback] ?? keys[fallback]
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
  const sorted = key
    ? matching
        .map((row) => ({ row, value: key(row) }))
        .toSorted((a, b) => {
          if (a.value === null || b.value === null)
            return Number(a.value === null) - Number(b.value === null)
          const delta =
            typeof a.value === 'number' && typeof b.value === 'number'
              ? a.value - b.value
              : collator.compare(String(a.value), String(b.value))
          return query.descending ? -delta : delta
        })
        .map(({ row }) => row)
    : matching
  const pages = Math.max(1, Math.ceil(sorted.length / query.size))
  const page = Math.min(query.page, pages)
  return {
    page,
    size: query.size,
    total: sorted.length,
    counts,
    rows: sorted.slice((page - 1) * query.size, page * query.size),
  }
}

function linkRow(link: MarketLink, state: LinkState) {
  return {
    from: link.from,
    to: link.to,
    anchor: link.anchor,
    follow: link.follow,
    attributes: link.attributes ?? [],
    type: link.type ?? null,
    position: link.position ?? null,
    authority: link.authority ? Math.round((link.authority.value / link.authority.max) * 100) : null,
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

export function readTable(read: TableRead): BacklinkTable {
  const { data, at, window, query } = read
  const isNew = (first: string | null | undefined) => !!first && first >= window.current.from
  const head = (saved: { date: string; partial: boolean; total?: number | undefined } | undefined) => ({
    workspaceId: read.workspaceId,
    domain: read.domain,
    date: saved?.date ?? null,
    reported: saved?.partial && saved.total !== undefined ? saved.total : null,
  })
  if (query.table === 'domains') {
    const current = newest(data.reports.referrers, at)
    const previous = current && before(data.reports.referrers, current.date)
    const live = new Set(current?.report.rows.map((row) => row.domain))
    const toRow = (row: Report<'referrers'>['rows'][number], state: LinkState) => ({
      domain: row.domain,
      authority: authorityOf(row.rank),
      links: row.links,
      nofollow: row.nofollow ?? null,
      first: row.first ?? null,
      state,
      spam: row.spam ?? null,
      broken: row.broken ?? null,
    })
    const rows = [
      ...(current?.report.rows.map((row) => toRow(row, isNew(row.first) ? 'new' : 'active')) ?? []),
      ...(previous && !previous.partial && !current?.partial
        ? previous.report.rows.filter((row) => !live.has(row.domain)).map((row) => toRow(row, 'lost'))
        : []),
    ]
    type Row = (typeof rows)[number]
    return {
      table: 'domains',
      ...head(current),
      ...paged<Row>(
        rows,
        query,
        {
          all: () => true,
          new: (row) => row.state === 'new',
          lost: (row) => row.state === 'lost',
          strong: (row) => (row.authority ?? 0) >= thresholds.strongDomain,
          spam: (row) => (row.spam ?? 0) >= thresholds.spam,
        },
        {
          domain: (row) => row.domain,
          authority: (row) => row.authority,
          links: (row) => row.links,
          first: (row) => row.first,
          spam: (row) => row.spam,
        },
        (row) => [row.domain],
        'links',
      ),
    }
  }
  if (query.table === 'links') {
    const current = newest(data.links, at)
    const previous = current && before(data.links, current.date)
    const key = (link: MarketLink) => link.from + '\n' + link.to
    const live = new Set(current?.links.map(key))
    const rows = [
      ...(current?.links.map((link) => linkRow(link, isNew(link.first) ? 'new' : 'active')) ?? []),
      ...(previous && !previous.partial && !current?.partial
        ? previous.links.filter((link) => !live.has(key(link))).map((link) => linkRow(link, 'lost'))
        : []),
    ]
    type Row = (typeof rows)[number]
    return {
      table: 'links',
      ...head(current),
      ...paged<Row>(
        rows,
        query,
        {
          all: () => true,
          new: (row) => row.state === 'new',
          lost: (row) => row.state === 'lost',
          follow: (row) => row.follow === true,
          broken: (row) => (row.status ?? 0) >= 400,
        },
        {
          from: (row) => row.from,
          anchor: (row) => row.anchor,
          to: (row) => row.to,
          authority: (row) => row.authority,
          first: (row) => row.first,
          status: (row) => row.status,
        },
        (row) => [row.from, row.to, row.anchor, row.title],
        'authority',
      ),
    }
  }
  if (query.table === 'anchors') {
    const current = newest(data.reports.anchors, at)
    const rows =
      current?.report.rows.map((row) => ({
        anchor: row.anchor,
        kind: anchorKind(row.anchor, read.domain),
        links: row.links,
        domains: row.domains ?? null,
        nofollow: row.nofollow ?? null,
        first: row.first ?? null,
      })) ?? []
    type Row = (typeof rows)[number]
    return {
      table: 'anchors',
      ...head(current),
      ...paged<Row>(
        rows,
        query,
        {
          all: () => true,
          ...Object.fromEntries(
            (['brand', 'topic', 'url', 'generic', 'empty'] as const).map((kind) => [
              kind,
              (row: Row) => row.kind === kind,
            ]),
          ),
        },
        {
          anchor: (row) => row.anchor,
          links: (row) => row.links,
          domains: (row) => row.domains,
          first: (row) => row.first,
        },
        (row) => [row.anchor],
        'links',
      ),
    }
  }
  const current = newest(data.reports.linkPages, at)
  const rows =
    current?.report.rows.map((row) => ({
      url: row.url,
      links: row.links,
      domains: row.domains ?? null,
      nofollow: row.nofollow ?? null,
      first: row.first ?? null,
      status: row.status ?? null,
    })) ?? []
  type Row = (typeof rows)[number]
  return {
    table: 'pages',
    ...head(current),
    ...paged<Row>(
      rows,
      query,
      {
        all: () => true,
        broken: (row) => (row.status ?? 0) >= 400,
        redirect: (row) => (row.status ?? 0) >= 300 && (row.status ?? 0) < 400,
      },
      {
        url: (row) => row.url,
        links: (row) => row.links,
        domains: (row) => row.domains,
        status: (row) => row.status,
      },
      (row) => [row.url],
      'links',
    ),
  }
}

// ---------------------------------------------------------------- service

async function marketOf(tx: Tx, s: Scope): Promise<Market> {
  const { market, language } = await settings.preferences(tx, s)
  return { market, language, device: 'desktop', engine: 'google', location: null }
}

async function load(tx: Tx, s: Scope, query: BacklinkQuery, extra: readonly string[] = []) {
  const at = query.at && query.at < today() ? query.at : today()
  const rows = await backlinks.linkDocuments(tx, s, [query.domain, ...extra], at, 4)
  const read: Read = {
    domain: query.domain,
    own: query.domain === s.domain,
    at,
    window: windowEnding(Date.parse(at) - dayMs, query.span),
    data: sort(rows, query.domain),
  }
  return { read, rows }
}

async function rivalsOf(tx: Tx, s: Scope) {
  const pool = await competitors.confirmed(tx, s)
  return pool
    .toSorted(
      (a, b) => b.visibility - a.visibility || b.overlap - a.overlap || a.host.localeCompare(b.host),
    )
    .map((row) => row.host.replace(/^www\./u, ''))
    .filter(
      (host) =>
        !(platformHosts as readonly string[]).includes(host) &&
        !belongsTo(host, s.domain) &&
        !belongsTo(s.domain, host),
    )
    .filter((host, i, list) => list.indexOf(host) === i)
    .slice(0, rivalLimit)
}

// ---------------------------------------------------------------- entry

const sourceOf: Record<string, BacklinkSource> = {
  linkTotals: 'profile',
  linkDays: 'profile',
  linkChanges: 'profile',
  linkHistory: 'profile',
  referrers: 'domains',
  links: 'links',
  anchors: 'anchors',
  linkPages: 'anchors',
}
const sourceOrder: BacklinkSource[] = ['profile', 'domains', 'links', 'anchors', 'rivals']
const checkLimit = 100
const importLimit = 24

const SavedImport = z.object({
  sites: z.array(z.object({ domain: z.string(), pages: z.number().nullable() })),
  links: z.array(z.object({ from: z.string(), seen: z.string().nullable() })),
  pages: z.array(z.object({ url: z.string(), links: z.number(), domains: z.number().nullable() })),
})

// The own website's three sources, each keyed by registrable domain.
async function ownSources(tx: Tx, s: Scope) {
  const { read } = await load(tx, s, { domain: s.domain, span: 30 })
  const current = newest(read.data.reports.referrers, read.at)
  const previous = current && before(read.data.reports.referrers, current.date)
  const entries: LinkEntry[] = []
  if (current) {
    const live = new Set(current.report.rows.map((row) => row.domain))
    for (const row of current.report.rows)
      entries.push({
        domain: row.domain,
        authority: authorityOf(row.rank),
        links: row.links,
        first: row.first ?? null,
        seen: current.date,
        state: row.first && row.first >= read.window.current.from ? 'new' : 'active',
        lostAt: null,
      })
    // Lists cut by the supplier's row limit cannot prove a loss.
    if (previous && !previous.partial && !current.partial)
      for (const row of previous.report.rows)
        if (!live.has(row.domain))
          entries.push({
            domain: row.domain,
            authority: authorityOf(row.rank),
            links: row.links,
            first: row.first ?? null,
            seen: previous.date,
            state: 'lost',
            lostAt: current.date,
          })
  }
  const saved = (await backlinks.searchImports(tx, s, importLimit)).flatMap((row) => {
    const body = SavedImport.safeParse(row.body)
    return body.success ? [{ day: row.day, at: row.created_at, ...body.data }] : []
  })
  const visitor = await backlinks.visitorReferrers(tx, s)
  const searchConnected = await backlinks.sourceConnected(tx, s, 'googleSearch')
  return {
    searchConnected,
    linkDate: current?.date ?? null,
    links: linkSource(entries),
    imports: saved,
    search: searchSource(saved),
    visitor,
    visits: visitSource(visitor?.rows ?? [], s.domain, visitor?.period.to ?? null),
  }
}
type OwnSources = Awaited<ReturnType<typeof ownSources>>
const originsOf = (own: OwnSources, key: string): BacklinkOrigin[] => [
  ...(own.links.has(key) ? (['links'] as const) : []),
  ...(own.search.has(key) ? (['search'] as const) : []),
  ...(own.visits.has(key) ? (['visits'] as const) : []),
]

export function backlinkService(db: Database, supplier?: SupplierSource) {
  return {
    view(actor: Principal, id: WorkspaceId, input: BacklinkQuery) {
      const query = BacklinkQuery.parse(input)
      return moduleQuery('backlinks', db, actor, WorkspaceId.parse(id), BacklinkView, async (tx, s) => {
        const rivals = query.domain === s.domain ? await rivalsOf(tx, s) : []
        const { read, rows } = await load(tx, s, query, rivals)
        const market = await marketOf(tx, s)
        const view = readView(read, market, s.site)
        const since = shift(read.at, -Math.max(query.span, 180))
        const line = (domain: string) => {
          const history = sort(rows, domain).reports.linkHistory[0]
          return {
            domain,
            own: domain === s.domain,
            date: history?.date ?? null,
            points: (history?.report.rows ?? [])
              .filter((row) => row.date >= since)
              .slice(-40)
              .map((row) => ({ date: row.date, domains: row.domains ?? null })),
          }
        }
        const states = await backlinks.linkDays(tx, s, query.domain)
        // A failed part counts while nothing newer of it was saved.
        const failed = []
        for (const domain of [query.domain, ...rivals]) {
          const saved = sort(rows, domain).reports
          for (const row of await backlinks.linkFailures(tx, s, domain)) {
            const module = BacklinkModule.safeParse(row.module).data
            if (!module) continue
            const day = new Date(row.at).toISOString().slice(0, 10)
            const last =
              domain === query.domain
                ? view.modules[module]
                : module === 'links'
                  ? undefined
                  : saved[module][0]?.date
            if (last && last >= day) continue
            failed.push({
              domain,
              module,
              reason: MarketFailure.safeParse(row.failure).data ?? null,
              at: row.at,
            })
          }
        }
        return {
          ...view,
          opened:
            (await domainProfile.opened(tx, s, query.domain)).find((o) => o.surface === 'backlinks')
              ?.first_at ?? null,
          failed: failed.slice(0, 60),
          states: states.flatMap(({ date, modules }) =>
            date <= today()
              ? [{ date, modules: modules.flatMap((m) => BacklinkModule.safeParse(m).data ?? []) }]
              : [],
          ),
          rivals: query.domain === s.domain ? [line(query.domain), ...rivals.map(line)] : [],
        }
      })
    },
    // Every saved fetch of the website across all checked domains, newest first,
    // with the modules, the domain count, the link strength and the charged amount.
    checks(actor: Principal, id: WorkspaceId) {
      return moduleQuery(
        'backlinks',
        db,
        actor,
        WorkspaceId.parse(id),
        BacklinkChecks,
        async (tx, s) => {
          const states = (await backlinks.linkStates(tx, s, checkLimit)).filter(
            (st) => st.date <= today(),
          )
          const { canManage } = await settings.preferences(tx, s)
          const market = await marketOf(tx, s)
          const byDomain = group(states, (st) => st.domain)
          const figures = new Map<string, { domains: number | null; score: number | null }>()
          for (const [domain, list] of byDomain) {
            const rows = await backlinks.linkDocuments(tx, s, [domain], today(), list.length + 1)
            const data = sort(rows, domain)
            for (const st of list) {
              const view = readView(
                {
                  domain,
                  own: domain === s.domain,
                  at: st.date,
                  window: windowEnding(Date.parse(st.date) - dayMs, 30),
                  data,
                },
                market,
                s.site,
              )
              const listed = view.map.filter((row) => row.state !== 'lost').length
              figures.set(domain + '\n' + st.date, {
                domains: view.totals?.domains ?? (view.modules.referrers ? listed : null),
                score: view.score?.total ?? null,
              })
            }
          }
          const seen = new Set<string>()
          return {
            workspaceId: s.site,
            domain: s.domain,
            rivals: await rivalsOf(tx, s),
            canManage,
            checks: states.map((st) => {
              const latest = !seen.has(st.domain)
              seen.add(st.domain)
              const figure = figures.get(st.domain + '\n' + st.date)
              return {
                domain: st.domain,
                date: st.date,
                own: st.domain === s.domain,
                latest,
                sources: sourceOrder.filter((src) => st.modules.some((m) => sourceOf[m] === src)),
                domains: figure?.domains ?? null,
                score: figure?.score ?? null,
                costCents: canManage && st.cents ? st.cents : null,
              }
            }),
          }
        },
      )
    },
    // Deletes one saved fetch. Only people who manage the website can.
    removeCheck(actor: Principal, id: WorkspaceId, input: BacklinkCheckRemoval) {
      const { domain, date } = BacklinkCheckRemoval.parse(input)
      return moduleCommand('backlinks', db, actor, WorkspaceId.parse(id), async (tx, s) => {
        if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
        const removed = await backlinks.removeLinkState(tx, s, domain, date)
        if (!removed) throw new Fault('not_found')
        return BacklinkCheckRemoved.parse({ workspaceId: s.site, domain, date, removed })
      })
    },
    // The own website's referring domains across its sources, each exactly once.
    merged(actor: Principal, id: WorkspaceId, input: BacklinkMergedQuery) {
      const query = BacklinkMergedQuery.parse(input)
      return moduleQuery(
        'backlinks',
        db,
        actor,
        WorkspaceId.parse(id),
        BacklinkMerged,
        async (tx, s) => {
          const own = await ownSources(tx, s)
          const rows = mergeSources(own.links, own.search, own.visits)
          const newestImport = own.imports[0]
          return {
            workspaceId: s.site,
            domain: s.domain,
            sources: {
              links: { date: own.linkDate, domains: own.links.size },
              search: {
                connected: own.searchConnected,
                date: newestImport?.day ?? null,
                first: own.imports.at(-1)?.day ?? null,
                imports: own.imports.length,
                domains: own.search.size,
              },
              visits: {
                connected: !!own.visitor,
                metric: own.visitor?.metric ?? null,
                from: own.visitor?.period.from ?? null,
                to: own.visitor?.period.to ?? null,
                domains: own.visits.size,
                visits: [...own.visits.values()].reduce((n, v) => n + v.visits, 0),
              },
            },
            overlap: overlapOf(rows, own.links.size, own.search.size, own.visits.size),
            ...mergedPage(rows, query),
          }
        },
      )
    },
    // Reads or saves one Search Console link export of the own website. Free, no supplier.
    importSearch(actor: Principal, id: WorkspaceId, input: SearchLinkImport) {
      const value = SearchLinkImport.parse(input)
      if (value.date > today()) throw new Fault('invalid_request')
      const run = async (tx: Tx, s: Scope) => {
        const own = domainKey(s.domain)
        if (
          value.pages.some((p) => !belongsTo(new URL(p.url).hostname, s.domain)) ||
          value.links.some((l) => domainKey(l.from) === own)
        )
          throw new Fault('invalid_request')
        const sites = value.sites.filter((row) => domainKey(row.domain) !== own)
        const body = { sites, links: value.links, pages: value.pages }
        const fresh = searchSource([{ day: value.date, ...body }])
        const known = await ownSources(tx, s)
        const origins = (key: string) => originsOf(known, key)
        const keys = [...fresh.keys()]
        const added = keys.filter((key) => !origins(key).length).length
        if (!value.preview) {
          if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
          await backlinks.saveSearchImport(tx, s, value.date, body, keys.length)
        }
        return SearchLinkReceipt.parse({
          workspaceId: s.site,
          domain: s.domain,
          date: value.date,
          saved: !value.preview,
          domains: keys.length,
          added,
          known: keys.length - added,
          sample: [...fresh.entries()]
            .toSorted((a, b) => (b[1].pages ?? 0) - (a[1].pages ?? 0))
            .slice(0, 8)
            .map(([domain, row]) => ({
              domain,
              pages: row.pages,
              targets: sites.find((x) => domainKey(x.domain) === domain)?.targets ?? null,
              known: origins(domain),
            })),
        })
      }
      return value.preview
        ? moduleQuery('backlinks', db, actor, WorkspaceId.parse(id), SearchLinkReceipt, run)
        : moduleCommand('backlinks', db, actor, WorkspaceId.parse(id), run)
    },
    table(actor: Principal, id: WorkspaceId, input: BacklinkTableQuery) {
      const query = BacklinkTableQuery.parse(input)
      return moduleQuery('backlinks', db, actor, WorkspaceId.parse(id), BacklinkTable, async (tx, s) => {
        const { read } = await load(tx, s, query)
        const table = readTable({ ...read, query, workspaceId: s.site })
        if (table.table !== 'domains' || query.domain !== s.domain) return table
        // Source marks of the own website: which other sources know the domain too.
        const own = await ownSources(tx, s)
        return {
          ...table,
          rows: table.rows.map((row) => {
            const key = domainKey(row.domain)
            return key ? { ...row, origins: originsOf(own, key) } : row
          }),
        }
      })
    },
    prices(actor: Principal, id: WorkspaceId, input: { domain: string }) {
      const { domain } = BacklinkQuery.pick({ domain: true }).parse(input)
      return moduleQuery(
        'backlinks',
        db,
        actor,
        WorkspaceId.parse(id),
        BacklinkPrices,
        async (tx, s) => {
          const market = await marketOf(tx, s)
          const { canManage } = await settings.preferences(tx, s)
          const day = today()
          let direct = false
          const selectionOf = (target: string) => ({
            kind: 'marketLinks' as const,
            domain: target,
            market,
            from: day,
            to: day,
            page: 1,
          })
          // A link history only buys the months after the stored ones.
          const rivals = domain === s.domain ? await rivalsOf(tx, s) : []
          const months = new Map<string, StoredMonths | undefined>()
          for (const target of [domain, ...rivals])
            months.set(
              target,
              await storedMonths(
                tx,
                s,
                { selection: selectionOf(target), report: { type: 'linkHistory' } },
                supplier,
              ),
            )
          const part = (target: string, module: BacklinkModule, rows?: number): BacklinkPart[] => {
            const selection = selectionOf(target)
            const price = previewMarket(
              s,
              {
                selection,
                refresh: true,
                ...(module !== 'links' && { report: { type: module } }),
                ...(rows !== undefined && { rows }),
              },
              supplier,
              module === 'linkHistory' ? months.get(target) : undefined,
            )
            if (!price) return []
            direct ||= price.direct
            return [{ domain: target, module, rows: price.rows, maximumCents: price.maximumCents }]
          }
          // Rows a list module returns at most, as the supplier's offer states it.
          const list = (module: BacklinkModule) => part(domain, module)
          const groups: [BacklinkSource, BacklinkPart[]][] = [
            [
              'profile',
              [
                ...part(domain, 'linkTotals'),
                ...part(domain, 'linkDays', seriesDays),
                ...part(domain, 'linkChanges', seriesDays),
                ...part(domain, 'linkHistory', historyMonths),
              ],
            ],
            ['domains', list('referrers')],
            ['links', list('links')],
            ['anchors', [...list('anchors'), ...list('linkPages')]],
          ]
          // Competitors by month, and on request daily with gained and lost.
          let detail: BacklinkPart[] = []
          if (domain === s.domain) {
            groups.push(['rivals', rivals.flatMap((rival) => part(rival, 'linkHistory', historyMonths))])
            detail = rivals.flatMap((rival) => [
              ...part(rival, 'linkDays', seriesDays),
              ...part(rival, 'linkChanges', seriesDays),
            ])
          }
          return {
            workspaceId: s.site,
            domain,
            market,
            canBuy: canManage,
            direct,
            sources: groups
              .filter(([, parts]) => parts.length > 0)
              .map(([id, parts]) => {
                const listed = parts.filter((p) =>
                  ['referrers', 'links', 'anchors', 'linkPages'].includes(p.module),
                )
                return {
                  id,
                  parts,
                  maximumCents: parts.reduce((sum, p) => sum + p.maximumCents, 0),
                  rows: listed.length ? Math.min(...listed.map((p) => p.rows)) : null,
                  detail: id === 'rivals' ? detail : [],
                }
              }),
          }
        },
      )
    },
  }
}
