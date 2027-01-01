import { z } from 'zod'
import { KeywordLink } from './keywords.ts'
import { Revision, WorkspaceId } from './access.ts'
import { Answer, DocumentId, Prompt } from './documents.ts'
import {
  CitationKind,
  CitationOwner,
  citationExportLimit,
  CitationView,
} from './visibility-citations.ts'
import { DemandState, TopicFigure, TopicFigures } from './visibility-results.ts'
import { VisibilityGap } from './visibility-schedule.ts'
import {
  AnswerOrigin,
  MeasurementId,
  measurementLimit,
  MeasurementQuery,
  Measurements,
  rivalLimit,
} from './visibility-summary.ts'
import { linkLimit, promptLimit, Topic, VisibilityProvider } from './visibility.ts'

// Questions, topics and sources over all assistants. What a measurement is, and which earlier one
// every change is compared with, is the same as in Measurements (visibility-summary.ts).

const count = z.int().nonnegative()
const percent = z.int().min(0).max(100)
const time = z.int().positive()
const points = z.int().nullable()
const { days } = MeasurementQuery.shape
const pageSizes = [10, 25, 50, 100] as const
const paging = {
  page: z.int().min(1).max(100_000).default(1),
  size: z.union(pageSizes.map((size) => z.literal(size))).default(25),
}
const search = z.string().trim().max(200).default('')

// The origin and the assistant. The same name in two origins is two assistants.
export const AssistantKey = z.string().min(1).max(120)
export const MeasuredAssistant = z.strictObject({
  id: AssistantKey,
  provider: VisibilityProvider.nullable(),
  model: Answer.shape.model,
  origin: AnswerOrigin,
  answers: count,
})
export type MeasuredAssistant = z.infer<typeof MeasuredAssistant>
const assistants = z.array(MeasuredAssistant)

const { shape } = Measurements
export const measuredHead = {
  workspaceId: WorkspaceId,
  reason: shape.reason,
  running: shape.running,
  counting: shape.counting,
  competition: shape.competition,
  // The measurement all figures belong to, and when it started.
  current: MeasurementId.nullable(),
  at: time.nullable(),
  provisional: shape.provisional,
  comparison: shape.comparison,
}
const step = { id: MeasurementId, at: time, answers: count }

// ---- Sources: the pages and websites behind the answers of a measurement

export const MeasuredSourceSort = z.union([
  z.enum(['item', 'owner', 'answers', 'questions', 'change']),
  z.templateLiteral(['by:', AssistantKey]),
])
export type MeasuredSourceSort = z.infer<typeof MeasuredSourceSort>
const chosen = {
  days,
  assistant: AssistantKey.optional(),
  // cited: linked in the answer. read: only read for it. Both without one.
  kind: CitationKind.optional(),
}
const listing = {
  ...chosen,
  view: CitationView.default('pages'),
  owner: CitationOwner.optional(),
  // Only the pages of one website, as the list of websites names it.
  domain: z.string().min(1).max(253).optional(),
  text: search,
  sort: MeasuredSourceSort.default('answers'),
  descending: z.boolean().default(true),
}
export const MeasuredSourcesQuery = z.strictObject({ ...listing, ...paging })
export type MeasuredSourcesQuery = z.input<typeof MeasuredSourcesQuery>
const item = z.string().min(1).max(linkLimit)
export const MeasuredSourcesExportQuery = z.strictObject({
  ...listing,
  items: z.array(item).min(1).max(100).optional(),
})
export type MeasuredSourcesExportQuery = z.input<typeof MeasuredSourcesExportQuery>

// An answer counts once for each page and website, as cited when it links to it, else as read.
const used = { answers: count, cited: count, read: count }
export const MeasuredSourceRow = z.strictObject({
  // The page without its protocol, or the website.
  item,
  domain: z.string().min(1).max(253),
  owner: CitationOwner,
  ...used,
  percent,
  questions: count,
  // In percentage points. Null unless the comparison is ready.
  change: points,
  assistants: z.record(AssistantKey, count),
})
export type MeasuredSourceRow = z.infer<typeof MeasuredSourceRow>
const owners = <T extends z.ZodType>(value: T) =>
  z.strictObject({ own: value, rival: value, other: value })
