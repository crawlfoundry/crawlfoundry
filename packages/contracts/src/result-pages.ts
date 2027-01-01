import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import {
  BenchmarkBasis,
  BenchmarkPage,
  BenchmarkState,
  BenchmarkView,
  PageProfile,
} from './agent/serp-benchmarks.ts'
import { CourseUnknown, ResultHistoryOrder, ResultPagesOrder } from './agent/serp-lookups.ts'
import {
  ConfirmDiscovery,
  DiscoveryIssue,
  DiscoveryOrder,
  DiscoveryOrderState,
} from './keyword-discovery.ts'
import { Searched } from './keywords.ts'
import { Market, NewPhrase } from './keyword-filters.ts'
import { Payer, PurchaseLimit, DecimalAmount } from './order-money.ts'
import { SerpType } from './rank-features-schema.ts'
import { TaskCreated } from './task-work.ts'

// Result pages of any phrase in the app: the list of phrases, one page with its results, and
// what a new one costs. Programs read the same through serp_get and research_preview.

const { market, language, device, location } = Market.shape
const instant = z.int().positive()
const text = z.string()
const cents = z.int().nonnegative()
const place = z.int().min(1).max(100).nullable()

// A result page belongs to a phrase in one place. Its address names both.
export const ResultSubject = z.strictObject({ phrase: NewPhrase, market, language, device, location })
export type ResultSubject = z.infer<typeof ResultSubject>
export const ResultSubjects = z.strictObject({ subjects: z.array(ResultSubject).min(1).max(100) })
export type ResultSubjects = z.infer<typeof ResultSubjects>

export const resultPageRows = 100
export const ResultPagesQuery = z.strictObject({
  search: z.string().trim().max(200),
  page: z.int().min(1).max(10000),
})
export type ResultPagesQuery = z.infer<typeof ResultPagesQuery>
// The German name of the town of location, where one is known.
const town = text.nullable()
const row = z.strictObject({
  ...ResultSubject.shape,
  phrase: text,
  town,
  measuredAt: instant,
  // An unreadable place may still belong to the website.
  unknown: z.array(z.int().min(1).max(100)).optional(),
  expired: z.boolean().optional(),
  position: place,
  depth: z.int().min(0),
})
export type ResultRow = z.infer<typeof row>
export const ResultPages = z.strictObject({
  workspaceId: WorkspaceId,
  // One entry per phrase and place, the last measured first.
  total: z.int().min(0),
  rows: z.array(row).max(resultPageRows),
  // Pages on their way that are not stored yet.
  running: z.array(z.strictObject({ ...ResultSubject.shape, phrase: text, town })),
})
export type ResultPages = z.infer<typeof ResultPages>

export const ResultHit = z.strictObject({
  position: z.int().min(1),
  // Null: only the host may be named.
  url: text.nullable(),
  host: text,
  title: text.nullable(),
  own: z.boolean(),
})
export type ResultHit = z.infer<typeof ResultHit>
export const ResultPage = z.strictObject({
  workspaceId: WorkspaceId,
  subject: z.strictObject({ ...ResultSubject.shape, phrase: text }),
  town,
  // The saved keyword with the same phrase and place.
  keywordId: z.uuid().nullable(),
  // Null: measured as a saved keyword, or nothing is stored yet.
  lookupId: z.uuid().nullable(),
  // Null: nothing is stored yet.
  measuredAt: instant.nullable(),
  unknown: row.shape.unknown,
  searched: Searched.optional(),
  position: place,
  depth: z.int().min(0),
  // True: only the place is still stored, the results behind it are deleted.
  expired: z.boolean(),
  types: z.array(SerpType),
  results: z.array(ResultHit).max(100),
  questions: z.array(text),
  related: z.array(text),
  // The own place in each month of the last year, the oldest first.
  course: z.array(z.strictObject({ at: instant, position: place })).max(13),
  // A page of this phrase is on its way.
  running: z.boolean(),
})
export type ResultPage = z.infer<typeof ResultPage>

// Where each website stood on the first page, one place for each of the last twelve months.
export const ResultCourse = z.strictObject({
  workspaceId: WorkspaceId,
  subject: ResultSubject,
  town,
  keywordId: z.uuid().nullable(),
  // Oldest first. at null: no page of this month is stored. archive: bought, not measured here.
  months: z.array(
    z.strictObject({
      month: text,
      at: instant.nullable(),
      archive: z.boolean(),
      unknown: CourseUnknown,
    }),
  ),
  // The own website first, then by the newest place. Null: no confirmed position.
  sites: z.array(z.strictObject({ host: text, own: z.boolean(), positions: z.array(place) })),
  // An order that fetches the missing months.
  running: z.boolean(),
})
export type ResultCourse = z.infer<typeof ResultCourse>

