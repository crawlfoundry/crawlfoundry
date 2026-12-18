import { z } from 'zod'
import { Day } from './analytics.ts'
import { Description, PublicPage } from './keywords.ts'
import { belongsTo } from './market-snapshots.ts'
import { WebsiteDomain } from './settings.ts'

const count = z.int().nonnegative()
const metrics = z
  .strictObject({
    links: count,
    rank: count.max(1000).optional(),
    domains: count.optional(),
    // A domain with a nofollow link may also have followed links.
    nofollowDomains: count.optional(),
    pages: count.optional(),
    nofollow: count.optional(),
  })
  .refine(
    (row) =>
      (row.nofollow === undefined || row.nofollow <= row.links) &&
      (row.nofollowDomains === undefined ||
        row.domains === undefined ||
        row.nofollowDomains <= row.domains),
  )
const live = metrics.safeExtend({ first: Day.optional(), broken: count.optional() })
const distribution = z.array(z.strictObject({ name: Description, count })).max(10)
// 0 to 100, higher reads as more likely spam. The supplier's own scale.
const spam = z.int().min(0).max(100)
const summary = live.safeExtend({
  brokenPages: count.optional(),
  tlds: distribution.optional(),
  platforms: distribution.optional(),
  // Link attributes (nofollow, ugc, sponsored …), link types (anchor, image,
  // redirect …), places in the document and countries of the referring domains.
  attributes: distribution.optional(),
  types: distribution.optional(),
  locations: distribution.optional(),
  countries: distribution.optional(),
  ips: count.optional(),
  subnets: count.optional(),
  spam: spam.optional(),
})
const anchor = live.safeExtend({
  anchor: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
    .nullable(),
})
const page = live.safeExtend({ url: PublicPage, status: z.int().min(100).max(599).optional() })
// One day of the link index: totals at that day, or links and domains gained and lost on it.
const day = metrics.safeExtend({ date: Day.refine((value) => value >= '2019-01-01') })
const change = z.strictObject({
  date: Day.refine((value) => value >= '2019-01-01'),
  newLinks: count,
  lostLinks: count,
  newDomains: count.optional(),
  lostDomains: count.optional(),
})
const ascending = <T extends { date: string }>(rows: T[]) =>
  rows.every((row, i) => row.date > (rows[i - 1]?.date ?? ''))
const month = metrics.safeExtend({
  date: Day.refine(
    (day) => day >= '2019-01-31' && new Date(Date.parse(day) + 86400000).getUTCDate() === 1,
  ),
})

export const LinkReport = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('linkTotals'), rows: z.array(summary).length(1) }),
  z.strictObject({ type: z.literal('anchors'), rows: z.array(anchor).max(1000) }),
  z.strictObject({
    type: z.literal('referrers'),
    rows: z.array(live.safeExtend({ domain: WebsiteDomain, spam: spam.optional() })).max(1000),
  }),
  z.strictObject({ type: z.literal('linkPages'), rows: z.array(page).max(1000) }),
  z.strictObject({
    type: z.literal('linkHistory'),
    rows: z
      .array(month)
      .max(120)
      .refine((rows) => rows.every((row, i) => row.date > (rows[i - 1]?.date ?? ''))),
  }),
  z.strictObject({ type: z.literal('linkDays'), rows: z.array(day).max(1000).refine(ascending) }),
  z.strictObject({
    type: z.literal('linkChanges'),
    rows: z.array(change).max(1000).refine(ascending),
  }),
])
export type LinkReport = z.infer<typeof LinkReport>

export function linkReportScope(report: LinkReport, domain: string, day: string) {
  if (report.type === 'linkHistory')
    return report.rows.every((row) => row.date.slice(0, 7) < day.slice(0, 7))
  // Daily series end with the last complete day.
  if (report.type === 'linkDays' || report.type === 'linkChanges')
    return report.rows.every((row) => row.date < day)
  if (report.rows.some((row) => row.first && row.first > day)) return false
  if (report.type === 'referrers') return report.rows.every((row) => !belongsTo(row.domain, domain))
  return (
    report.type !== 'linkPages' ||
    report.rows.every((row) => belongsTo(new URL(row.url).hostname, domain))
  )
}

// Link gap: referring domains that link to the rival but not to the domain.
// A module of its own, kept apart from LinkReport so link evidence lists stay unchanged.
export const LinkGapReport = z.strictObject({
  type: z.literal('linkGap'),
  rival: WebsiteDomain,
  rows: z.array(live.safeExtend({ domain: WebsiteDomain, spam: spam.optional() })).max(1000),
})
export type LinkGapReport = z.infer<typeof LinkGapReport>
export const AnyLinkReport = z.union([LinkReport, LinkGapReport])
export type AnyLinkReport = z.infer<typeof AnyLinkReport>

export function linkGapScope(report: LinkGapReport, domain: string, day: string) {
  return (
    !belongsTo(report.rival, domain) &&
    !belongsTo(domain, report.rival) &&
    report.rows.every(
      (row) =>
        (!row.first || row.first <= day) &&
        !belongsTo(row.domain, domain) &&
        !belongsTo(row.domain, report.rival),
    )
  )
}
export function anyLinkReportScope(report: AnyLinkReport, domain: string, day: string) {
  return report.type === 'linkGap'
    ? linkGapScope(report, domain, day)
    : linkReportScope(report, domain, day)
}
