import { z } from 'zod'
import { AiEngine, questionFilters, QuestionFinding, StoredAnswer } from '../ai-tools.ts'
import { DocumentId } from '../document-id.ts'
import { Answer, plainText, shortText } from '../documents.ts'
import { AiCheck, CheckNumber, CheckPlace, CheckState } from '../domain-checks.ts'
import { ExportFormat } from '../exports.ts'
import { KeywordId, KeywordLink, Market, PublicPage } from '../keywords.ts'
import { Revision } from '../access.ts'
import { RunState } from '../runs.ts'
import { DecimalAmount } from '../order-money.ts'
import {
  AnswerOrigin,
  Exploration,
  ExplorationOrder,
  explorerEngineLimit,
  LiveVisibilityProvider,
  NewQuestion,
  promptLimit,
  runProviderLimit,
  Topic,
  VisibilityProvider,
  VisibilityTerms,
} from '../visibility.ts'
import { CitationKind, CitationOwner } from '../visibility-citations.ts'
import { FedSchedules, TopicStake } from '../visibility-results.ts'
import { VisibilityGap } from '../visibility-schedule.ts'
import {
  Day,
  GivenInstant,
  Id,
  Instant,
  Interval,
  intervalInput,
  largestNumber,
  periodInput,
  sortBy,
  StoredDay,
  searchTerm,
} from './common.ts'
import { maxCents } from './purchases.ts'
import { Payer } from './rankings.ts'

// Rows the examples below name. tests/capabilities/ai-visibility.ts creates them.
export const sample = {
  prompt: 'a0000000-0000-4000-8000-00000000c301',
  other: 'a0000000-0000-4000-8000-00000000c302',
  // Changed by the examples that write.
  edited: 'a0000000-0000-4000-8000-00000000c303',
  spare: 'a0000000-0000-4000-8000-00000000c304',
  deleted: 'a0000000-0000-4000-8000-00000000c305',
  answer: 'a0000000-0000-4000-8000-00000000c311',
  exploration: 'a0000000-0000-4000-8000-00000000c314',
  spareAnswer: 'a0000000-0000-4000-8000-00000000c312',
  deletedAnswer: 'a0000000-0000-4000-8000-00000000c313',
  competitor: 'a0000000-0000-4000-8000-00000000c321',
  spareCompetitor: 'a0000000-0000-4000-8000-00000000c322',
  deletedCompetitor: 'a0000000-0000-4000-8000-00000000c323',
  run: 'a0000000-0000-4000-8000-00000000c331',
  openRun: 'a0000000-0000-4000-8000-00000000c332',
  brand: 'Gärtnerei Beispiel',
  topic: 'Pflege',
  cited: 'garten.example/rosen',
  check: 9301,
  runningCheck: 9302,
  spareCheck: 9303,
  deletedCheck: 9304,
  topicCheck: 9305,
} as const

const text = z.string()
const count = z.int().min(0)
const known = z.number().nullable()
const percent = z.int().min(0).max(100).nullable()
const promptId = DocumentId.describe('A question, from ai_prompts_list.')

// ------------------------------------------------------------ what several questions share

const brand = shortText(120)
const origin = AnswerOrigin.optional().describe(
  'Where people would read the answer: app (ChatGPT or Gemini app), search (Google) or api (the model itself). These are never added up. The one with the most answers if left out.',
)
const chosen = {
  brand: brand.optional().describe('Only questions about this brand.'),
  market: Market.shape.market.optional().describe('Two letters, such as DE.'),
  language: Market.shape.language.optional().describe('Two letters, such as de.'),
}
const topic = Topic.optional().describe('Only questions of this topic.')
const provider = VisibilityProvider.optional().describe('Only answers of this assistant.')
const summary = { ...periodInput, origin, ...chosen }

const tally = {
  answers: count,
  mentioned: count,
  cited: count,
  // Of the answers. Null without any.
  mentionedPercent: percent,
  citedPercent: percent,
}
export const Tally = z.strictObject(tally)
export type Tally = z.infer<typeof Tally>
const assistant = { provider: VisibilityProvider.nullable(), model: text }
export const NoInput = z.strictObject({})

// ------------------------------------------------------------ figures

