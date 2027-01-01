import { sameMarket } from './documents.ts'
import { AnyLinkReportDocument, DomainReportDocument } from './market-reports.ts'
import { strictSum, type DomainReport, type DomainSegment } from './domain-report.ts'
import type { AnyLinkReport, LinkReport } from './link-report.ts'
import type { Market } from './keywords.ts'

// Market figures of a website and its competitors, derived from the saved modules of the
// domain profile (docs/competitors.md). Pure functions, no requests.

export type ReportBody = DomainReportDocument | AnyLinkReportDocument

// Market figures per domain: the newest saved module inside the period window.
export type Figures = {
  totals: Extract<ReportBody, { kind: 'domainReport' }> | null
  links: Extract<ReportBody, { kind: 'linkReport' }> | null
  pages: Extract<ReportBody, { kind: 'domainReport' }> | null
  // Organic competitors, read for the own website only.
  rivals: Extract<ReportBody, { kind: 'domainReport' }> | null
  // Monthly series of the market and of the link index.
  history: Extract<ReportBody, { kind: 'domainReport' }> | null
  linkHistory: Extract<ReportBody, { kind: 'linkReport' }> | null
}
export type DomainModule = 'totals' | 'linkTotals' | 'pages' | 'rivals' | 'history' | 'linkHistory'
export const reportModules = [
  'totals',
  'linkTotals',
  'pages',
  'history',
  'linkHistory',
] as const satisfies DomainModule[]
export const emptyFigures = (): Figures => ({
  totals: null,
  links: null,
  pages: null,
  rivals: null,
  history: null,
  linkHistory: null,
})
// Saved modules of one domain from the domain profile of the customer: the
// newest per module, from any website of the customer, keyword modules in the
// selected market and link modules from the worldwide index.
export function profileBodies(
  documents: readonly { id: string; kind: string; body: unknown }[],
  domain: string,
  market: Market,
) {
  const bodies: ReportBody[] = []
  for (const doc of documents) {
    const parsed =
      doc.kind === 'domainReport'
        ? DomainReportDocument.safeParse(doc.body)
        : doc.kind === 'linkReport'
          ? AnyLinkReportDocument.safeParse(doc.body)
          : undefined
    const body = parsed?.data
    if (!body || body.domain !== domain) continue
    if (body.kind === 'domainReport' && !sameMarket(body.market, market)) continue
    bodies.push(body)
  }
  return bodies
}

// The newest saved module per kind of one domain. Organic competitors count for the own
// website only, there the full list wins over a pool filter.
export function readFigures(bodies: readonly ReportBody[], own: boolean): Figures {
  const entry = emptyFigures()
  for (const body of bodies) {
    const type = body.report.type
    if (body.kind === 'domainReport') {
      if (type === 'totals') entry.totals ??= body
      if (type === 'pages') entry.pages ??= body
      if (type === 'history') entry.history ??= body
      if (type === 'rivals' && own) {
        const filtered = 'domains' in body.report && body.report.domains !== undefined
        const held = entry.rivals?.report
        const heldFiltered = held && 'domains' in held && held.domains !== undefined
        if (!entry.rivals || (heldFiltered && !filtered)) entry.rivals = body
      }
    } else {
      if (type === 'linkTotals') entry.links ??= body
      if (type === 'linkHistory') entry.linkHistory ??= body
    }
  }
  return entry
}

type Only<R, T> = Extract<R, { type: T }>
export function totalsRow(figures: Figures | undefined) {
  const report = figures?.totals?.report as Only<DomainReport, 'totals'> | undefined
  return report?.rows[0]
}
export function linkRow(figures: Figures | undefined) {
  const report = figures?.links?.report as Only<LinkReport, 'linkTotals'> | undefined
  return report?.rows[0]
}
export function pageRows(figures: Figures | undefined) {
  const report = figures?.pages?.report as Only<DomainReport, 'pages'> | undefined
  return report?.rows ?? []
}
export function rivalRows(figures: Figures | undefined) {
  const report = figures?.rivals?.report as Only<DomainReport, 'rivals'> | undefined
  return report?.rows ?? []
}
// Rank bands 1–3, 4–10, 11–20, 21–50 and 51–100 of the organic market keywords.
export function marketBands(figures: Figures | undefined) {
  return segmentBands(totalsRow(figures)?.organic)
}