export const MeasuredSources = z.strictObject({
  ...measuredHead,
  // The base of every share: all answers of the measurement under the chosen assistant.
  answers: count,
  // Also while one is chosen.
  assistants,
  // Answers with at least one source of this group. One answer can have several.
  groups: owners(z.strictObject({ answers: count, percent: percent.nullable(), change: points })),
  points: z.array(z.strictObject({ ...step, ...owners(count).shape })).max(measurementLimit),
  // Rows under the search text, before the filter by group.
  counts: owners(count),
  total: count,
  page: z.int().min(1),
  size: z.int().min(1),
  rows: z.array(MeasuredSourceRow).max(100),
})
export type MeasuredSources = z.infer<typeof MeasuredSources>
// Every row of the list, and none of them when one answer behind it may not leave.
export const MeasuredSourcesExport = z.strictObject({
  workspaceId: WorkspaceId,
  current: MeasurementId.nullable(),
  at: time.nullable(),
  allowed: z.boolean(),
  answers: count,
  assistants,
  rows: z.array(MeasuredSourceRow).max(citationExportLimit),
})
export type MeasuredSourcesExport = z.infer<typeof MeasuredSourcesExport>

export const MeasuredSourceQuery = z.strictObject({ ...chosen, view: CitationView, item })
export type MeasuredSourceQuery = z.infer<typeof MeasuredSourceQuery>
// One page or website and the questions whose answers lead to it.
export const MeasuredSource = z.strictObject({
  workspaceId: WorkspaceId,
  item,
  domain: z.string().min(1).max(253),
  owner: CitationOwner,
  // The newest full address of a page. Null for a website.
  url: z.string().max(linkLimit).nullable(),
  current: MeasurementId,
  at: time,
  // Of all answers of the measurement.
  of: count,
  ...used,
  assistants,
  points: z.array(z.strictObject({ ...step, linked: count })).max(measurementLimit),
  total: count,
  questions: z
    .array(
      z.strictObject({
        prompt: DocumentId,
        // The text as asked. Null when it was not stored at the time.
        question: Prompt.shape.text.nullable(),
        // Answers to it in this measurement.
        of: count,
        answers: z.array(
          z.strictObject({ id: DocumentId, assistant: AssistantKey, cited: z.boolean() }),
        ),
      }),
    )
    .max(100),
})
export type MeasuredSource = z.infer<typeof MeasuredSource>

// ---- Topics

export const MeasuredTopicsQuery = z.strictObject({
  days,
  assistant: AssistantKey.optional(),
  // The topic whose brands are followed over time. Null holds the questions without one.
  // Left out it is the first of the list.
  topic: Topic.nullable().optional(),
})
export type MeasuredTopicsQuery = z.infer<typeof MeasuredTopicsQuery>
const named = {
  domain: z.string().min(1).max(253),
  own: z.boolean(),
  mentionedPercent: percent.nullable(),
}
export const MeasuredTopic = z.strictObject({
  topic: Topic.nullable(),
  important: z.boolean(),
  // Watched ones. answers is 0 when none was part of the measurement.
  questions: count,
  answers: count,
  mentioned: count,
  cited: count,
  mentionedPercent: percent.nullable(),
  citedPercent: percent.nullable(),
  // Of the share of answers with the own brand, in percentage points.
  change: points,
  // The brand named most often. Null without a mention.
  leader: z.strictObject(named).nullable(),
  points: z
    .array(z.strictObject({ ...step, mentionedPercent: percent.nullable() }))
    .max(measurementLimit),
  demand: TopicFigure.shape.demand,
  stakes: TopicFigure.shape.stakes,
})
export type MeasuredTopic = z.infer<typeof MeasuredTopic>
export const MeasuredTopics = z.strictObject({
  ...measuredHead,
  // Over all topics together, as in Measurements.
  mentionedPercent: percent.nullable(),
  demand: DemandState,
  names: TopicFigures.shape.names,
  topics: z.array(MeasuredTopic),
  chosen: z
    .strictObject({
      topic: Topic.nullable(),
      brands: z
        .array(z.strictObject({ ...named, mentioned: count, change: points }))
        .max(rivalLimit + 1),
      points: z
        .array(z.strictObject({ ...step, brands: z.array(z.strictObject(named)).max(rivalLimit + 1) }))
        .max(measurementLimit),
    })
    .nullable(),
})
export type MeasuredTopics = z.infer<typeof MeasuredTopics>

// ---- A measurement on its way