export const SummaryInput = z.strictObject(summary)
const Voice = z.strictObject({
  domain: text,
  brand: text.nullable(),
  own: z.boolean(),
  // Null while no name of the brand is stored. A domain alone cannot be found in a sentence.
  mentioned: count.nullable(),
  sharePercent: percent,
})
const voices = {
  // Why nobody is there to share with: no competitor is stored, or the module is off.
  reason: z.enum(['module', 'none']).nullable(),
  // Questions that name the own brand provoke its mention, so they are left out here.
  brandQuestions: count,
  brands: z.array(Voice),
  // Of the own share, in percentage points.
  changePoints: z.int().nullable(),
}
const comparison = z.strictObject({
  // ready: at least 90 percent of the questions were asked in both periods. partial: too few, so
  // no change is given. none: nothing was measured before.
  state: z.enum(['ready', 'partial', 'none']),
  coveragePercent: percent,
})
export const AiSummary = z.strictObject({
  verdict: text,
  questions: count,
  origin: AnswerOrigin.nullable(),
  origins: z.array(z.strictObject({ origin: AnswerOrigin, answers: count })),
  total: Tally.nullable(),
  // In percentage points against the equally long period before.
  change: z.strictObject({ mentioned: z.int(), cited: z.int() }).nullable(),
  comparison,
  assistants: z.array(z.strictObject({ ...assistant, ...tally })),
  // The newest measurements, oldest first.
  points: z.array(z.strictObject({ day: Day, ...tally })),
  // Websites the answers link to most.
  sources: z.array(z.strictObject({ domain: text, answers: count, own: z.boolean() })),
  shareOfVoice: z.strictObject(voices),
  // Some answers are still being read, or a run is on its way. Ask again later.
  counting: z.boolean(),
  running: z.strictObject({ answers: count, expected: count }).nullable(),
})

export const VoiceInput = z.strictObject({ ...summary, ...intervalInput, topic })
export const VoiceShare = z.strictObject({
  origin: AnswerOrigin.nullable(),
  comparison,
  ...voices,
  points: z.array(
    z.strictObject({
      from: Day,
      answers: count,
      brands: z.array(z.strictObject({ domain: text, mentioned: count, sharePercent: percent })),
    }),
  ),
})

const day = StoredDay.optional().describe('A measured day. The newest answers if left out.')
export const ResultsInput = z.strictObject({
  ...summary,
  topic,
  provider,
  day,
  state: z
    .enum(['mentioned', 'cited', 'not_mentioned'])
    .optional()
    .describe(
      'Only questions with at least one answer that names the brand, links to the website or leaves the brand out. Every assistant stays listed and counted.',
    ),
  gap: z.boolean().optional().describe('true: only questions where no assistant names the brand.'),
})
const cell = {
  answerId: Id,
  mentioned: z.boolean(),
  cited: z.boolean(),
  // The place of the brand among the names of the answer.
  rank: z.int().nullable(),
}
export const Results = z.strictObject({
  // The measured days, newest first, and the one shown. Null: the newest answers of all days.
  days: z.array(Day),
  day: Day.nullable(),
  items: z.array(
    z.strictObject({
      ...{ promptId: Id, question: text, topic: text.nullable(), measuredAt: Instant },
      ...{ answers: count, mentioned: count, cited: count },
      // competitors: the stored ones this answer names.
      assistants: z.array(z.strictObject({ ...assistant, ...cell, competitors: z.array(text) })),
      // The domains these answers link to, the most frequent first, and how many there are.
      sources: z.array(z.strictObject({ domain: text, answers: count })),
      sourceCount: count,
    }),
  ),
})

export const ChangesInput = z.strictObject({
  ...summary,
  topic,
  day,
  base: StoredDay.optional().describe('The earlier day. The measured day before if left out.'),
})
const Moved = z.strictObject({ won: count, lost: count })
const Turn = z.enum(['won', 'lost']).nullable()
export const Changes = z.strictObject({
  day: Day.nullable(),
  base: Day.nullable(),
  // Questions and assistants measured on both days.
  compared: count,
  unpaired: count.nullable().describe('Answers on day without a matching answer on base.'),
  ...{ mentioned: Moved, cited: Moved, rank: Moved },
  items: z.array(
    z.strictObject({
      ...{ promptId: Id, question: text, ...assistant },
      ...{ mentioned: Turn, cited: Turn },
      rank: z.strictObject({ before: z.int(), now: z.int() }).nullable(),
      ...{ answerId: Id, earlierAnswerId: Id },
    }),
  ),
})