// The own page beside the first ten results. One reading counts all of them, the other only
// those of the kind of the own page.
const compared = BenchmarkPage.omit({ missingTopics: true, outline: true }).extend({
  outline: PageProfile.shape.outline,
})
export type ComparedPage = z.infer<typeof compared>
const reading = z.strictObject({
  ...{ compared: z.int().min(0), measures: BenchmarkView.shape.measures },
  topics: BenchmarkView.shape.topics,
  coverage: BenchmarkView.shape.coverage,
  // Missing words of each page, the own one first. Null: the page was not read.
  missing: z.array(z.int().min(0).nullable()),
})
export type ComparisonReading = z.infer<typeof reading>
export const ResultComparison = z.strictObject({
  workspaceId: WorkspaceId,
  subject: ResultSubject,
  town,
  // The newest stored result page. Null: there is nothing to compare with yet.
  source: z
    .strictObject({
      measuredAt: instant,
      url: text.nullable(),
      position: place,
      empty: z.literal(true).optional(),
    })
    .nullable(),
  // The newest comparison of this phrase and place.
  comparison: z
    .strictObject({
      ...{ id: z.uuid(), state: BenchmarkState, url: text, position: place },
      ...{ measuredAt: instant, startedAt: instant, finishedAt: instant.nullable() },
      ...{ done: z.int().min(0), total: z.int().min(1) },
      own: compared,
      pages: z.array(compared).max(10),
      all: reading,
      // Null: the kind of the own page is unknown, or fewer than three others share it.
      same: reading.nullable(),
      reason: BenchmarkView.shape.basisReason,
    })
    .nullable(),
})
export type ResultComparison = z.infer<typeof ResultComparison>
export const StartComparison = z.strictObject({
  subject: ResultSubject,
  // The own page. Without one the page that ranks.
  url: z.string().min(1).max(2100).optional(),
  fresh: z.boolean(),
})
export type StartComparison = z.infer<typeof StartComparison>
export const OwnPagesQuery = z.strictObject({ search: z.string().trim().max(200) })
// Pages of the newest audit, the most visited first.
export const OwnPages = z.strictObject({
  workspaceId: WorkspaceId,
  pages: z.array(z.strictObject({ url: text, path: text, title: text.nullable() })).max(20),
})
export type OwnPages = z.infer<typeof OwnPages>
export const ComparisonTask = z.strictObject({
  subject: ResultSubject,
  basis: BenchmarkBasis,
  // The language of the task.
  locale: z.enum(['de', 'en']),
})
export type ComparisonTask = z.infer<typeof ComparisonTask>
export const ComparisonTaskCreated = TaskCreated.extend({ workspaceId: WorkspaceId })

// What may be bought: current pages, or the first ten of each month of the last year.
export const ResultWish = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('serps'), ...ResultPagesOrder.shape }),
  z.strictObject({ kind: z.literal('serp_history'), ...ResultHistoryOrder.shape }),
])
export type ResultWish = z.infer<typeof ResultWish>
export const ResultOrderKind = z.enum(['serps', 'serp_history'])
export type ResultOrderKind = z.infer<typeof ResultOrderKind>
export const ResultQuote = z.strictObject({
  workspaceId: WorkspaceId,
  // supplier: the own account of this installation.
  payer: Payer,
  availableCents: cents.nullable(),
  // Phrases that are current already. They cost nothing.
  current: z.strictObject({ count: z.int().min(0), oldestAt: instant.nullable() }),
  // Orders that already fetch a part of it.
  running: z.int().min(0),
  // Null: nothing has to be bought.
  offer: z
    .strictObject({
      ...ConfirmDiscovery.omit({ confirmed: true }).shape,
      maximumCents: cents,
      expiresAt: instant,
      lines: z
        .array(
          z.strictObject({
            item: z.enum(['result_page', 'result_history']),
            quantity: z.int().min(1),
            // In euros, with the own account in US dollars.
            unitPrice: DecimalAmount,
            cents: cents,
          }),
        )
        .min(1)
        .max(4),
      // Only with the own account: the most its invoice shows.
      supplier: z.strictObject({ maximumUsd: DecimalAmount, eurPerUsd: DecimalAmount }).nullable(),
      limit: PurchaseLimit.nullable().optional(),
      blocked: z.enum(['limit', 'balance']).nullable(),
    })
    .nullable(),
})
export type ResultQuote = z.infer<typeof ResultQuote>
export const ConfirmResults = z.strictObject({ ...ConfirmDiscovery.shape, kind: ResultOrderKind })
export type ConfirmResults = z.infer<typeof ConfirmResults>
export const ResultOrder = z.strictObject({
  workspaceId: WorkspaceId,
  id: z.uuid(),
  kind: ResultOrderKind,
  state: DiscoveryOrderState,
  requested: z.int().min(0),
  delivered: z.int().min(0),
  // Null while it runs, and for a purchase on the own account.
  chargedCents: cents.nullable(),
  issue: DiscoveryIssue.nullable(),
  supplier: DiscoveryOrder.shape.supplier,
  reason: DiscoveryOrder.shape.reason,
})
export type ResultOrder = z.infer<typeof ResultOrder>

// Entries of the trash, so that the removal can be taken back at once.
export const ResultsRemoved = z.strictObject({
  workspaceId: WorkspaceId,
  entries: z.array(z.uuid()),
})
export const RestoreResults = z.strictObject({ entries: z.array(z.uuid()).min(1).max(10000) })
export type RestoreResults = z.infer<typeof RestoreResults>
