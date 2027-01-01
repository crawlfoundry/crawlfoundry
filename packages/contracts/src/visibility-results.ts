import { z } from 'zod'
import { Revision, WorkspaceId } from './access.ts'
import { Interval } from './agent/common.ts'
import { Payer } from './agent/purchases.ts'
import { Day, Window } from './analytics.ts'
import { Answer, DocumentId, DocumentInfo, Prompt, shortText } from './documents.ts'
import { CheckNumber } from './domain-checks.ts'
import {
  AnswerOrigin,
  BrandSpelling,
  NewQuestion,
  Observation,
  promptLimit,
  Topic,
  VisibilityProvider,
} from './visibility.ts'
import {
  AnswerPeriod,
  periodHead,
  rivalHead,
  ShareOfVoice,
  VisibilitySummaryQuery,
} from './visibility-summary.ts'

// Questions against assistants, their course and changes, topics and spellings, all counted on the
// server from the stored rows of each answer. Assistants are told apart by their model name, and a day
// is a day in the time zone of the organization.

const count = z.int().nonnegative()
const percent = z.int().min(0).max(100)
const tally = { answers: count, mentioned: count, cited: count }
const questionIds = z.array(DocumentId).min(1).max(promptLimit)

export const ResultCell = z.strictObject({
  ...Observation.pick({
    id: true,
    prompt: true,
    model: true,
    origin: true,
    observedAt: true,
    mentioned: true,
    cited: true,
    mentionRank: true,
    localRun: true,
    citations: true,
    sources: true,
  }).shape,
  provider: VisibilityProvider.nullable(),
})
export type ResultCell = z.infer<typeof ResultCell>

const scope = {
  period: AnswerPeriod,
  origin: AnswerOrigin.optional(),
  campaign: VisibilitySummaryQuery.shape.campaign,
  topic: Topic.optional(),
  // Only these of the watched questions. An empty list selects none.
  prompts: z.array(DocumentId).max(promptLimit).optional(),
  // Without one, or on a day nothing was measured, the newest answer of every question and assistant.
  day: Day.optional(),
}
export const ResultQuery = z.strictObject(scope)
export type ResultQuery = z.infer<typeof ResultQuery>
export const ChangeQuery = z.strictObject({
  ...scope,
  // The earlier day. Without one the measured day right before.
  base: Day.optional(),
})
export type ChangeQuery = z.infer<typeof ChangeQuery>

export const resultCellLimit = 5000
// The course of a single question shows at most this many measured days.
export const trackDayLimit = 60
const dayLimit = 542
const head = {
  workspaceId: WorkspaceId,
  period: Window,
  questions: count,
  // Newest first.
  days: z.array(Day).max(dayLimit),
  day: Day.nullable(),
  // Stored answers whose names and links are not counted yet. They are missing here, read again later.
  waiting: count,
}
const DayTally = z.strictObject({ day: Day, ...tally })
export const AnswerResults = z.strictObject({
  ...head,
  // Newest first. More than the limit are left out, total still counts them.
  cells: z.array(ResultCell).max(resultCellLimit),
  total: count,
  // The measured day before the shown one.
  previous: Day.nullable(),
  models: z.array(
    z.strictObject({
      model: Answer.shape.model,
      ...tally,
      // Against the day before, only for questions answered both times.
      change: z
        .strictObject({ pairs: z.int().positive(), mentioned: z.int(), cited: z.int() })
        .nullable(),
    }),
  ),
  // One answer for each question and day, up to the shown day, oldest first.
  trends: z.array(
    z.strictObject({ model: Answer.shape.model, points: z.array(DayTally).max(dayLimit) }),
  ),
  tracks: z.array(
    z.strictObject({
      prompt: DocumentId,
      points: z
        // The first answer with a mention, otherwise the newest one.
        .array(z.strictObject({ day: Day, answers: count, mentioned: count, answer: DocumentId }))
        .max(trackDayLimit),
    }),
  ),
})
export type AnswerResults = z.infer<typeof AnswerResults>

// One answer with its text and everything found in it.
export const AnswerDetail = z.strictObject({
  workspaceId: WorkspaceId,
  record: DocumentInfo.extend({ kind: z.literal('answer'), body: Answer }),
  ...ResultCell.pick({
    origin: true,
    provider: true,
    localRun: true,
    mentioned: true,
    cited: true,
  }).shape,
  // The place among the brands of the answer. Null without a mention or while the order is not known.
  rank: z.int().positive().nullable(),
  marks: z.array(z.strictObject({ start: count, end: z.int().positive(), own: z.boolean() })),
  // The own brand first, then the stored competitors the person may see. Null until counted.
  brands: z
    .array(
      z.strictObject({
        domain: z.string(),
        named: z.boolean(),
        cited: z.boolean(),
        rank: z.int().positive().nullable(),
      }),
    )
    .nullable(),
})
export type AnswerDetail = z.infer<typeof AnswerDetail>

