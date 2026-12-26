import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import type { PeriodName } from './agent/common.ts'
import { shortText } from './documents.ts'
import { GoogleReport, type PeriodStep } from './monitoring.ts'
import { SourceFailure } from './sources.ts'

// Figures of the own website from Bing Webmaster Tools (docs/public/bing.md). They stand
// beside Search Console and are never added to it or shown as search volume.
const time = z.int().positive()
const count = z.int().min(0)
const day = z.iso.date()
export const BingConnection = z.strictObject({
  workspaceId: WorkspaceId,
  // The operator stored the access for sign-ins at Bing.
  configured: z.boolean(),
  connection: z
    .strictObject({
      // The website as Bing spells it.
      address: z.url(),
      // false: whoever signed in may no longer manage this website.
      signedIn: z.boolean(),
      // This person may read with the stored sign-in.
      usable: z.boolean(),
      fetchedAt: time.nullable(),
      failure: SourceFailure.nullable(),
      loading: z.boolean(),
      // The first and the last stored day with clicks and impressions.
      from: day.nullable(),
      to: day.nullable(),
    })
    .nullable(),
})
export type BingConnection = z.infer<typeof BingConnection>
// shared: other managers of the organization may use this sign-in for their websites.
export const BingLogin = z.strictObject({ shared: z.boolean() })
export type BingLogin = z.infer<typeof BingLogin>
export const bingSignIn = 'https://www.bing.com/webmasters/OAuth/authorize'
export const BingStart = z.strictObject({
  url: z.url().refine((value) => {
    const { origin, pathname, username, password, hash } = new URL(value)
    return origin + pathname === bingSignIn && !username && !password && !hash
  }),
})
// How the browser comes back from Bing. missing: this account has no such verified website.
export const BingOutcome = z.enum(['connected', 'cancelled', 'failed', 'missing'])
export type BingOutcome = z.infer<typeof BingOutcome>

export const BingDay = z.strictObject({
  day,
  clicks: count.nullable(),
  impressions: count.nullable(),
  // Pages in the index of Bing and links to the website it knows.
  indexed: count.nullable(),
  links: count.nullable(),
  crawled: count.nullable(),
  errors: count.nullable(),
  // Blocked by robots.txt.
  blocked: count.nullable(),
})
export type BingDay = z.infer<typeof BingDay>
export const BingRowKind = z.enum(['query', 'page'])
export type BingRowKind = z.infer<typeof BingRowKind>
export type BingRow = {
  kind: BingRowKind
  week: string
  name: string
  clicks: number
  impressions: number
  position: number | null
}
export const BingRows = z.strictObject({
  total: count,
  from: day.nullable(),
  to: day.nullable(),
  // Bing covered the weeks before in full.
  compared: z.boolean(),
  items: z.array(
    z.strictObject({
      name: z.string(),
      clicks: count,
      impressions: count,
      position: z.number().nullable(),
      clicksBefore: count,
      impressionsBefore: count,
    }),
  ),
})
export type BingRows = z.infer<typeof BingRows>
// One week of a row, or of the whole website. week is its first day.
export const BingWeek = z.strictObject({
  week: day,
  clicks: count,
  impressions: count,
  position: z.number().nullable(),
})
export type BingWeek = z.infer<typeof BingWeek>
export const BingLinkedPage = z.strictObject({
  path: shortText(2000),
  links: count,
  // Some linking pages, for the pages with the most links only.
  from: z.array(z.strictObject({ url: shortText(2000), anchor: z.string().max(300) })).max(100),
})
export type BingLinkedPage = z.infer<typeof BingLinkedPage>
export const BingLinks = z.strictObject({ total: count, items: z.array(BingLinkedPage) })
// Bing counts queries and pages by week, so every period is made of whole weeks.
export const bingWeeks = {
  ...{ '7d': 1, '1m': 4, '2m': 9, '3m': 13 },
  ...{ '6m': 26, '12m': 52, '16m': 69 },
} as const satisfies Record<PeriodName, number>
// The same for the periods of the app.
export const bingSpans = {
  ...{ 7: bingWeeks['7d'], 30: bingWeeks['1m'], 90: bingWeeks['3m'] },
  ...{ 180: bingWeeks['6m'], 365: bingWeeks['12m'], 480: bingWeeks['16m'] },
} as const satisfies Record<PeriodStep, number>
export const BingSpan = z.literal([7, 30, 90, 180, 365, 480])

// The course of the website at Bing in the shape of a Search Console report, so both are drawn
// alike. Positions are known by week only, every day of a week carries the one of its week.
export const BingCourse = GoogleReport.pick({ kind: true, current: true, previous: true })
export type BingCourse = z.infer<typeof BingCourse>
const BingIndex = z.strictObject({
  day,
  ...{ pages: count.nullable(), links: count.nullable() },
  ...{ crawled: count.nullable(), errors: count.nullable(), blocked: count.nullable() },
})
export const BingReport = z.strictObject({
  workspaceId: WorkspaceId,
  // Null: no value yet.
  course: BingCourse.nullable(),
  // The newest look of Bing at the whole website and the last one before the period.
  index: z.strictObject({ now: BingIndex, before: BingIndex.nullable() }).nullable(),
})
export type BingReport = z.infer<typeof BingReport>
export const BingReportQuery = z.strictObject({ span: BingSpan })
export type BingReportQuery = z.infer<typeof BingReportQuery>
export const BingCourseQuery = z.strictObject({
  ...{ kind: BingRowKind, name: z.string().min(1).max(2000), span: BingSpan },
})
export type BingCourseQuery = z.infer<typeof BingCourseQuery>
export const BingRowCourse = z.strictObject({ workspaceId: WorkspaceId, weeks: z.array(BingWeek) })