export const TopicsInput = z.strictObject({
  ...summary,
  interval: Interval.optional().describe('Adds the course of every topic in these steps.'),
  important: z
    .boolean()
    .optional()
    .describe('true: only topics marked as important, false: only the others.'),
})
export const TopicRows = z.strictObject({
  origin: AnswerOrigin.nullable(),
  // The own share over all topics together, to compare each topic with.
  shareOfVoicePercent: percent,
  items: z.array(
    z.strictObject({
      // Null: questions without a topic.
      topic: text.nullable(),
      // Marked by people of this website. No figure depends on it.
      important: z.boolean(),
      questions: count,
      ...tally,
      // The part of all counted answers. So much the topic counts in the total.
      weightPercent: percent,
      // For the stored keywords of this topic. A measure of its own, never part of the weight.
      searchesPerMonth: count.nullable(),
      // How many stored keywords belong to the topic, and how many of them have a volume.
      keywords: count,
      keywordsWithVolume: count,
      shareOfVoicePercent: percent,
      shareOfVoiceChangePoints: z.int().nullable(),
      // The share is at least a fifth below the one of all topics, and the topic has at least as many
      // answers or searches as the average one. Empty otherwise.
      worthWorkFor: z.array(TopicStake),
      // Null unless interval was given.
      points: z
        .array(z.strictObject({ from: Day, answers: count, shareOfVoicePercent: percent }))
        .nullable(),
    }),
  ),
})

export const BrandReportInput = z.strictObject({
  brand: chosen.brand.describe('The brand to report on. The own one if left out.'),
})
export const BrandReport = z.strictObject({
  brand: text,
  questions: count,
  models: z.array(
    z.strictObject({
      model: text,
      ...tally,
      // Some of the newest answers, those without the brand first.
      examples: z.array(z.strictObject({ question: text, measuredAt: Instant, ...cell })),
    }),
  ),
})

// ------------------------------------------------------------ brand, competitors, assistants

const spellings = z.array(brand).max(21)
export const OwnBrand = z.strictObject({
  domain: text,
  // Spellings that count as a mention, and texts that never do.
  names: z.array(text),
  excludes: z.array(text),
  // Needed to change them. Null while nothing is stored.
  version: Revision.nullable(),
  updatedAt: Instant.nullable(),
  // The brands named in the questions. known: one of the spellings above.
  questionBrands: z.array(z.strictObject({ brand: text, questions: count, known: z.boolean() })),
  // Stored answers that are still read again after a change.
  waiting: count,
})
export const CompetitorRow = z.strictObject({
  id: Id,
  version: Revision,
  domain: text,
  // The first one is shown. Without a name only its links are found.
  names: z.array(text),
  market: text,
})
export type CompetitorRow = z.infer<typeof CompetitorRow>
export const Competitors = z.strictObject({
  items: z.array(CompetitorRow),
  // Confirmed in the analysis of competitors, but not counted in AI answers yet.
  confirmed: z.array(text),
})
export const AssistantsInput = z.strictObject({
  language: chosen.language.describe('Leaves out assistants that do not answer in this language.'),
})
export const Assistants = z.strictObject({
  assistants: z.array(
    z.strictObject({
      ...{ provider: VisibilityProvider, label: text, model: text, origin: AnswerOrigin },
      // supplier: the own account of the installation, billed in US dollars.
      ...{ payer: Payer, currency: z.enum(['EUR', 'USD']) },
      // One answer. ai_preview gives the binding price.
      pricePerAnswer: z.strictObject({ usual: DecimalAmount, most: DecimalAmount }),
    }),
  ),
  // Left out because they do not answer in the language asked for.
  notInLanguage: z.array(VisibilityProvider),
})

const version = Revision.max(largestNumber)
  .nullable()
  .describe('The version last read. null while nothing is stored.')
const names = spellings.describe('Spellings of the name, the main one first. Replaces the list.')
export const ChangeBrand = z.strictObject({
  version,
  names: names.optional(),
  excludes: z
    .array(brand)
    .max(20)
    .optional()
    .describe('Texts that contain the name but mean something else. Replaces the list.'),
})
export const AdoptCompetitors = z.strictObject({
  domains: z
    .array(shortText(253))
    .min(1)
    .max(10)
    .describe('Domains listed under confirmed in ai_visibility_get, view competitors.'),
})
export const Adopted = z.strictObject({ added: count, competitors: z.array(CompetitorRow) })
export const CompetitorOnly = z.strictObject({ competitorId: Id })
export const ChangeCompetitor = z.strictObject({ competitorId: Id, version, names })

// ------------------------------------------------------------ questions