// Every counted answer to some questions, watched or not, newest first. The figures count the newest
// answer of each question and assistant, and a chosen day or domain lists only these.
export const historyPageSize = 50
export const historyDayLimit = 28
export const historyDomainLimit = 200
export const AnswerHistoryQuery = z.strictObject({
  prompts: questionIds,
  model: Answer.shape.model.optional(),
  day: Day.optional(),
  domain: z.string().min(1).max(253).optional(),
  result: z.enum(['mentioned', 'missing', 'cited']).optional(),
  page: z.int().min(1).max(5000).default(1),
})
export type AnswerHistoryQuery = z.infer<typeof AnswerHistoryQuery>
export const AnswerHistory = z.strictObject({
  workspaceId: WorkspaceId,
  waiting: count,
  // Every assistant, also while one is chosen.
  models: z.array(Answer.shape.model),
  newest: z.strictObject(tally),
  // Measured days only, oldest first, within four weeks before the last one.
  days: z.array(DayTally).max(historyDayLimit),
  // How many of the newest answers cite a domain or read it, most first.
  domains: z
    .array(z.strictObject({ domain: z.string(), citations: count, sources: count }))
    .max(historyDomainLimit),
  // Under the filter.
  total: count,
  rows: z.array(ResultCell).max(historyPageSize),
})
export type AnswerHistory = z.infer<typeof AnswerHistory>

const Moves = z.strictObject({ won: count, lost: count })
export const AnswerChanges = z.strictObject({
  ...head,
  base: Day.nullable(),
  // Question and assistant measured on both days.
  pairs: count,
  unpaired: count.nullable().describe('Answers on day without a matching answer on base.'),
  mentioned: Moves,
  cited: Moves,
  // Only where both answers name the brand with a place.
  rank: Moves,
  // Only pairs where something changed.
  rows: z
    .array(z.strictObject({ question: Prompt.shape.text, now: ResultCell, before: ResultCell }))
    .max(resultCellLimit),
})
export type AnswerChanges = z.infer<typeof AnswerChanges>

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
// Both lists hold one answer for each question and assistant.
export function answerDifferences<T extends Omit<ResultCell, 'provider'>>(
  current: readonly T[],
  previous: readonly T[],
) {
  return current.flatMap((row) => {
    const old = previous.find((o) => o.prompt === row.prompt && same(o.model, row.model))
    if (!old || old.observedAt >= row.observedAt) return []
    const rank =
      row.mentioned && old.mentioned && old.mentionRank && row.mentionRank
        ? old.mentionRank - row.mentionRank
        : 0
    return [
      {
        row,
        old,
        mention: Number(row.mentioned) - Number(old.mentioned),
        citation: Number(row.cited) - Number(old.cited),
        rank,
      },
    ]
  })
}

export const ShareQuery = z.strictObject({
  ...VisibilitySummaryQuery.shape,
  // Null: only the questions without a topic.
  topic: Topic.nullable().optional(),
  interval: Interval.default('week'),
})
export type ShareQuery = z.input<typeof ShareQuery>
// Of one brand: its mentions and its part of all mentions. Null while no other brand can be found.
const Voice = z.strictObject({ domain: z.string(), mentioned: count, share: percent.nullable() })
export const VoiceCourse = z.strictObject({
  workspaceId: WorkspaceId,
  period: periodHead.period,
  zone: periodHead.zone,
  origin: AnswerOrigin.nullable(),
  origins: periodHead.origins,
  waiting: count,
  comparison: periodHead.comparison,
  // Questions that name the own brand are left out everywhere here.
  share: ShareOfVoice,
  // How far the share of each brand moved, in percentage points. Empty unless the comparison is ready.
  moves: z.array(z.strictObject({ domain: z.string(), points: z.int() })),
  interval: Interval,
  // The own brand first. A stretch without an answer is missing.
  points: z.array(z.strictObject({ from: Day, answers: count, brands: z.array(Voice) })).max(dayLimit),
})
export type VoiceCourse = z.infer<typeof VoiceCourse>

