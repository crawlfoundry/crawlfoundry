import { ownerOf, sameMarket, type DocumentInfo, type Stored } from '@crawlfoundry/contracts/documents'
import type { DomainReport, DomainSegment } from '@crawlfoundry/contracts/domain-report'
import { isFresh } from '@crawlfoundry/contracts/domain-profile'
import { rivalLimit, type Market } from '@crawlfoundry/contracts/keywords'
import {
  isAnyLinkReport,
  isLinkReport,
  reportKind,
  reportRowLimit,
  type DocumentReportType,
  type DomainReportDocument,
  type AnyLinkReportDocument,
  type MarketReport,
  type MarketReportType,
} from '@crawlfoundry/contracts/market-reports'
import { targetKey } from '@crawlfoundry/contracts/market-target'
import {
  hasTarget,
  isTargetLinkReport,
  isTargetReport,
  type TargetLinkReportType,
  type TargetReportType,
} from '@crawlfoundry/contracts/target-report'
import type { Search } from './context.ts'
import { rankGroups } from './domain-overview-data.ts'
import { overlaps } from './domains-data.ts'
import { comparisonGroup } from './domains-rival-data.ts'
import { targetSearch } from './target-search.ts'

export { reportKind }
export type ReportType = MarketReportType
// Paid results arrive as an ordinary domain snapshot. All other modules have their own document.
// Lists of a folder or page belong to the views that show the chosen part.
export type BodyType = Exclude<DocumentReportType, TargetReportType | TargetLinkReportType>
export type ReportRequest = MarketReport
export type ReportBody = DomainReportDocument | AnyLinkReportDocument
export type ReportScope = { domain: string; market: Market; from: string; to: string }

export const reportNames = {
  totals: 'mrTotals',
  history: 'mrHistory',
  pages: 'mrPages',
  rivals: 'mrRivals',
  gap: 'mrGap',
  paid: 'mrPaid',
  linkTotals: 'mrLinkTotals',
  linkHistory: 'mrLinkHistory',
  anchors: 'mrAnchors',
  referrers: 'mrReferrers',
  linkPages: 'mrLinkPages',
  linkDays: 'mrLinkDays',
  linkChanges: 'mrLinkChanges',
  linkGap: 'mrLinkGap',
  targetKeywords: 'tgKeywordList',
  targetPages: 'tgPageList',
  targetReferrers: 'tgReferrerList',
  targetLinks: 'tgLinkList',
} as const satisfies Record<ReportType, string>
export const reportHints = {
  totals: 'mrTotalsHint',
  history: 'mrHistoryHint',
  pages: 'mrPagesHint',
  rivals: 'mrRivalsHint',
  gap: 'mrGapHint',
  paid: 'mrPaidHint',
  linkTotals: 'mrLinkTotalsHint',
  linkHistory: 'mrLinkHistoryHint',
  anchors: 'mrAnchorsHint',
  referrers: 'mrReferrersHint',
  linkPages: 'mrLinkPagesHint',
  linkDays: 'mrLinkDaysHint',
  linkChanges: 'mrLinkChangesHint',
  linkGap: 'mrLinkGapHint',
  targetKeywords: 'tgListHint',
  targetPages: 'tgListHint',
  targetReferrers: 'tgReferrerListHint',
  targetLinks: 'tgListHint',
} as const satisfies Record<ReportType, string>

export const documentKind = (type: ReportType) =>
  type === 'paid'
    ? ('domainSnapshot' as const)
    : isTargetReport(type)
      ? ('targetReport' as const)
      : isTargetLinkReport(type)
        ? ('targetLinkReport' as const)
        : isAnyLinkReport(type)
          ? ('linkReport' as const)
          : ('domainReport' as const)
export const sameReport = (a: ReportRequest | undefined, b: ReportRequest | undefined) =>
  a?.type === b?.type &&
  a?.rival === b?.rival &&
  (a?.target && targetKey(a.target)) === (b?.target && targetKey(b.target))
// The feature that must be enabled before a saved module can open.
export const reportOwner = (type: ReportType) => ownerOf[documentKind(type)]