const saved = {
  id: Id,
  version: Revision,
  text,
  brand: text,
  market: text,
  language: text,
  // Watched questions are asked at every run of a schedule.
  tracked: z.boolean(),
  topic: text.nullable(),
}
const Newest = z.strictObject({
  assistants: count,
  mentioned: count,
  cited: count,
  measuredAt: Instant,
})
export const PromptRow = z.strictObject({
  ...saved,
  // The newest answer of every assistant. Null: nobody answered it yet.
  latest: Newest.nullable(),
})
export type PromptRow = z.infer<typeof PromptRow>
const words = {
  search: searchTerm(200).optional().describe('Part of the question.'),
  topic,
  ...chosen,
  tracked: z.boolean().optional().describe('true: only watched questions, false: only the others.'),
}
export const PromptsInput = z.strictObject({
  ...words,
  sort: sortBy('created', 'text').optional().describe('-created if left out.'),
})
export const Prompts = z.strictObject({
  watched: count,
  // At most this many can be watched.
  limit: count,
  items: z.array(PromptRow),
})
export const PromptInput = z.strictObject({ promptId, ...periodInput })
export const PromptDetail = z.strictObject({
  keyword: KeywordLink.optional(),
  ...saved,
  // The newest answer of every assistant in the period.
  assistants: z.array(
    z.strictObject({ ...assistant, origin: AnswerOrigin, measuredAt: Instant, ...cell }),
  ),
  // One answer for each assistant and day, oldest first.
  course: z.array(z.strictObject({ day: Day, answers: count, mentioned: count })),
})
export const PromptIdeasInput = z.strictObject({
  term: shortText(80).describe('What the questions are about, such as "hedge trimming".'),
  market: chosen.market,
  language: chosen.language,
})
export const PromptIdeas = z.strictObject({ questions: z.array(text) })

const newTopic = Topic.nullable().optional().describe('A group for questions. null removes it.')
const watch = z
  .boolean()
  .optional()
  .describe('true: asked at every run of a schedule. At most 200 for a website.')
const wording = {
  text: plainText(1200),
  brand: brand.optional().describe('The name to look for in the answers. The own brand if left out.'),
  market: chosen.market.describe('Two letters, such as DE. The one of the website if left out.'),
  language: chosen.language.describe('Two letters, such as de. The one of the website if left out.'),
}
const NewPrompt = z.strictObject({ ...wording, topic: newTopic, tracked: watch })
export type NewPrompt = z.infer<typeof NewPrompt>
export const AddPrompt = z.strictObject({
  ...wording,
  text: wording.text.optional().describe('The question as a person would ask it.'),
  topic: newTopic,
  tracked: watch,
  fromCheck: CheckNumber.optional().describe('Takes the question of this AI check instead of text.'),
})
export const ChangePrompt = z.strictObject({
  promptId,
  version: Revision,
  ...wording,
  text: wording.text.optional().describe('The question as a person would ask it.'),
  topic: newTopic,
  tracked: watch,
})
export const promptBatch = 1000
export const BulkPrompts = z.strictObject({
  questions: z.array(NewPrompt).min(1).max(100).optional().describe('New questions to add.'),
  promptIds: z.array(DocumentId).min(1).max(promptBatch).optional().describe('Questions to change.'),
  filter: z.strictObject(words).optional().describe('Changes every question that matches.'),
  topic: newTopic,
  tracked: watch,
})
export const PromptOnly = z.strictObject({ promptId })

const costs = {
  // Watched questions of the website now.
  watched: count,
  // At most this many can be watched.
  limit: count,
  schedules: FedSchedules,
}
export const WatchedPrompts = z.strictObject(costs)
export type WatchedPrompts = z.infer<typeof WatchedPrompts>
export const FromKeywords = z.strictObject({
  keywordIds: z
    .array(KeywordId)
    .min(1)
    .max(promptLimit)
    .describe('Keyword IDs from keywords_list with filter.question=true.'),
  brand: wording.brand,
  topic: Topic.optional().describe('Topic for new questions.'),
})
export type FromKeywords = z.infer<typeof FromKeywords>
export const KeywordsWatched = WatchedPrompts.extend({
  done: z.array(DocumentId).max(promptLimit),
  same: z.array(DocumentId).max(promptLimit),
  refused: z
    .array(
      z.strictObject({
        keywordId: KeywordId,
        reason: z.enum(['missing', 'not_question', 'duplicate', 'limit']),
      }),
    )
    .max(promptLimit),
})
export type KeywordsWatched = z.infer<typeof KeywordsWatched>
export const PromptSaved = z.strictObject({
  prompt: z.strictObject(saved),
  // False when the same question was there before.
  changed: z.boolean(),
  ...costs,
})
export const PromptsSaved = z.strictObject({
  changed: count,
  unchanged: count,
  // At most 200 of the changed ones.
  ids: z.array(Id),
  // duplicate: the same question exists, promptId names it. limit: 200 are watched already.
  refused: z.array(
    z.strictObject({
      promptId: Id.nullable(),
      question: text.nullable(),
      reason: z.enum(['duplicate', 'limit', 'running', 'missing']),
    }),
  ),
  ...costs,
})
export const RenameTopic = z.strictObject({
  from: Topic.describe('The topic as it is called now.'),
  to: Topic.describe('The new name. An existing one joins both topics.'),
})
// The questions that moved, so that prompt_bulk can give them their former topic back.
const moved = { questions: count, promptIds: z.array(Id).max(promptLimit) }
export const TopicChanged = z.strictObject({ topic: text, merged: z.boolean(), ...moved })
export const MarkTopics = z.strictObject({
  topics: z.array(Topic).min(1).max(promptLimit),
  important: z.boolean().describe('true marks them as important, false takes the mark off.'),
})
export const TopicsMarked = z.strictObject({
  important: z.boolean(),
  // Those that had another mark before, and names no question has.
  changed: z.array(text).max(promptLimit),
  missing: z.array(text).max(promptLimit),
})
export const TopicOnly = z.strictObject({ topic: Topic })
export const TopicCleared = z.strictObject({ topic: text, ...moved })

