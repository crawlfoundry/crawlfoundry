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
const summary = live.safeExtend({
  brokenPages: count.optional(),
  tlds: distribution.optional(),
  platforms: distribution.optional(),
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
    rows: z.array(live.safeExtend({ domain: WebsiteDomain })).max(1000),
  }),
  z.strictObject({ type: z.literal('linkPages'), rows: z.array(page).max(1000) }),
  z.strictObject({
    type: z.literal('linkHistory'),
    rows: z
      .array(month)
      .max(120)
      .refine((rows) => rows.every((row, i) => row.date > (rows[i - 1]?.date ?? ''))),
  }),
])
export type LinkReport = z.infer<typeof LinkReport>

export function linkReportScope(report: LinkReport, domain: string, day: string) {
  if (report.type === 'linkHistory')
    return report.rows.every((row) => row.date.slice(0, 7) < day.slice(0, 7))
  if (report.rows.some((row) => row.first && row.first > day)) return false
  if (report.type === 'referrers') return report.rows.every((row) => !belongsTo(row.domain, domain))
  return (
    report.type !== 'linkPages' ||
    report.rows.every((row) => belongsTo(new URL(row.url).hostname, domain))
  )
}
