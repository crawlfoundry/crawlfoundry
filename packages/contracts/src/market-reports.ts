import { z } from 'zod'
import { Day } from './analytics.ts'
import { DomainReport } from './domain-report.ts'
import { Description, Market } from './keywords.ts'
import { AnyLinkReport, LinkReport, anyLinkReportScope, linkReportScope } from './link-report.ts'
import { belongsTo } from './market-snapshots.ts'
import { WebsiteDomain } from './settings.ts'
import { marketDomain } from './market-domain.ts'
import { MarketTarget } from './market-target.ts'
import {
  hasTarget,
  isTargetLinkReport,
  targetLinkReportScope,
  TargetLinkReport,
  TargetLinkReportType,
  targetReportScope,
  TargetReport,
  TargetReportType,
} from './target-report.ts'

// Each module is a separate purchase with its own consent, reuse and receipt.
// Paid search keywords stay a domain snapshot with paid hits and their own source.
export const DomainReportType = z.enum(['totals', 'history', 'pages', 'rivals', 'gap', 'lostKeywords'])
export const LinkReportType = z.enum([
  'linkTotals',
  'anchors',
  'referrers',
  'linkPages',
  'linkHistory',
  'linkDays',
  'linkChanges',
])
// The link gap is bought and stored like a link module, but read on its own.
export const LinkGapType = z.literal('linkGap')
export const DocumentReportType = z.enum([
  ...DomainReportType.options,
  ...LinkReportType.options,
  LinkGapType.value,
  ...TargetReportType.options,
  ...TargetLinkReportType.options,
])
export type DocumentReportType = z.infer<typeof DocumentReportType>
export const MarketReportType = z.enum([
  ...DomainReportType.options,
  'paid',
  ...LinkReportType.options,
  LinkGapType.value,
  ...TargetReportType.options,
  ...TargetLinkReportType.options,
])
export type MarketReportType = z.infer<typeof MarketReportType>

// A pool filter asks only for up to ten named domains, sorted and lowercase,
// so the same filter always buys and reuses the same module.
export const RivalFilter = z
  .array(WebsiteDomain)
  .min(1)
  .max(10)
  .refine((list) => list.every((domain, i) => i === 0 || domain > (list[i - 1] ?? '')))
export const MarketReport = z
  .strictObject({
    type: MarketReportType,
    rival: WebsiteDomain.optional(),
    domains: RivalFilter.optional(),
    target: MarketTarget.optional(),
  })
  .refine(
    (report) =>
      (report.type === 'gap' || report.type === 'linkGap') === (report.rival !== undefined) &&
      (report.domains === undefined || report.type === 'rivals') &&
      hasTarget(report.type) === (report.target !== undefined) &&
      (report.type !== 'targetPages' || report.target?.scope !== 'page'),
  )
export type MarketReport = z.infer<typeof MarketReport>
// The report of a request. Compared domains count without www, like the target itself.
// Saved plans and documents keep their spelling and use MarketReport.
export const RequestedReport = MarketReport.overwrite((report) => ({
  ...report,
  ...(report.rival && { rival: marketDomain(report.rival) }),
  ...(report.domains && { domains: [...new Set(report.domains.map(marketDomain))].sort() }),
}))

export function isLinkReport(type: string): type is LinkReport['type'] {
  return (LinkReportType.options as readonly string[]).includes(type)
}
export function isDomainReport(type: string): type is DomainReport['type'] {
  return (DomainReportType.options as readonly string[]).includes(type)
}
export function isAnyLinkReport(type: string): type is AnyLinkReport['type'] {
  return isLinkReport(type) || type === 'linkGap'
}
export function reportKind(type: MarketReportType) {
  return isAnyLinkReport(type) || isTargetLinkReport(type)
    ? ('marketLinks' as const)
    : ('domainSnapshot' as const)
}
export function reportFits(kind: 'domainSnapshot' | 'marketLinks', report?: MarketReport) {
  return !report || reportKind(report.type) === kind
}

// Neutral customer labels. The paid label also separates reuse of paid snapshots.
export const reportSource = {
  totals: 'Domain overview',
  history: 'Domain history',
  pages: 'Top pages',
  rivals: 'Competitors',
  gap: 'Keyword gap',
  paid: 'Paid keywords',
  lostKeywords: 'Lost keywords',
  linkTotals: 'Link overview',
  anchors: 'Anchors',
  referrers: 'Referring domains',
  linkPages: 'Linked pages',
  linkHistory: 'Link history',
  linkDays: 'Daily links',
  linkChanges: 'New and lost links',
  linkGap: 'Link gap',
  targetKeywords: 'Keywords of a part',
  targetPages: 'Top pages of a part',
  targetReferrers: 'Strongest link per domain',
  targetLinks: 'Links to a part',
} as const satisfies Record<MarketReportType, string>

export const defaultHistoryMonths = { history: 18, linkHistory: 12 } as const

// Completed calendar months up to the month before `day`.
export function completedMonths(type: 'history' | 'linkHistory', day: string) {
  const [year, month] = Day.parse(day).split('-').map(Number) as [number, number]
  const start = type === 'history' ? 2020 * 12 + 10 : 2019 * 12 + 1
  return Math.max(0, Math.min(120, year * 12 + month - start))
}