export const TopicQuery = z.strictObject({
  ...VisibilitySummaryQuery.shape,
  interval: Interval.default('week'),
})
export type TopicQuery = z.input<typeof TopicQuery>
// closed: the keyword database is off or not open to the caller. withheld: some bought volumes have to
// stay in the app, so a sum may be too small.
export const DemandState = z.enum(['open', 'closed', 'withheld'])
export type DemandState = z.infer<typeof DemandState>
// Why work on a weak topic pays off: it has at least as many answers or searches as the average topic.
export const TopicStake = z.enum(['answers', 'searches'])
export type TopicStake = z.infer<typeof TopicStake>
export const TopicFigure = z.strictObject({
  // Null holds the questions without a topic.
  topic: Topic.nullable(),
  // Set by hand to sort and filter. No figure depends on it.
  important: z.boolean(),
  // Watched ones. answers is 0 when none was asked in the period.
  questions: count,
  ...tally,
  share: percent.nullable(),
  // The part of all counted answers that belongs to this topic. So much it counts in the total.
  weight: percent.nullable(),
  // Searches per month for the stored keywords of this topic. Kept apart from the weight, and null
  // while no volume is known. A stored zero stays a zero.
  demand: z.strictObject({ searches: count.nullable(), keywords: count, measured: count }),
  // Of the own share, in percentage points. Null unless both periods can be compared.
  change: z.int().nullable(),
  // The own share in each stretch with an answer, oldest first.
  points: z
    .array(z.strictObject({ from: Day, answers: count, share: percent.nullable() }))
    .max(dayLimit),
  // Empty unless the own share is clearly below the one of all topics together.
  stakes: z.array(TopicStake),
})
export type TopicFigure = z.infer<typeof TopicFigure>
export const TopicFigures = z.strictObject({
  workspaceId: WorkspaceId,
  period: periodHead.period,
  zone: periodHead.zone,
  origin: AnswerOrigin.nullable(),
  origins: periodHead.origins,
  waiting: count,
  // Answers of any origin are still on their way into the figures.
  counting: z.boolean(),
  // The newest counted answer.
  asOf: z.int().positive().nullable(),
  comparison: periodHead.comparison,
  ...rivalHead,
  interval: Interval,
  // The own share over all topics together.
  share: percent.nullable(),
  demand: DemandState,
  // Every topic of a stored question, watched or not. Renaming and joining moves all of them.
  names: z.array(z.strictObject({ topic: Topic, questions: count, important: z.boolean() })),
  topics: z.array(TopicFigure),
})
export type TopicFigures = z.infer<typeof TopicFigures>

// Gives questions their former topic back. Only those that still are where the change put them (from),
// so a later decision of somebody else stays. Null is a question without a topic.
export const topicMoveLimit = 1000
export const TopicUndo = z.strictObject({
  from: Topic.nullable(),
  back: z
    .array(
      z.strictObject({
        topic: Topic.nullable(),
        prompts: z.array(DocumentId).min(1).max(topicMoveLimit),
      }),
    )
    .min(1)
    .max(promptLimit),
  // The topics of back and from that were marked as important. Left out, the marks stay as they are.
  important: z
    .array(Topic)
    .max(promptLimit + 1)
    .optional(),
})
export type TopicUndo = z.infer<typeof TopicUndo>
export const TopicUndone = z.strictObject({ workspaceId: WorkspaceId, questions: count })
export type TopicUndone = z.infer<typeof TopicUndone>
export const RenameTopic = z.strictObject({ from: Topic, to: NewQuestion.shape.topic.unwrap() })
export type RenameTopic = z.infer<typeof RenameTopic>
export const ClearTopic = z.strictObject({ topic: Topic })
export type ClearTopic = z.infer<typeof ClearTopic>
// Several topics become one, or their questions lose the topic (null). All of it or nothing.
export const MoveTopics = z.strictObject({
  topics: z.array(Topic).min(1).max(promptLimit),
  to: NewQuestion.shape.topic.unwrap().nullable(),
})
export type MoveTopics = z.infer<typeof MoveTopics>
// merged: the new name was in use already, both are one topic now.
export const TopicChange = z.strictObject({
  workspaceId: WorkspaceId,
  questions: count,
  merged: z.boolean(),
  // Null when more questions moved than can be brought back at once.
  undo: TopicUndo.nullable(),
})
export type TopicChange = z.infer<typeof TopicChange>
// Marks topics as important, or takes the mark off. It only sorts and filters.
export const MarkTopics = z.strictObject({
  topics: z.array(Topic).min(1).max(promptLimit),
  important: z.boolean(),
})
export type MarkTopics = z.infer<typeof MarkTopics>
export const TopicsMarked = z.strictObject({
  workspaceId: WorkspaceId,
  // Only these had another mark before, so sending them with the opposite takes the change back.
  changed: z.array(Topic),
  // Names no question has.
  missing: z.array(Topic),
})
export type TopicsMarked = z.infer<typeof TopicsMarked>

