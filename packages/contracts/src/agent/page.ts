import { z } from 'zod'
import { UrlId } from '../access.ts'
import { RuleLocale } from '../audit-export.ts'
import { AuditRef, PageHost, PageRecordSections, recordedSections, RunRef } from './audit.ts'
import { Unmeasured } from './measurement.ts'
import { IndexedPage, PageSearch } from './search.ts'
import { MissingReason, Period } from './common.ts'
import { RankFlag } from '../rankings.ts'
import { PageBehavior, PageVisitors } from './visitors.ts'

const amount = z.int().nonnegative()
const place = z.int().positive().nullable()
const Known = { keywordId: z.uuid(), phrase: z.string(), position: place, volume: amount.nullable() }
// Bought values that may not leave the app on this way are null and named by `withheld`.
const withheld = z.array(z.enum(['volume', 'position']))
export const PageKeywords = z.strictObject({
  // Saved keywords whose newest measurement shows this page.
  total: amount,
  withheld,
  // The same month as in rankings. previous is the place of this page when it began.
  period: Period,
  items: z.array(
    z.strictObject({
      ...Known,
      previous: place,
      previousDay: z.iso.date().nullable(),
      tracked: z.boolean(),
      measuredAt: z.int().positive().nullable(),
    }),
  ),
})
export const PageRankings = z.strictObject({
  period: Period,
  // More watched keywords than listed.
  more: z.boolean(),
  withheld,
  items: z.array(
    z.strictObject({
      ...Known,
      // Places won since the period began.
      change: z.int().nullable(),
      flags: z.array(RankFlag),
      measuredAt: z.int().positive().nullable(),
    }),
  ),
})
const Absent = z.strictObject({ missing: MissingReason, source: z.null() })
// The newest 28 days of Chrome users on this page, all devices. Three of four visits were at
// least this fast. Beside the lab values of `performance`, never mixed with them.
export const PageChrome = z.strictObject({
  from: z.iso.date(),
  to: z.iso.date(),
  ...{ lcp: z.number().nullable(), inp: z.number().nullable(), cls: z.number().nullable() },
})

// Everything known about one page, in sections of choice. Measurements belong to the page
// address and always show their latest stored state, whatever run was asked for.
export const measuredSections = {
  search: z.union([PageSearch, Unmeasured]),
  index: IndexedPage,
  visitors: z.union([PageVisitors, Unmeasured]),
  behavior: z.union([PageBehavior, Unmeasured]),
  keywords: z.union([PageKeywords, Absent]),
  rankings: z.union([PageRankings, Absent]),
  chrome_speed: z.union([PageChrome, Absent]),
}
export const PageSection = z.enum([
  ...recordedSections,
  ...(['search', 'index', 'visitors', 'behavior', 'keywords', 'rankings', 'chrome_speed'] as const),
])
export type PageSection = z.infer<typeof PageSection>
export const PageDetailsQuery = z
  .strictObject({
    audit: AuditRef.optional(),
    pageId: UrlId.optional(),
    url: z.string().trim().min(1).max(2048).optional(),
    // Profile and findings when absent.
    include: z.array(PageSection).min(1).max(PageSection.options.length).optional(),
    locale: RuleLocale.optional(),
  })
  .refine((value) => !value.pageId !== !value.url)
export type PageDetailsQuery = z.infer<typeof PageDetailsQuery>
export const PageDetails = z.strictObject({
  run: RunRef,
  page: z.strictObject({ urlId: UrlId, path: z.string(), host: PageHost }),
  sections: PageRecordSections.extend(z.strictObject(measuredSections).partial().shape),
})
export type PageDetails = z.infer<typeof PageDetails>