// Without stop it only tells whether this person can still stop it.
export const MeasurementStop = z.strictObject({ run: z.uuid(), stop: z.literal(true).optional() })
export type MeasurementStop = z.infer<typeof MeasurementStop>
export const MeasurementStopState = z.strictObject({
  workspaceId: WorkspaceId,
  run: z.uuid(),
  cancellable: z.boolean(),
  // Nothing more is sent. What was sent still arrives.
  stopping: z.boolean(),
})
export type MeasurementStopState = z.infer<typeof MeasurementStopState>

// ---- Questions against assistants

export const QuestionView = z.enum(['all', 'missing', 'won', 'lost', 'open'])
export type QuestionView = z.infer<typeof QuestionView>
export const MeasuredQuestionSort = z.union([
  z.enum(['added', 'text', 'topic', 'share', 'change']),
  z.templateLiteral(['by:', AssistantKey]),
])
export type MeasuredQuestionSort = z.infer<typeof MeasuredQuestionSort>
export const MeasuredQuestionsQuery = z
  .strictObject({
    days,
    prompts: z.array(DocumentId).min(1).max(promptLimit).optional(),
    // false: the questions that no measurement asks.
    tracked: z.boolean().default(true),
    topic: Topic.nullable().optional(),
    text: search,
    // missing: answered, and nobody names the brand. won and lost: against the comparison.
    // open: an answer is on its way or did not come.
    show: QuestionView.default('all'),
    sort: MeasuredQuestionSort.default('added'),
    descending: z.boolean().default(true),
    // With one question: every answer of every measurement.
    track: z.boolean().default(false),
    ...paging,
  })
  .refine((query) => !query.track || query.prompts?.length === 1, { path: ['track'] })
export type MeasuredQuestionsQuery = z.input<typeof MeasuredQuestionsQuery>

const place = {
  id: DocumentId,
  at: time,
  mentioned: z.boolean(),
  cited: z.boolean(),
  // The place among the brands of the answer.
  rank: z.int().positive().nullable(),
  // no_rank: named, but the order is not known.
  rankReason: z.enum(['not_mentioned', 'no_rank']).nullable(),
}
export const MeasuredAnswer = z.strictObject(place)
export type MeasuredAnswer = z.infer<typeof MeasuredAnswer>
export const MeasuredCell = z.strictObject({
  assistant: AssistantKey,
  // waiting: not asked yet. asking: on its way. counting: here, its names are being read.
  // unresolved: sent without a receipt, it can still come.
  state: z.enum(['answered', 'waiting', 'asking', 'counting', 'failed', 'unresolved']),
  // Why the last request brought no answer. While it is waiting: why the provider refused so far.
  reason: VisibilityGap.nullable(),
  // The newest answer. While another one is on its way or failed, the one before stays here.
  // provisional: its run is not finished. counted: part of the current measurement.
  answer: z.strictObject({ ...place, provisional: z.boolean(), counted: z.boolean() }).nullable(),
  // The same question in the comparison. For a provisional answer in the current measurement.
  before: MeasuredAnswer.nullable(),
})
export type MeasuredCell = z.infer<typeof MeasuredCell>
export const MeasuredQuestion = z.strictObject({
  keyword: KeywordLink.optional(),
  prompt: DocumentId,
  version: Revision,
  question: Prompt.shape.text,
  brand: Prompt.shape.brand,
  market: Prompt.shape.market,
  language: Prompt.shape.language,
  topic: Topic.nullable(),
  // The newest answer of every assistant.
  answers: count,
  mentioned: count,
  cited: count,
  mentionedPercent: percent.nullable(),
  // In percentage points against the comparison.
  change: points,
  cells: z.array(MeasuredCell),
  points: z.array(z.strictObject({ ...step, mentioned: count })).max(measurementLimit),
})
export type MeasuredQuestion = z.infer<typeof MeasuredQuestion>
export const MeasuredQuestions = z.strictObject({
  ...measuredHead,
  assistants,
  // Questions under topic and search text for each choice of show.
  counts: z.record(QuestionView, count),
  total: count,
  page: z.int().min(1),
  size: z.int().min(1),
  rows: z.array(MeasuredQuestion).max(100),
  track: z
    .array(
      z.strictObject({
        id: MeasurementId,
        at: time,
        answers: z.array(z.strictObject({ assistant: AssistantKey, ...place })),
      }),
    )
    .max(measurementLimit)
    .nullable(),
})
export type MeasuredQuestions = z.infer<typeof MeasuredQuestions>
