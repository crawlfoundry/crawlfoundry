import { z } from 'zod'
import { DomainMetrics } from './domain-report.ts'
import { normalize, PublicPage } from './keywords.ts'
import { MarketLink } from './market-link.ts'
import { belongsTo, DomainKeyword } from './market-snapshots.ts'
import { marketNames } from './market-domain.ts'
import { inTarget, MarketTarget } from './market-target.ts'

// Lists fetched for one folder, page or host name of a domain. They stay apart from the
// lists of the whole domain: other documents, no profile entries and never a loss. The
// names never start with "link", readers know the modules of a whole domain by that word.
export const TargetReportType = z.enum(['targetKeywords', 'targetPages'])
export const TargetLinkReportType = z.enum(['targetReferrers', 'targetLinks'])
export type TargetReportType = z.infer<typeof TargetReportType>
export type TargetLinkReportType = z.infer<typeof TargetLinkReportType>
export function isTargetReport(type: string): type is TargetReportType {
  return (TargetReportType.options as readonly string[]).includes(type)
}
export function isTargetLinkReport(type: string): type is TargetLinkReportType {
  return (TargetLinkReportType.options as readonly string[]).includes(type)
}
export const hasTarget = (type: string): type is TargetReportType | TargetLinkReportType =>
  isTargetReport(type) || isTargetLinkReport(type)

// An address whose path may not be published names only its host. The reader has checked
// the full one against the target before.
const cut = z.literal(true).optional()
// Also asked for an address that was already refused, so no check here may throw.
const bare = (url: string) => URL.parse(url)?.pathname === '/'
const TargetPage = DomainMetrics.safeExtend({ url: PublicPage, cut }).refine(
  (row) => !row.cut || bare(row.url),
)
export const TargetLink = MarketLink.safeExtend({ fromCut: cut, toCut: cut }).refine(
  (link) => link.lost === null && (!link.fromCut || bare(link.from)) && (!link.toCut || bare(link.to)),
)
export type TargetLink = z.infer<typeof TargetLink>

export const TargetReport = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('targetKeywords'),
    target: MarketTarget,
    // One organic hit per keyword, the one inside the target.
    rows: z
      .array(DomainKeyword.refine((row) => row.organic?.length === 1 && !row.paid))
      .max(1000)
      .refine((rows) => new Set(rows.map((row) => normalize(row.phrase))).size === rows.length),
  }),
  z.strictObject({
    type: z.literal('targetPages'),
    // One page has no list of pages.
    target: MarketTarget.refine(({ scope }) => scope !== 'page'),
    rows: z.array(TargetPage).max(1000),
  }),
])
export type TargetReport = z.infer<typeof TargetReport>

const links = z.array(TargetLink).max(1000)
export const TargetLinkReport = z.discriminatedUnion('type', [
  // The strongest link of each referring domain.
  z.strictObject({ type: z.literal('targetReferrers'), target: MarketTarget, rows: links }),
  z.strictObject({ type: z.literal('targetLinks'), target: MarketTarget, rows: links }),
])
export type TargetLinkReport = z.infer<typeof TargetLinkReport>

// Without its path only the host of an address can still be checked.
const within = (url: string, short: true | undefined, domain: string, target: MarketTarget) =>
  short ? marketNames(domain).includes(URL.parse(url)?.hostname ?? '') : inTarget(url, domain, target)
export function targetReportScope(report: TargetReport, domain: string, day: string) {
  const inside = (row: { url: string; cut?: true | undefined }) =>
    within(row.url, row.cut, domain, report.target)
  return report.type === 'targetPages'
    ? report.rows.every(inside)
    : report.rows.every(
        (row) => row.organic?.every(inside) && !row.stats?.trend.some(({ month }) => month > day),
      )
}
export function targetLinkReportScope(report: TargetLinkReport, domain: string, day: string) {
  return report.rows.every((link) => {
    // An unreadable source is no foreign one.
    const source = URL.parse(link.from)
    return (
      !!source &&
      within(link.to, link.toCut, domain, report.target) &&
      !belongsTo(source.hostname, domain) &&
      (!link.first || link.first <= day)
    )
  })
}