// ------------------------------------------------------------ answers

export const AnswersInput = z.strictObject({
  promptId: promptId.optional(),
  provider,
  origin: origin.describe('app, search or api. All of them if left out.'),
  mentioned: z.boolean().optional().describe('Whether the brand is named.'),
  ...periodInput,
})
export const AnswerRow = z.strictObject({
  ...{ id: Id, promptId: Id, question: text, ...assistant, origin: AnswerOrigin },
  measuredAt: Instant,
  // Null while the answer is still being read.
  mentioned: z.boolean().nullable(),
  cited: z.boolean().nullable(),
  rank: z.int().nullable(),
  // Domains of stored competitors whose name stands in the answer.
  competitors: z.array(text),
  // The part around the brand, or the beginning.
  excerpt: text,
  characters: count,
})
export type AnswerRow = z.infer<typeof AnswerRow>
export const Answers = z.strictObject({ items: z.array(AnswerRow) })
export const AnswerInput = z.strictObject({
  answerId: Id,
  textFrom: z.int().min(0).max(48000).optional().describe('Reads on from this character.'),
})
export const AnswerDetail = z.strictObject({
  ...{ id: Id, version: Revision, promptId: Id, question: text, ...assistant, origin: AnswerOrigin },
  measuredAt: Instant,
  mentioned: z.boolean(),
  cited: z.boolean(),
  rank: z.int().nullable(),
  // The own brand first. Null while the answer is still being read.
  brands: z
    .array(
      z.strictObject({
        ...{ domain: text, named: z.boolean(), cited: z.boolean() },
        // The place among the named brands. Null as well while the order is not known.
        rank: z.int().nullable(),
      }),
    )
    .nullable(),
  text,
  textFrom: count,
  characters: count,
  // Null: this was the end.
  textNext: count.nullable(),
  citationCount: count,
  sourceCount: count,
  // The first pages the answer links to, pages it read, and questions it proposes next.
  citations: z.array(text),
  sources: z.array(text),
  followUps: z.array(text),
})
export const ExplorationId = z.strictObject({ explorationId: DocumentId })
export const ExplorationStatus = ExplorationId.extend({ state: Exploration.shape.state })
export const ExplorationInput = ExplorationId.extend({
  provider: LiveVisibilityProvider,
  textFrom: AnswerInput.shape.textFrom,
  linksFrom: z.int().min(0).max(50).optional().describe('Read citations and sources from this offset.'),
})
export const ExplorationAnswer = ExplorationId.extend({
  provider: LiveVisibilityProvider,
  model: text,
  question: text,
  askedAt: Instant,
  text: text.nullable(),
  textFrom: count,
  characters: count,
  textNext: count.nullable(),
  citationCount: count,
  sourceCount: count,
  citations: z.array(text),
  sources: z.array(text),
  linksFrom: count,
  linksNext: count.nullable(),
  state: z.enum(['running', ...Exploration.shape.results.element.shape.state.options]),
})
export const ExplorationsInput = z.strictObject({
  search: searchTerm(200).optional().describe('Part of the question or the brand.'),
})
export const Explorations = z.strictObject({
  items: z.array(
    z.strictObject({
      ...{ id: Id, question: text, brand: text, market: text, language: text, askedAt: Instant },
      promptId: Id.nullable(),
      running: z.literal(true).optional(),
      results: z.array(
        z.strictObject({
          ...{ provider: VisibilityProvider, label: text, model: text },
          state: z.enum(['completed', 'failed', 'unavailable', 'invalid', 'unresolved', 'not_shared']),
          // Null without a readable answer.
          mentioned: z.boolean().nullable(),
          cited: z.boolean().nullable(),
          brands: z.array(text),
          citations: count,
          excerpt: text.nullable(),
        }),
      ),
    }),
  ),
})
export const SaveAnswer = z.strictObject({
  promptId,
  model: shortText(100).describe('Which assistant answered, such as "ChatGPT" or "Gemini 2.5 Pro".'),
  text: Answer.shape.response.describe('Enter the full answer with visible text.'),
  seenAt: GivenInstant.optional().describe('When it was read. Now if left out.'),
  rank: z.int().min(1).max(1000).optional().describe('Place of the brand among the names.'),
  citations: z.array(PublicPage).max(50).optional().describe('Pages the answer links to.'),
  sources: z.array(PublicPage).max(50).optional().describe('Pages it read without a link.'),
  followUps: z.array(shortText(200)).max(25).optional(),
})
export const AnswerSaved = z.strictObject({
  ...{ id: Id, promptId: Id, measuredAt: Instant },
  mentioned: z.boolean(),
  cited: z.boolean(),
})
export const AnswerOnly = z.strictObject({ answerId: Id })