// A purchased module opens in the domain overview of its own target, market and period.
// Paid keywords are a domain snapshot. Every other module opens its exact saved document.
// Link lists of a folder or page open in the backlinks, the only view that shows them.
export function reportLink(
  report: ReportRequest,
  id: string,
  { domain, market }: { domain: string; market: Market },
  zeit: Search['zeit'],
): { path: '/domain' | '/backlinks'; search: Search } {
  if (isTargetLinkReport(report.type))
    return {
      path: '/backlinks',
      search: {
        blDomain: domain,
        zeit,
        ...targetSearch(report.target),
        blTable: report.type === 'targetReferrers' ? 'domains' : 'links',
      },
    }
  const target: Search = {
    term: domain,
    kwMarket: market.market,
    kwLanguage: market.language,
    kwDevice: market.device,
    kwLocation: market.location ?? undefined,
    zeit,
  }
  if (report.type === 'paid')
    return {
      path: '/domain',
      search: { ...target, marketDoc: id, ansicht: 'daten', status: 'paid', filter: 'hits' },
    }
  if (hasTarget(report.type))
    return { path: '/domain', search: { ...target, ...targetSearch(report.target) } }
  return {
    path: '/domain',
    search: {
      ...target,
      ansicht: isLinkReport(report.type) ? 'links' : report.type === 'pages' ? 'seiten' : undefined,
      reportDoc: id,
      modul: report.type,
    },
  }
}

// Only a direct account or the simulator lets people choose the row count.
export function rowLimit(type: ReportType | undefined, maxRows: number | undefined, now = Date.now()) {
  if (maxRows === undefined) return undefined
  return type ? reportRowLimit(type, maxRows, new Date(now).toISOString().slice(0, 10)) : maxRows
}

const month = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1
const label = (index: number) => Math.floor(index / 12) + '-' + String((index % 12) + 1).padStart(2, '0')

// Missing months stay visible as gaps instead of being interpolated.
export function monthly<T>(rows: readonly T[], day: (row: T) => string) {
  const first = rows[0]
  const last = rows.at(-1)
  if (!first || !last) return []
  const found = new Map(rows.map((row) => [day(row).slice(0, 7), row]))
  const series: { month: string; row: T | null }[] = []
  for (let i = month(day(first)); i <= month(day(last)); i++)
    series.push({ month: label(i), row: found.get(label(i)) ?? null })
  return series
}

const segmentKeys = [
  'pos1',
  'pos2_3',
  'pos4_10',
  'pos11_20',
  'pos21_30',
  'pos31_40',
  'pos41_50',
  'pos51_100',
] as const
export function segmentGroups(segment: DomainSegment | undefined) {
  return rankGroups.map((group, i) => ({ ...group, count: segment?.[segmentKeys[i] ?? 'pos1'] }))
}

function strictSum(segment: DomainSegment | undefined, keys: readonly SegmentKey[]) {
  let total = 0
  for (const key of keys) {
    const value = segment?.[key]
    if (value === undefined) return undefined
    total += value
  }
  return total
}
type SegmentKey = (typeof segmentKeys)[number]

// A top 10 count needs all three underlying groups. A partial sum would understate it.
export const topTen = (segment: DomainSegment | undefined) =>
  strictSum(segment, ['pos1', 'pos2_3', 'pos4_10'])

// The position groups of the ranking views. Each needs every underlying count.
export const positionStack = [
  { id: 'top3', label: '1–3', keys: ['pos1', 'pos2_3'] },
  { id: 'top10', label: '4–10', keys: ['pos4_10'] },
  { id: 'top20', label: '11–20', keys: ['pos11_20'] },
  { id: 'further', label: '21–100', keys: ['pos21_30', 'pos31_40', 'pos41_50', 'pos51_100'] },
] as const satisfies readonly { id: string; label: string; keys: readonly SegmentKey[] }[]

export const stackValues = (segment: DomainSegment | undefined) =>
  positionStack.map(({ keys }) => strictSum(segment, keys))

// Sums only known parts. A month with some unknown parts is partial, one without any stays empty.
export function stackTotal(values: readonly (number | undefined)[]) {
  const known = values.filter((value) => value !== undefined)
  return {
    total: known.length ? known.reduce((a, b) => a + b, 0) : undefined,
    partial: known.length > 0 && known.length < values.length,
  }
}

