import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Window } from './analytics.ts'
import { ActivityInput } from './measurement-reader.ts'
import { Answer, DocumentId } from './documents.ts'
import {
  AnswerOrigin,
  AnswerPeriod,
  measurementPoint,
  periodHead,
  rivalHead,
  summaryPointLimit,
  VisibilitySummary,
  VisibilitySummaryQuery,
} from './visibility-summary.ts'
import { linkLimit, VisibilityProvider } from './visibility.ts'

// The pages and domains AI answers link to (docs/public/visibility.md).

export const CitationView = z.enum(['pages', 'domains'])
export type CitationView = z.infer<typeof CitationView>
export const CitationOwner = z.enum(['own', 'rival', 'other'])
export type CitationOwner = z.infer<typeof CitationOwner>
export const CitationKind = z.enum(['cited', 'read'])
export type CitationKind = z.infer<typeof CitationKind>

// An assistant: its provider, or the model when that is all there is to know.
export const Assistant = z.string().min(1).max(100)
export const CitationSort = z.union([
  z.enum(['item', 'owner', 'answers', 'questions', 'last']),
  z.templateLiteral(['by:', z.string().min(1).max(100)]),
])
export type CitationSort = z.infer<typeof CitationSort>
export const citationSizes = [10, 25, 50, 100] as const
export const citationExportLimit = 50_000

const selection = {
  period: AnswerPeriod,
  origin: AnswerOrigin.optional(),
  // Only the watched questions of one brand, market and language.
  campaign: VisibilitySummaryQuery.shape.campaign,
  source: Assistant.optional(),
  // Only answers that name the brand, or only those that leave it out.
  mentioned: z.boolean().optional(),
  kind: CitationKind.default('cited'),
}
const listing = {
  ...selection,
  view: CitationView.default('pages'),
  owner: CitationOwner.optional(),
  text: z.string().trim().max(200).default(''),
  sort: CitationSort.default('answers'),
  descending: z.boolean().default(true),
}
export const CitationQuery = z.strictObject({
  ...listing,
  page: z.int().min(1).max(100_000).default(1),
  size: z.union(citationSizes.map((size) => z.literal(size))).default(10),
})
export type CitationQuery = z.input<typeof CitationQuery>
export const CitationExportQuery = z.strictObject({
  ...listing,
  // Only these rows of the list.
  items: z.array(z.string().min(1).max(linkLimit)).min(1).max(100).optional(),
})
export type CitationExportQuery = z.input<typeof CitationExportQuery>

const count = z.int().nonnegative()
const time = z.int().positive()
const item = z.string().min(1).max(linkLimit)
export const CitationRow = z.strictObject({
  // The page without its protocol, or the domain.
  item,
  domain: z.string().min(1).max(253),
  owner: CitationOwner,
  answers: count,
  questions: count,
  last: time,
  // In percentage points. Null unless the comparison is ready.
  change: z.int().nullable(),
  // Answers of each assistant.
  sources: z.record(Assistant, count),
})
export type CitationRow = z.infer<typeof CitationRow>

const owners = <T extends z.ZodType>(value: T) =>
  z.strictObject({ own: value, rival: value, other: value })
export const CitationSource = z.strictObject({
  id: Assistant,
  provider: VisibilityProvider.nullable(),
  model: Answer.shape.model,
  answers: count,
})
export type CitationSource = z.infer<typeof CitationSource>
const evidence = {
  ...periodHead,
  ...rivalHead,
  // Delivered answers under the chosen assistant, the base of every share.
  answers: count,
  // Questions with at least one of these answers.
  answered: count,
  // Every assistant of the origin, also while one is chosen.
  sources: z.array(CitationSource).max(100),
}
export const VisibilityCitations = z.strictObject({
  ...evidence,
  // Answers with at least one link to this group. One answer can link to several.
  groups: owners(z.strictObject({ answers: count, change: z.int().nullable() })),
  points: z
    .array(z.strictObject({ ...measurementPoint, answers: count, ...owners(count).shape }))
    .max(summaryPointLimit),
  // Rows under the search text, before the filter by group.
  counts: owners(count),
  total: count,
  page: z.int().min(1),
  size: z.int().min(1),
  rows: z.array(CitationRow).max(100),
  asOf: time.nullable(),
})
export type VisibilityCitations = z.infer<typeof VisibilityCitations>

// Every row of the list, and none of them when one answer behind it may not leave.
export const CitationExport = z.strictObject({
  workspaceId: WorkspaceId,
  period: Window,
  origin: AnswerOrigin.nullable(),
  allowed: z.boolean(),
  answers: count,
  sources: evidence.sources,
  rows: z.array(CitationRow).max(citationExportLimit),
})
export type CitationExport = z.infer<typeof CitationExport>

export const citationQuestionLimit = 100
export const CitationDetailQuery = z.strictObject({
  ...selection,
  view: CitationView,
  item,
})
export type CitationDetailQuery = z.input<typeof CitationDetailQuery>
export const CitationDetail = z.strictObject({
  workspaceId: WorkspaceId,
  item,
  // The newest full address of a page. Null for a domain.
  url: z.string().max(linkLimit).nullable(),
  total: count,
  questions: z
    .array(
      z.strictObject({
        prompt: DocumentId,
        // The text as asked. Null when it was not stored at the time.
        text: z.string().max(1200).nullable(),
        // Answers with this link and all answers to the question.
        answers: count,
        of: count,
        sources: z.array(Assistant).max(100),
        // The newest answer with this link.
        answer: DocumentId,
        last: time,
      }),
    )
    .max(citationQuestionLimit),
})
export type CitationDetail = z.infer<typeof CitationDetail>

// For approved agents: the same figures for a fixed number of days up to today.
const reader = ActivityInput.extend({ origin: AnswerOrigin.optional() })
export const VisibilityPeriodInput = reader
export type VisibilityPeriodInput = z.infer<typeof VisibilityPeriodInput>
// The query of a REST address holds text only.
const number = z.string().regex(/^[1-9][0-9]{0,2}$/)
export const VisibilityPeriodQuery = z.strictObject({ span: number, origin: AnswerOrigin.optional() })
export const CitationsInput = reader.extend({
  view: CitationView.default('pages'),
  owner: z.enum(['own', 'other']).optional(),
  page: z.int().min(1).max(1000).default(1),
})
export const CitationsQuery = VisibilityPeriodQuery.extend({
  view: CitationView.optional(),
  owner: z.enum(['own', 'other']).optional(),
  page: number.optional(),
})
export type CitationsInput = z.input<typeof CitationsInput>
const incomplete = {
  // Answers bought from Google and from the apps stay inside Crawl Foundry.
  excluded: z.literal('restricted_answers'),
}
export const VisibilityPeriod = VisibilitySummary.extend(incomplete)
export type VisibilityPeriod = z.infer<typeof VisibilityPeriod>
export const CitationsPage = VisibilityCitations.extend(incomplete)
export type CitationsPage = z.infer<typeof CitationsPage>
