import { z } from 'zod'
import { CitationKind, CitationOwner } from '../visibility-citations.ts'
import { AssistantKey, MeasuredAnswer, MeasuredCell, QuestionView } from '../visibility-measured.ts'
import { DemandState, TopicStake } from '../visibility-results.ts'
import { AnswerOrigin, MeasurementId, MeasurementQuery, Measurements } from '../visibility-summary.ts'
import { Topic, VisibilityProvider } from '../visibility.ts'
import { DocumentId } from '../document-id.ts'
import { shortText } from '../documents.ts'
import { Id, Instant, searchTerm, sortBy } from './common.ts'

// The measurements over all assistants: questions, topics and sources (docs/public/visibility.md).

const text = z.string()
const count = z.int().min(0)
const percent = z.int().min(0).max(100).nullable()
const points = z.int().nullable()
const days = MeasurementQuery.shape.days.describe('Days up to today. 90 if left out.')
const topic = Topic.optional().describe('Only questions of this topic.')
const assistant = AssistantKey.optional().describe('Only this one, by its ID from assistants.')

const { shape } = Measurements
const head = {
  // The measurement all figures belong to: a run, or a day before the first whole run. Null without one.
  measurement: MeasurementId.nullable(),
  measuredAt: Instant.nullable(),
  // The very first run is on its way. Its figures grow with every answer.
  provisional: z.boolean(),
  running: shape.running,
  counting: shape.counting,
  // The earlier measurement behind every change. partial: too few questions in common, no changes.
  comparison: z.strictObject({
    state: z.enum(['ready', 'partial', 'none']),
    measurement: MeasurementId.nullable(),
    measuredAt: Instant.nullable(),
    coveragePercent: percent,
  }),
}
const Assistants = z.array(
  z.strictObject({
    ...{ id: AssistantKey, provider: VisibilityProvider.nullable(), model: text },
    ...{ origin: AnswerOrigin, answers: count },
  }),
)
const step = { measurement: MeasurementId, measuredAt: Instant, answers: count }

export const MeasuredQuestionsInput = z.strictObject({
  days,
  promptId: DocumentId.optional().describe('Only this question, from ai_prompts_list.'),
  topic,
  search: searchTerm(200).optional().describe('Part of the question.'),
  show: QuestionView.optional().describe(
    'missing: answered, but nobody names the brand. won, lost: a mention came or went since the comparison. open: an answer is on its way or did not come.',
  ),
  sort: sortBy('added', 'text', 'topic', 'share', 'change').optional().describe('-added if left out.'),
  course: z.boolean().optional().describe('With promptId: every answer of every measurement.'),
})
const placed = {
  answerId: Id,
  measuredAt: Instant,
  mentioned: z.boolean(),
  cited: z.boolean(),
  // The place among the brands of the answer. The reason says why there is none.
  rank: z.int().nullable(),
  rankReason: MeasuredAnswer.shape.rankReason,
}
export const MeasuredQuestions = z.strictObject({
  ...head,
  assistants: Assistants,
  counts: z.record(QuestionView, count),
  items: z.array(
    z.strictObject({
      ...{ promptId: Id, question: text, topic: text.nullable() },
      // Of the newest answer of every assistant.
      ...{ answers: count, mentioned: count, cited: count, mentionedPercent: percent },
      changePoints: points,
      // Not named assistants like the list above it, for which a gap is told whatever columns are chosen.
      byAssistant: z.array(
        z.strictObject({
          assistant: AssistantKey,
          state: MeasuredCell.shape.state,
          // Why the last request brought no answer.
          reason: MeasuredCell.shape.reason,
          // The newest answer. It stays while another one is on its way or did not come.
          answer: z.strictObject({ ...placed, provisional: z.boolean() }).nullable(),
          before: z.strictObject(placed).nullable(),
        }),
      ),
    }),
  ),
  course: z
    .array(
      z.strictObject({
        ...{ measurement: MeasurementId, measuredAt: Instant },
        answers: z.array(z.strictObject({ assistant: AssistantKey, ...placed })),
      }),
    )
    .nullable(),
})

export const MeasuredTopicsInput = z.strictObject({
  days,
  topic: topic.describe('Follows the brands in this topic through all measurements.'),
})
const Brand = { domain: text, own: z.boolean(), mentionedPercent: percent }
export const MeasuredTopics = z.strictObject({
  ...head,
  mentionedPercent: percent,
  // closed: the keyword database may not be read. withheld: some volumes stay in the app.
  searches: DemandState,
  items: z.array(
    z.strictObject({
      // Null: questions without a topic.
      ...{ topic: text.nullable(), important: z.boolean() },
      ...{ questions: count, answers: count, mentioned: count, cited: count },
      ...{ mentionedPercent: percent, citedPercent: percent, changePoints: points },
      // The brand named most often.
      leader: z.strictObject(Brand).nullable(),
      searchesPerMonth: count.nullable(),
      worthWorkFor: z.array(TopicStake),
    }),
  ),
  brands: z.array(z.strictObject({ ...Brand, mentioned: count, changePoints: points })).nullable(),
  course: z.array(z.strictObject({ ...step, brands: z.array(z.strictObject(Brand)) })).nullable(),
})

const kind = CitationKind.optional().describe(
  'cited: linked in the answer. read: only opened for it. Both if left out.',
)
export const MeasuredSourcesInput = z.strictObject({
  days,
  level: z.enum(['pages', 'domains']).optional().describe('pages if left out.'),
  ...{ kind, assistant },
  owner: CitationOwner.optional().describe('own website, rival or other.'),
  domain: shortText(253).optional().describe('Only pages of this website, as level=domains names it.'),
  search: searchTerm(200).optional().describe('Part of the address.'),
  sort: sortBy('answers', 'questions', 'change', 'item').optional().describe('-answers if left out.'),
})
const used = { answers: count, cited: count, read: count }
const Group = z.strictObject({ answers: count, percent, changePoints: points })
export const MeasuredSources = z.strictObject({
  ...head,
  // All answers of the measurement, the base of every share.
  answers: count,
  assistants: Assistants,
  // Answers with a source of this group. One answer can have several.
  groups: z.strictObject({ own: Group, rival: Group, other: Group }),
  course: z.array(z.strictObject({ ...step, own: count, rival: count, other: count })),
  items: z.array(
    z.strictObject({
      // The page without https://, or the domain.
      ...{ item: text, domain: text, owner: CitationOwner, ...used, percent },
      ...{ questions: count, changePoints: points },
      byAssistant: z.array(z.strictObject({ assistant: AssistantKey, answers: count })),
    }),
  ),
})
export const MeasuredSourceInput = z.strictObject({
  item: shortText(2048).describe('A page or a domain from measured_sources.'),
  ...{ days, kind, assistant },
})
export const MeasuredSource = z.strictObject({
  ...{ item: text, domain: text, owner: CitationOwner, url: text.nullable() },
  ...{ measurement: MeasurementId, measuredAt: Instant, of: count, ...used },
  course: z.array(z.strictObject({ ...step, linked: count })),
  // At most 100 are listed.
  total: count,
  questions: z.array(
    z.strictObject({
      ...{ promptId: Id, question: text.nullable(), of: count },
      answers: z.array(z.strictObject({ answerId: Id, assistant: AssistantKey, cited: z.boolean() })),
    }),
  ),
})