// Saved keyword or link gaps of a domain: the newest module per rival.
export type LinkGap = Extract<AnyLinkReport, { type: 'linkGap' }>
export type KeywordGap = Extract<DomainReport, { type: 'gap' }>
export type GapReport<T> = T extends 'gap' ? KeywordGap : LinkGap
export type SavedGap<R> = { date: string; report: R; total: number | undefined; partial: boolean }
export function readGaps<T extends 'gap' | 'linkGap'>(bodies: readonly ReportBody[], type: T) {
  const gaps = new Map<string, SavedGap<GapReport<T>>>()
  for (const body of bodies) {
    const report = body.report
    if (report.type === type && 'rival' in report && !gaps.has(report.rival))
      gaps.set(report.rival, {
        date: body.date,
        report: report as GapReport<T>,
        total: body.total,
        partial: body.partial,
      })
  }
  return gaps
}

// The stored module of a kind, or null.
export function moduleOf(figures: Figures | undefined, m: DomainModule) {
  if (!figures) return null
  return m === 'linkTotals' ? figures.links : figures[m]
}
// The modules a domain lacks in the period window.
export function missing(figures: Figures | undefined, modules: readonly DomainModule[]) {
  return modules.filter((m) => !moduleOf(figures, m))
}

// Market figures of one domain: the key figures module, else the full metrics
// of the organic competitors of the own website, else the newest history month.
export type MarketRow = {
  organic?: DomainSegment | undefined
  paid?: DomainSegment | undefined
  date: string
  source: 'totals' | 'rivals' | 'history'
}
export function marketRow(
  figures: Map<string, Figures>,
  host: string,
  own: string | undefined,
): MarketRow | undefined {
  const f = figures.get(host)
  const totals = totalsRow(f)
  if (totals && f?.totals) return { ...totals, date: f.totals.date, source: 'totals' }
  const history = historyRows(f)
  const last = history.at(-1)
  const rival =
    own && own !== host ? rivalRows(figures.get(own)).find((r) => r.domain === host) : undefined
  const rivalsDate = own ? figures.get(own)?.rivals?.date : undefined
  if (rival?.full && rivalsDate && (!last || !f?.history || rivalsDate >= f.history.date))
    return { ...rival.full, date: rivalsDate, source: 'rivals' }
  if (last && f?.history)
    return { organic: last.organic, paid: last.paid, date: f.history.date, source: 'history' }
  if (rival?.full && rivalsDate) return { ...rival.full, date: rivalsDate, source: 'rivals' }
  return undefined
}
export function historyRows(figures: Figures | undefined) {
  const report = figures?.history?.report as Only<DomainReport, 'history'> | undefined
  return report?.rows ?? []
}
export function linkHistoryRows(figures: Figures | undefined) {
  const report = figures?.linkHistory?.report as Only<LinkReport, 'linkHistory'> | undefined
  return report?.rows ?? []
}
// Monthly market series: one value per month of a metric, keyed by the month.
export type MonthMetric = 'traffic' | 'keywords' | 'paid' | 'domains'
export function monthSeries(figures: Figures | undefined, metric: MonthMetric) {
  const values = new Map<string, number>()
  if (metric === 'domains') {
    for (const row of linkHistoryRows(figures))
      if (row.domains != null) values.set(row.date.slice(0, 7), row.domains)
    return values
  }
  for (const row of historyRows(figures)) {
    const v =
      metric === 'traffic'
        ? row.organic?.traffic
        : metric === 'keywords'
          ? row.organic?.keywords
          : row.paid?.traffic
    if (v != null) values.set(row.month.slice(0, 7), v)
  }
  return values
}
export function topThree(o: DomainSegment | undefined) {
  return strictSum(o, ['pos1', 'pos2_3']) ?? null
}
export function sharedTop10(o: DomainSegment | undefined) {
  return strictSum(o, ['pos1', 'pos2_3', 'pos4_10']) ?? null
}
// Rank bands 1–3, 4–10, 11–20, 21–50 and 51–100 require all parts.
export function segmentBands(o: DomainSegment | undefined) {
  const bands = [
    topThree(o),
    o?.pos4_10,
    o?.pos11_20,
    strictSum(o, ['pos21_30', 'pos31_40', 'pos41_50']),
    o?.pos51_100,
  ]
  return bands.every((value) => value != null) ? bands : undefined
}
export function bandsOf(row: MarketRow | undefined) {
  return row?.organic?.keywords == null ? undefined : segmentBands(row.organic)
}