// ------------------------------------------------------------ cited pages

const mentioned = z
  .boolean()
  .optional()
  .describe(
    'false: only answers that leave the brand out, to see which pages could bring it in. true: only answers that name it.',
  )
const kind = CitationKind.optional().describe(
  'cited: pages an answer links to. read: pages an assistant opened without a link. cited if left out.',
)
export const CitationsInput = z.strictObject({
  ...periodInput,
  origin,
  provider,
  mentioned,
  kind,
  owner: CitationOwner.optional().describe('own website, rival or other.'),
  search: searchTerm(200).optional().describe('Part of the address.'),
  sort: sortBy('answers', 'questions', 'last', 'item').optional().describe('-answers if left out.'),
})
const Group = z.strictObject({ answers: count, percent, changePoints: z.int().nullable() })
export const Citations = z.strictObject({
  origin: AnswerOrigin.nullable(),
  // Answers of the period, the base of every share.
  answers: count,
  // Answers with a link to one of these. One answer can link to several.
  groups: z.strictObject({ own: Group, rival: Group, other: Group }),
  items: z.array(
    z.strictObject({
      // The page without https://, or the domain.
      item: text,
      domain: text,
      owner: CitationOwner,
      answers: count,
      percent,
      questions: count,
      changePoints: z.int().nullable(),
      lastSeen: Instant,
      assistants: z.array(z.strictObject({ assistant: text, answers: count })),
    }),
  ),
})
export const CitedQuestionsInput = z.strictObject({
  item: shortText(2048).describe('A page or a domain from the views cited_pages and cited_domains.'),
  ...periodInput,
  origin,
  provider,
  mentioned,
  kind,
})
export const CitedQuestions = z.strictObject({
  item: text,
  url: text.nullable(),
  // At most 100 are listed.
  total: count,
  questions: z.array(
    z.strictObject({
      ...{ promptId: Id, question: text.nullable() },
      // Answers with this link, of all answers to the question.
      ...{ answers: count, of: count, assistants: z.array(text) },
      ...{ newestAnswerId: Id, lastSeen: Instant },
    }),
  ),
})

// ------------------------------------------------------------ runs

export const RunsInput = z.strictObject({
  source: z.enum(['schedule', 'manual']).optional(),
  states: z.array(RunState).min(1).max(RunState.options.length).optional(),
})
export const RunOnly = z.strictObject({ runId: Id })
export const AiRun = z.strictObject({
  id: Id,
  source: z.enum(['schedule', 'manual']),
  state: RunState,
  startedAt: Instant,
  finishedAt: Instant.nullable(),
  // Answers: one for each question and assistant.
  expected: count.nullable(),
  delivered: count.nullable(),
  maximumCents: known,
  chargedCents: known,
  reason: text.nullable(),
  cancellable: z.boolean(),
})
export type AiRun = z.infer<typeof AiRun>
export const AiRuns = z.strictObject({ items: z.array(AiRun) })
export const AiRunResult = AiRun.extend({
  assistants: z.array(
    z.strictObject({
      ...{ provider: VisibilityProvider, model: text },
      ...{ asked: count, delivered: count, missing: count, waiting: count },
      // Sent, but nobody knows yet whether the answer was charged. The server settles it by itself.
      unresolved: count,
      reason: VisibilityGap.nullable(),
    }),
  ),
  // Questions without an answer. A new run can ask them again.
  missing: z.array(
    z.strictObject({
      ...{ promptId: Id, question: text, provider: VisibilityProvider },
      reason: VisibilityGap.nullable(),
    }),
  ),
})