type RivalRow = Extract<DomainReport, { type: 'rivals' }>['rows'][number]

// The overlap relates to the competitor's organic total from the same row. Without a known,
// positive and at least equal total there is no share.
export function rivalShare({ intersections, full }: RivalRow) {
  const base = full?.organic?.keywords
  if (intersections === undefined || base === undefined || base === 0 || intersections > base)
    return undefined
  return { shared: intersections, base, ratio: intersections / base }
}

// Values on the shared keywords only. A top 10 count above the overlap is inconsistent.
export function sharedSide(segment: DomainSegment | undefined, intersections: number | undefined) {
  const top = topTen(segment)
  return {
    traffic: segment?.traffic,
    top10: top !== undefined && (intersections === undefined || top <= intersections) ? top : undefined,
  }
}

// The comparison holds up to rivalLimit domains besides the website. A foreign target and the
// current group come first. Hosts that overlap the website or the group are left out.
export function comparisonBase(own: string, target: string, current: string | undefined) {
  const linked = current ? (comparisonGroup(current, own) ?? []) : []
  const group: string[] = []
  for (const name of [target, ...linked])
    if (group.length < rivalLimit && !overlaps(name, [own, ...group])) group.push(name)
  return group
}

export function joinable(domain: string, own: string, base: readonly string[]) {
  return !overlaps(domain, [own, ...base])
}

export type TableSort = { column: string; descending: boolean }
type SortValue = number | string | null | undefined
const missing = (value: SortValue) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (typeof value === 'number' && Number.isNaN(value))

// Searches and orders every loaded row before paging. Without a sort the saved order stays.
// Numbers compare numerically and missing values stay last in both directions.
export function arrangeRows<T>(
  rows: readonly T[],
  {
    query = '',
    text,
    key,
    descending = false,
    locale,
  }: {
    query?: string
    text?: (row: T) => (string | null | undefined)[]
    key?: ((row: T) => SortValue) | undefined
    descending?: boolean
    locale: string
  },
): T[] {
  const needle = query.trim().toLocaleLowerCase(locale)
  const found =
    needle && text
      ? rows.filter((row) =>
          text(row).some((value) => value?.toLocaleLowerCase(locale).includes(needle)),
        )
      : [...rows]
  if (!key) return found
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' })
  return found
    .map((row) => ({ row, value: key(row) }))
    .toSorted((a, b) => {
      if (missing(a.value) || missing(b.value))
        return Number(missing(a.value)) - Number(missing(b.value))
      const delta =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? a.value - b.value
          : collator.compare(String(a.value), String(b.value))
      return descending ? -delta : delta
    })
    .map(({ row }) => row)
}

// Keeps the current page inside the matching rows after a search, sort or new report.
export const pageWithin = (page: number, total: number, size: number) =>
  Math.min(Math.max(1, page), Math.max(1, Math.ceil(total / size)))

export function catalogEntries(items: DocumentInfo[], type: BodyType) {
  return items
    .filter((item) => item.kind === documentKind(type) && item.reportType === type)
    .toSorted(
      (a, b) =>
        (b.snapshot?.date ?? '').localeCompare(a.snapshot?.date ?? '') || b.updatedAt - a.updatedAt,
    )
}

// The schema already checks each module's own scope. Accept only the exact workspace,
// document, target, market, period and module.
export function reportBody(
  doc: Stored,
  workspaceId: string,
  id: string,
  type: BodyType,
  scope: ReportScope,
): ReportBody | null {
  const { body } = doc
  if (
    doc.workspaceId !== workspaceId ||
    doc.id !== id ||
    doc.kind !== body.kind ||
    (body.kind !== 'domainReport' && body.kind !== 'linkReport') ||
    body.kind !== documentKind(type) ||
    body.report.type !== type ||
    body.domain !== scope.domain ||
    (body.kind === 'domainReport' && !sameMarket(body.market, scope.market)) ||
    // A reused module of the domain profile may predate the period while it is fresh.
    (body.date < scope.from && !isFresh(type, false, body.date, scope.to)) ||
    body.date > scope.to
  )
    return null
  return body
}