// Days of the period over the days of an average month: monthly supplier
// estimates become an estimated sum of the period.
export function monthsOf(period: { from: string; to: string }) {
  const days = (Date.parse(period.to) - Date.parse(period.from)) / 86400000 + 1
  return Math.max(1, days) / 30.4375
}

// Authority of the link index on 0 to 100 with a status, as on the backlinks page.
export function authorityOf(rank: number | null | undefined) {
  if (rank == null) return undefined
  const value = Math.round(rank / 10)
  const tone = value >= 60 ? 'good' : value >= 30 ? 'warn' : 'bad'
  return { value, tone } as const
}

type Gaps<R> = ReadonlyMap<string, { date: string; report: R }>
// volumeDay: the day of the list the volume came from.
type GapStats = NonNullable<KeywordGap['rows'][number]['stats']> & { volumeDay?: string }
// Volume, difficulty and intent belong to the keyword and not to a rival. Of several lists the
// newest one that knows a figure counts, so every view of the gaps names the same.
export function gapStats(lists: Iterable<{ date: string; report: KeywordGap }>) {
  const found = new Map<string, GapStats>()
  for (const { date, report } of [...lists].sort((a, b) => a.date.localeCompare(b.date)))
    for (const { phrase, stats } of report.rows) {
      if (!stats) continue
      const key = phrase.toLowerCase()
      const known = Object.entries(stats).filter(([, value]) => value !== null && value !== undefined)
      found.set(key, {
        ...stats,
        ...found.get(key),
        ...(Object.fromEntries(known) as Partial<GapStats>),
        ...(typeof stats.volume === 'number' && { volumeDay: date }),
      })
    }
  return found
}
// A sum of what is known. Null when nobody knows any of it.
export const plus = (a: number | null, b: number | null | undefined) =>
  b === null || b === undefined ? a : (a ?? 0) + b
// Keywords the rivals rank for and the domain lacks, one row per keyword: shared by the
// most rivals first, then the highest volume and the most traffic.
export function keywordGapRows(gaps: Gaps<KeywordGap>, rivals: readonly string[]) {
  type Row = KeywordGap['rows'][number]
  const rows = new Map<
    string,
    {
      phrase: string
      volume: number | null
      volumeDay: string | undefined
      traffic: number | null
      stats: Row['stats']
      rivals: { host: string; position: number; url: Row['url'] }[]
    }
  >()
  const figures = gapStats(gaps.values())
  for (const host of rivals)
    for (const row of gaps.get(host)?.report.rows ?? []) {
      const key = row.phrase.toLowerCase()
      const stats = figures.get(key)
      const entry = rows.get(key) ?? {
        ...{ phrase: row.phrase, volume: stats?.volume ?? null, volumeDay: stats?.volumeDay },
        ...{ traffic: null, stats },
        rivals: [],
      }
      entry.rivals.push({ host, position: row.position, url: row.url })
      entry.traffic = plus(entry.traffic, row.traffic)
      rows.set(key, entry)
    }
  return [...rows.values()].toSorted(
    (a, b) =>
      b.rivals.length - a.rivals.length ||
      (b.volume ?? 0) - (a.volume ?? 0) ||
      (b.traffic ?? 0) - (a.traffic ?? 0) ||
      a.phrase.localeCompare(b.phrase),
  )
}
export type KeywordGapRow = ReturnType<typeof keywordGapRows>[number]
// Domains that link to rivals and not to the domain: linking to the most rivals first,
// then the strongest and those with the most links.
export function linkGapRows(gaps: Gaps<LinkGap>, rivals: readonly string[]) {
  const rows = new Map<
    string,
    {
      domain: string
      rivals: string[]
      links: number
      rank: number
      // Null while no list states it.
      spam: number | null
      first?: string
    }
  >()
  for (const host of rivals)
    for (const row of gaps.get(host)?.report.rows ?? []) {
      const entry = rows.get(row.domain) ?? {
        domain: row.domain,
        rivals: [],
        links: 0,
        rank: 0,
        spam: null,
      }
      entry.rivals.push(host)
      entry.links += row.links
      entry.rank = Math.max(entry.rank, row.rank ?? 0)
      if (row.spam !== undefined) entry.spam = Math.max(entry.spam ?? 0, row.spam)
      if (row.first && (!entry.first || row.first < entry.first)) entry.first = row.first
      rows.set(row.domain, entry)
    }
  return [...rows.values()].toSorted(
    (a, b) => b.rivals.length - a.rivals.length || b.rank - a.rank || b.links - a.links,
  )
}
export type LinkGapRow = ReturnType<typeof linkGapRows>[number]