export const AiFile = z.strictObject({
  dataset: z.enum(['answers', 'citations', 'results']).describe('Which table becomes a file.'),
  format: ExportFormat.optional().describe('csv if left out.'),
  ...periodInput,
  origin,
  provider,
  promptIds: z.array(DocumentId).min(1).max(100).optional().describe('Only these questions.'),
  kind,
  by: z.enum(['pages', 'domains']).optional().describe('For citations. pages if left out.'),
})

// ------------------------------------------------------------ checks

export const CheckTool = z.enum(['mentions', 'brand', 'prompt'])
const websiteId = Id.optional().describe('Only checks of this website. All visible checks if omitted.')
export const ChecksInput = z.strictObject({
  kind: CheckTool.optional().describe(
    'mentions: stored AI answers about a topic. brand: what AI says about a brand. prompt: one question to several assistants.',
  ),
  websiteId,
})
const check = CheckNumber.describe('The number of a check.')
const started = {
  check: count,
  kind: CheckTool,
  state: CheckState,
  domain: text.nullable(),
  market: text.nullable(),
  language: text.nullable(),
  askedAt: Instant,
  // The topic, the brand or the question.
  about: text,
}
export const Checks = z.strictObject({ items: z.array(z.strictObject(started)) })
export const CheckQuestions = z.strictObject({
  skipped: count.optional(),
  items: z.array(
    z.strictObject({
      question: StoredAnswer.shape.question,
      ...QuestionFinding.shape,
      platform: StoredAnswer.shape.engine,
      volume: StoredAnswer.shape.volume,
      volumeKind: z.enum(['google_searches', 'ai_estimate']),
      answerTruncated: StoredAnswer.shape.answerTruncated,
      sourcesTruncated: StoredAnswer.shape.sourcesTruncated,
      aiRequests: StoredAnswer.shape.aiRequests,
      aiRequestsReason: StoredAnswer.shape.aiRequestsReason,
      cited: z.boolean().nullable(),
      sources: z.array(text),
    }),
  ),
})
export const CheckInput = z.strictObject({ check })
export const CheckQuestionsInput = CheckInput.extend(questionFilters)
const Sources = z.array(z.strictObject({ domain: text, answers: count }))
export const CheckResult = z.strictObject({
  ...started,
  reason: text.nullable(),
  // Only the part that fits the kind is filled.
  prompt: z
    .strictObject({
      assistants: z.array(
        z.strictObject({
          assistant: AiEngine,
          model: text.nullable(),
          // False: it gave no answer to this question.
          answered: z.boolean(),
          // Place of the brand among the names, null when it is missing or no brand was given.
          brandPlace: z.int().nullable(),
          cited: z.boolean().nullable(),
          excerpt: text.nullable(),
          sources: z.array(text),
        }),
      ),
      otherBrands: z.array(z.strictObject({ name: text, assistants: count })),
      sources: Sources,
    })
    .nullable(),
  mentions: z
    .strictObject({
      // Answers about the topic the check found, and how many of them it read.
      found: count,
      read: count,
      // Read answers with the domain among their sources, and its place among all websites.
      cited: count,
      place: z.int().nullable(),
      websites: z.array(
        z.strictObject({
          domain: text,
          own: z.boolean(),
          answers: count,
          // Of the known monthly searches behind these questions.
          reachPercent: percent,
        }),
      ),
      ownPages: z.array(z.strictObject({ url: text, answers: count })),
      // Questions with the most searches whose answers leave the domain out.
      gaps: z.array(
        z.strictObject({
          question: text,
          ...QuestionFinding.shape,
          volume: count.nullable(),
          volumeKind: z.enum(['google_searches', 'ai_estimate']),
          answerTruncated: StoredAnswer.shape.answerTruncated,
          sourcesTruncated: StoredAnswer.shape.sourcesTruncated,
          aiRequests: StoredAnswer.shape.aiRequests,
          aiRequestsReason: StoredAnswer.shape.aiRequestsReason,
          sources: z.array(text),
          months: StoredAnswer.shape.months.optional(),
          monthKeys: StoredAnswer.shape.monthKeys,
        }),
      ),
    })
    .nullable(),
  brand: z
    .strictObject({
      assistants: z.array(
        z.strictObject({
          assistant: AiEngine,
          known: z.enum(['yes', 'confused', 'no']).nullable(),
          facts: z.strictObject({ right: count, wrong: count }).nullable(),
          tone: z.enum(['positive', 'mixed', 'negative', 'neutral']).nullable(),
          // Its place among the recommendations. Null: not named.
          recommendedPlace: z.int().nullable(),
          namedBefore: z.array(text),
        }),
      ),
      wrongFacts: z.array(
        z.strictObject({
          ...{ fact: text, correct: text },
          said: z.array(z.strictObject({ assistant: AiEngine, text })),
        }),
      ),
      themes: z.array(
        z.strictObject({
          name: text,
          praise: z.array(z.strictObject({ assistant: AiEngine, quote: text })),
          criticism: z.array(z.strictObject({ assistant: AiEngine, quote: text })),
        }),
      ),
      // Mentions on websites by mood.
      web: z
        .strictObject({
          total: count,
          positive: count,
          neutral: count,
          negative: count,
          sources: Sources,
        })
        .nullable(),
    })
    .nullable(),
})
export const CheckFile = CheckQuestionsInput.extend({ format: ExportFormat.optional() })
export const CheckStopped = z.strictObject({
  check: count,
  stopped: z.boolean().describe('false: it had ended before.'),
})