export const OwnBrand = z.strictObject({
  workspaceId: WorkspaceId,
  domain: z.string(),
  ...BrandSpelling.shape,
  // Null while nothing was stored.
  version: Revision.nullable(),
  updatedAt: z.int().positive().nullable(),
  // The brands of the questions. known: it is one of the names, so all of them count.
  brands: z
    .array(z.strictObject({ brand: Prompt.shape.brand, questions: count, known: z.boolean() }))
    .max(100),
  // Stored answers that are still read again after a change.
  waiting: count,
})
export type OwnBrand = z.infer<typeof OwnBrand>
export const SaveOwnBrand = z.strictObject({
  version: Revision.nullable(),
  ...BrandSpelling.shape,
})
export type SaveOwnBrand = z.infer<typeof SaveOwnBrand>
// The first name is the one shown.
export const RivalNames = z.strictObject({
  id: DocumentId,
  version: Revision,
  names: z.array(shortText(120)).min(1).max(21),
})
export type RivalNames = z.infer<typeof RivalNames>
export const NamedRival = z.strictObject({
  workspaceId: WorkspaceId,
  id: DocumentId,
  version: Revision,
  domain: z.string(),
  names: RivalNames.shape.names,
})
export type NamedRival = z.infer<typeof NamedRival>
export const NamedRivals = z.strictObject({
  workspaceId: WorkspaceId,
  // Without a name a competitor cannot be found in an answer.
  items: z.array(
    z.strictObject({
      id: DocumentId,
      version: Revision,
      domain: z.string(),
      names: z.array(shortText(120)).max(21),
      market: z.string(),
    }),
  ),
  // Confirmed in the competitor analysis, but not counted here yet.
  confirmed: z.array(z.string()),
})
export type NamedRivals = z.infer<typeof NamedRivals>

const target = { prompts: questionIds }
// Null takes the topic off.
export const AssignTopic = z.strictObject({
  ...target,
  topic: NewQuestion.shape.topic.unwrap().nullable(),
})
export type AssignTopic = z.infer<typeof AssignTopic>
export const QuestionBatch = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('add'),
    questions: z
      .array(
        z.strictObject({
          id: DocumentId,
          ...NewQuestion.shape,
        }),
      )
      .min(1)
      .max(promptLimit),
  }),
  // The question of a check in the tools. A check without a brand needs one here.
  z.strictObject({
    action: z.literal('adopt'),
    check: CheckNumber,
    id: DocumentId,
    brand: NewQuestion.shape.brand.optional(),
    tracked: z.boolean(),
    topic: NewQuestion.shape.topic,
  }),
  z.strictObject({ action: z.literal('track'), ...target, tracked: z.boolean() }),
  z.strictObject({ action: z.literal('topic'), ...AssignTopic.shape }),
  z.strictObject({ action: z.literal('delete'), ...target, confirmed: z.literal(true) }),
])
export type QuestionBatch = z.infer<typeof QuestionBatch>
// Why one question stayed as it was. The others are done.
export const QuestionRefusal = z.enum(['duplicate', 'limit', 'running', 'missing'])
export type QuestionRefusal = z.infer<typeof QuestionRefusal>
// The running paid schedules. Empty: watching costs nothing by itself.
export const FedSchedules = z.array(
  z.strictObject({
    name: z.string(),
    // The questions its next run asks every assistant.
    questions: count,
    // The most one run costs, never above the confirmed limit.
    perRunCents: z.strictObject({ before: count, after: count }),
    limitCents: z.int().nullable(),
    payer: Payer,
  }),
)
export type FedSchedules = z.infer<typeof FedSchedules>
export const QuestionBatchResult = z.strictObject({
  workspaceId: WorkspaceId,
  done: z.array(DocumentId).max(promptLimit),
  // Nothing to do, for example already watched.
  same: z.array(DocumentId).max(promptLimit),
  refused: z
    .array(
      z.strictObject({
        id: DocumentId,
        reason: QuestionRefusal,
        // The question that holds the same words already.
        twin: DocumentId.optional(),
      }),
    )
    .max(promptLimit),
  watched: count,
  limit: z.literal(promptLimit),
  schedules: FedSchedules,
  // Only after a change of the topic.
  undo: TopicUndo.optional(),
})
export type QuestionBatchResult = z.infer<typeof QuestionBatchResult>

export const BrandReportQuery = z.strictObject({ brand: Prompt.shape.brand })
export type BrandReportQuery = z.infer<typeof BrandReportQuery>
export const evidenceLimit = 100
export const BrandReport = z.strictObject({
  workspaceId: WorkspaceId,
  brand: Prompt.shape.brand,
  questions: count,
  waiting: count,
  // The newest answer of every question. Most mentions first.
  models: z.array(
    z.strictObject({
      model: Answer.shape.model,
      ...tally,
      // The newest ones only, answers counts all.
      evidence: z
        .array(
          ResultCell.extend({
            question: Prompt.pick({ text: true, market: true, language: true }).strict(),
          }),
        )
        .max(evidenceLimit),
    }),
  ),
})
export type BrandReport = z.infer<typeof BrandReport>