// Complete days before `day` back to the first day of the link index.
export function completedDays(day: string) {
  return Math.max(0, Math.min(1000, (Date.parse(Day.parse(day)) - Date.parse('2019-01-01')) / 86400000))
}

// Upper bound for one purchase. Every module, including both histories, stays
// within the operator's approved row limit. A history is also bounded by the
// completed months, so the smaller limit always wins.
export function reportRowLimit(type: MarketReportType, operatorRows: number, day: string) {
  const approved = Number.isInteger(operatorRows) ? Math.max(0, Math.min(1000, operatorRows)) : 0
  if (type === 'totals' || type === 'linkTotals') return Math.min(1, approved)
  if (type === 'history' || type === 'linkHistory') return Math.min(completedMonths(type, day), approved)
  if (type === 'linkDays' || type === 'linkChanges') return Math.min(completedDays(day), approved)
  return approved
}

export function domainReportScope(report: DomainReport, domain: string, day: string) {
  switch (report.type) {
    case 'history':
      return report.rows.every((row) => row.month.slice(0, 7) < day.slice(0, 7))
    case 'lostKeywords':
      return report.rows.every((row) => row.url === null || belongsTo(new URL(row.url).hostname, domain))
    case 'pages':
      return report.rows.every((row) => belongsTo(new URL(row.url).hostname, domain))
    case 'rivals':
      return report.rows.every(
        (row) => row.domain !== domain && (!report.domains || report.domains.includes(row.domain)),
      )
    case 'gap':
      return (
        !belongsTo(report.rival, domain) &&
        !belongsTo(domain, report.rival) &&
        report.rows.every((row) => !row.stats?.trend.some(({ month }) => month > day))
      )
    case 'totals':
      return true
  }
}

const info = {
  domain: WebsiteDomain,
  date: Day,
  market: Market,
  partial: z.boolean(),
  source: Description,
  total: z.int().nonnegative().optional(),
}
const domainFields = { kind: z.literal('domainReport'), ...info, report: DomainReport }
const linkFields = { kind: z.literal('linkReport'), ...info, report: LinkReport }
const delivery = { delivery: z.literal('purchase') }
type Info = { domain: string; date: string; total?: number | undefined }
const counted = (row: Info, rows: readonly unknown[]) =>
  row.total === undefined || row.total >= rows.length
const domainValid = (row: Info & { report: DomainReport }) =>
  counted(row, row.report.rows) && domainReportScope(row.report, row.domain, row.date)
const linkValid = (row: Info & { report: LinkReport }) =>
  counted(row, row.report.rows) && linkReportScope(row.report, row.domain, row.date)

// Link gap deliveries and documents share the link report kind with a wider report.
const anyLinkFields = { kind: z.literal('linkReport'), ...info, report: AnyLinkReport }
const anyLinkValid = (row: Info & { report: AnyLinkReport }) =>
  counted(row, row.report.rows) && anyLinkReportScope(row.report, row.domain, row.date)
export const AnyLinkReportDelivery = z.strictObject(anyLinkFields).refine(anyLinkValid)
export const AnyLinkReportDocument = z
  .strictObject({ ...anyLinkFields, ...delivery })
  .refine(anyLinkValid)
export type AnyLinkReportDocument = z.infer<typeof AnyLinkReportDocument>

// Lists of one folder, page or host name.
const targetFields = { kind: z.literal('targetReport'), ...info, report: TargetReport }
const targetLinkFields = { kind: z.literal('targetLinkReport'), ...info, report: TargetLinkReport }
const targetValid = (row: Info & { report: TargetReport }) =>
  counted(row, row.report.rows) && targetReportScope(row.report, row.domain, row.date)
const targetLinkValid = (row: Info & { report: TargetLinkReport }) =>
  counted(row, row.report.rows) && targetLinkReportScope(row.report, row.domain, row.date)
export const TargetReportDelivery = z.strictObject(targetFields).refine(targetValid)
export const TargetLinkReportDelivery = z.strictObject(targetLinkFields).refine(targetLinkValid)
export const TargetReportDocument = z.strictObject({ ...targetFields, ...delivery }).refine(targetValid)
export type TargetReportDocument = z.infer<typeof TargetReportDocument>
export const TargetLinkReportDocument = z
  .strictObject({ ...targetLinkFields, ...delivery })
  .refine(targetLinkValid)
export type TargetLinkReportDocument = z.infer<typeof TargetLinkReportDocument>

// A supplier delivery before publication. Only a purchase can add the marker.
export const DomainReportDelivery = z.strictObject(domainFields).refine(domainValid)
export const LinkReportDelivery = z.strictObject(linkFields).refine(linkValid)
export const MarketReportDelivery = z.discriminatedUnion('kind', [
  DomainReportDelivery,
  AnyLinkReportDelivery,
  TargetReportDelivery,
  TargetLinkReportDelivery,
])
export type MarketReportDelivery = z.infer<typeof MarketReportDelivery>

export const DomainReportDocument = z.strictObject({ ...domainFields, ...delivery }).refine(domainValid)
export type DomainReportDocument = z.infer<typeof DomainReportDocument>
export const LinkReportDocument = z.strictObject({ ...linkFields, ...delivery }).refine(linkValid)
export type LinkReportDocument = z.infer<typeof LinkReportDocument>