// ------------------------------------------------------------ buying

const providers = z.array(VisibilityProvider).min(1).max(runProviderLimit)
const fresh = z
  .boolean()
  .optional()
  .describe('true asks again although an answer is less than a day old. A person has to approve that.')
const drafts = z
  .array(NewQuestion.extend({ id: DocumentId }))
  .min(1)
  .max(promptLimit)
  .optional()
export const QuestionsPreview = z.strictObject({
  drafts: drafts.describe(
    'New questions, saved only when bought. Needs the right to write. Supply new IDs and providers, without promptIds, topic or runId. A running paid schedule also asks the tracked ones from its next run on.',
  ),
  promptIds: z
    .array(DocumentId)
    .min(1)
    .max(promptLimit)
    .optional()
    .describe('Questions from ai_prompts_list. Without them, topic and runId: all watched ones.'),
  topic: Topic.optional().describe('All watched questions of this topic.'),
  runId: Id.optional().describe('Asks only what this earlier run left without an answer.'),
  providers: providers
    .optional()
    .describe(
      'Who is asked, needed without runId. chatgpt_app and gemini_app are the apps people use, openai and gemini the bare models. ai_visibility_get, view providers, lists what is offered here.',
    ),
  fresh,
  maxCents: maxCents.describe(
    'The most the questions may cost. Shows as many of the first ones as fit, asked to every named provider. fitted names their count.',
  ),
})
export type QuestionsPreview = z.infer<typeof QuestionsPreview>
export const TopicPreview = z.strictObject({
  topic: AiCheck.options[0].shape.topic,
  research: AiCheck.options[0].shape.research,
  engine: AiCheck.options[0].shape.engine,
  rows: AiCheck.options[0].shape.rows,
  market: chosen.market,
  language: chosen.language,
  fresh,
})
export const ExplorationPreview = ExplorationOrder.pick({
  text: true,
  market: true,
  language: true,
  brand: true,
}).extend({
  providers: z
    .array(LiveVisibilityProvider.exclude(['google_ai_mode', 'google_ai_overview']))
    .min(1)
    .max(explorerEngineLimit),
})

export const CheckPreview = z.strictObject({
  question: AiCheck.options[2].shape.question.describe('As a person would ask it, no saved question.'),
  assistants: z.array(AiEngine).min(1).max(AiEngine.options.length).describe('Who is asked.'),
  brand: brand.optional().describe('The brand to look for. The one of the website if left out.'),
  market: chosen.market,
  language: chosen.language,
  fresh,
})

// Stored with a preview, so that a person approves exactly the same.
export const QuestionsWish = z.strictObject({
  drafts,
  questions: z
    .array(z.strictObject({ prompt: DocumentId, providers }))
    .min(1)
    .max(promptLimit),
  fresh: z.boolean(),
})
export type QuestionsWish = z.infer<typeof QuestionsWish>
// One run asks all its questions to the same assistants.
export const QuestionRun = z.strictObject({
  questions: z
    .array(z.strictObject({ prompt: DocumentId, version: Revision }))
    .min(1)
    .max(promptLimit),
  terms: VisibilityTerms,
  cents: count,
})
export type QuestionRun = z.infer<typeof QuestionRun>
export const QuestionsOrder = z.strictObject({
  drafts,
  runs: z.array(QuestionRun).min(1).max(promptLimit),
})
// A tool can target any domain. The connection's website owns the purchase.
export const ToolPreview = z.strictObject({
  target: AiCheck.describe('mentions for a topic, brand for four questions, prompt for one.'),
  market: chosen.market,
  language: chosen.language,
  fresh,
})
export const CheckWish = z.strictObject({
  check: AiCheck,
  place: CheckPlace,
  fresh: z.boolean(),
})
