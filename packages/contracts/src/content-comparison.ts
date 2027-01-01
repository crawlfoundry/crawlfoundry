import { z } from 'zod'
import { Id } from './agent/common.ts'
import { PublicPage } from './keywords.ts'
import { Market, label } from './keyword-filters.ts'
import { PageKind } from './agent/serp-benchmarks.ts'
import { PurchasePreview } from './agent/purchases.ts'
import {
  Assistant,
  ComparisonMethod,
  ComparisonReason,
  ComparisonState,
  GoogleState,
  OwnReason,
  PageReason,
  PageRole,
  PageState,
  PartKind,
  PartState,
  PlaceState,
  comparisonKind,
  comparisonLimits as limits,
  type comparisonTools,
} from './agent/content-comparison.ts'

export * from './agent/content-comparison.ts'
export { PageKind }

const count = z.int().nonnegative()
const number = z.int().positive().max(2147483647)
const page = z
  .url({ protocol: /^https?$/ })
  .max(4096)
  .refine((value) => {
    const url = URL.parse(value)
    return !!url && !url.username && !url.password && !url.port && !url.hash
  })
const title = z.string().max(500)
const word = z.string().min(1).max(100)
const position = number.max(limits.results)
const place = position.nullable()
// Read next to a missing place. Filled in on reading, never stored.
const placeState = PlaceState.optional()
const key = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,64}$/)
  .refine((value) => value !== '__proto__')
const question = z.string().min(1).max(80)
export const SourceId = key
export type SourceId = z.infer<typeof SourceId>
export const FactId = Id
export type FactId = z.infer<typeof FactId>

export const Quote = z
  .strictObject({
    text: z.string().min(3).max(limits.quote),
    source: SourceId,
    start: count,
    end: count,
  })
  .refine((q) => q.end - q.start === q.text.length)
export type Quote = z.infer<typeof Quote>

// An answer is a source too. Its quotes use offsets into Answer.text.
export const Source = z.discriminatedUnion('role', [
  z.strictObject({
    id: SourceId,
    role: PageRole,
    host: z.string().min(1).max(253),
    url: page,
    title: title.nullable(),
    place,
    placeState,
    provider: Assistant.nullable(),
    kind: PageKind.nullable(),
    state: PageState,
    reason: PageReason.nullable(),
    whole: z.boolean(),
    at: count.nullable(),
  }),
  z.strictObject({
    id: SourceId,
    role: z.literal('answer'),
    host: z.null(),
    url: z.null(),
    title: z.null(),
    place: z.null(),
    provider: Assistant,
    kind: z.null(),
    state: PartState,
    reason: ComparisonReason.nullable(),
    whole: z.boolean(),
    at: count.nullable(),
  }),
])
export type Source = z.infer<typeof Source>
export const Cell = z
  .discriminatedUnion('level', [
    z.strictObject({ source: SourceId, level: z.enum(['answered', 'mentioned']), quote: Quote }),
    z.strictObject({ source: SourceId, level: z.enum(['absent', 'unread']) }),
  ])
  .refine((cell) => !('quote' in cell) || cell.source === cell.quote.source)
export type Cell = z.infer<typeof Cell>
const sources = limits.pages + limits.assistants
export const Topic = z.strictObject({
  id: key,
  question,
  type: z.enum(['price', 'duration', 'scope', 'appointment', 'condition', 'other']),
  cells: z.array(Cell).max(sources),
})
export type Topic = z.infer<typeof Topic>
export const Answer = z
  .strictObject({
    provider: Assistant,
    state: PartState,
    reason: ComparisonReason.nullable(),
    // An absent overview is a successful measurement, never a free retry.
    noOverview: z.boolean(),
    text: z.string().max(150000).nullable(),
    mentionedAt: count.nullable(),
    sources: z.array(SourceId).max(limits.pages),
    measuredAt: count.nullable(),
  })
  .refine(
    (a) =>
      !a.noOverview ||
      (a.provider === 'google_ai_overview' &&
        a.text === null &&
        (a.state === 'ready' || a.state === 'stored')),
  )
export type Answer = z.infer<typeof Answer>
const nearest = z.strictObject({ url: page, has: z.array(word).max(80), lacks: z.array(word).max(80) })
export const Own = z.union([
  z.strictObject({
    url: page,
    title: title.nullable(),
    place,
    placeState,
    how: z.enum(['chosen', 'search', 'words']),
  }),
  z.strictObject({ reason: OwnReason, nearest: z.array(nearest).max(limits.own) }),
])
export type Own = z.infer<typeof Own>
export const DraftPart = z.union([
  z.strictObject({ text: z.string().min(1).max(2000) }),
  z.strictObject({ fact: z.union([Quote, FactId]), value: z.string().min(1).max(1000) }),
  z.strictObject({ gap: key, label: word }),
])
export type DraftPart = z.infer<typeof DraftPart>
export const Draft = z.strictObject({ topic: key, parts: z.array(DraftPart).min(1).max(100) })
export type Draft = z.infer<typeof Draft>
export const Intent = z.strictObject({
  kind: PageKind.or(z.literal('mixed')),
  counts: z.record(PageKind, count.max(limits.results)),
})
export type Intent = z.infer<typeof Intent>
// The results page behind the places. `unknown` are those of the first ten without a known page.
// Results before 2027-01 carry none. Reading derives it from the parts.
export const GooglePage = z.strictObject({
  state: GoogleState,
  unknown: z.array(position).max(limits.results),
})
export type GooglePage = z.infer<typeof GooglePage>
export function placeStateOf(place: number | null, { state, unknown }: GooglePage): PlaceState {
  if (place !== null) return 'ranked'
  if (state === 'failed' || state === 'open') return 'unknown'
  return unknown.length ? 'unclear' : 'outside'
}
const resultShape = z.strictObject({
  version: z.literal(1),
  google: GooglePage.optional(),
  intent: Intent,
  sources: z.array(Source).max(sources),
  answers: z.array(Answer).max(limits.assistants),
  topics: z.array(Topic).max(limits.topics),
  own: Own,
  drafts: z.array(Draft).max(limits.topics),
  asOf: count,
})
function distinct(values: string[]) {
  return new Set(values).size === values.length
}
function linked(result: z.infer<typeof resultShape>) {
  const byId = new Map(result.sources.map((s) => [s.id, s]))
  const providers = result.answers.map((a) => a.provider)
  const topics = result.topics.map((t) => t.id)
  if (byId.size !== result.sources.length || !distinct(topics) || !distinct(providers)) return false
  for (const role of PageRole.options) {
    const maximum = role === 'result' ? limits.results : limits[role]
    if (result.sources.filter((s) => s.role === role).length > maximum) return false
  }
  const answers = result.sources.filter((s) => s.role === 'answer')
  if (!distinct(answers.map((a) => a.provider)) || answers.length !== providers.length) return false
  if (
    !answers.every((source) =>
      result.answers.some(
        (a) => a.provider === source.provider && a.state === source.state && a.reason === source.reason,
      ),
    )
  )
    return false
  if (
    !result.answers.every((a) =>
      a.sources.every((id) => {
        const source = byId.get(id)
        return source && source.role !== 'answer'
      }),
    )
  )
    return false
  for (const topic of result.topics) {
    if (!distinct(topic.cells.map((c) => c.source))) return false
    for (const cell of topic.cells) {
      const source = byId.get(cell.source)
      if (!source || (cell.level === 'absent' && !source.whole)) return false
      if (cell.level !== 'unread' && source.state !== 'ready' && source.state !== 'stored') return false
      if (source.role === 'answer' && cell.level !== 'unread') {
        const answer = result.answers.find((a) => a.provider === source.provider)
        if (!answer?.text) return false
        if ('quote' in cell && answer.text.slice(cell.quote.start, cell.quote.end) !== cell.quote.text)
          return false
      }
    }
  }
  const gaps = result.drafts.flatMap((d) => d.parts.flatMap((p) => ('gap' in p ? [p.gap] : [])))
  if (new Set(gaps).size > limits.entries || !distinct(result.drafts.map((d) => d.topic))) return false
  return result.drafts.every(
    (d) =>
      topics.includes(d.topic) &&
      d.parts.every(
        (p) => !('fact' in p) || typeof p.fact === 'string' || byId.get(p.fact.source)?.role === 'own',
      ),
  )
}
export const Result = resultShape
  .refine(linked)
  .refine((value) => new TextEncoder().encode(JSON.stringify(value)).length <= limits.resultBytes)
export type Result = z.infer<typeof Result>
export const Entries = z
  .record(key, z.string().max(limits.value))
  .refine((v) => Object.keys(v).length <= limits.entries)
export type Entries = z.infer<typeof Entries>

export const ComparisonSearch = Market.omit({ engine: true }).extend({
  phrase: label(limits.phrase),
  assistants: z.array(Assistant).max(limits.assistants).refine(distinct),
  ownChoice: PublicPage.nullable(),
})
export type ComparisonSearch = z.infer<typeof ComparisonSearch>
export const ComparisonRow = ComparisonSearch.extend({
  id: Id,
  number,
  method: ComparisonMethod,
  state: ComparisonState,
  reason: ComparisonReason.nullable(),
  createdAt: count,
  finishedAt: count.nullable(),
  expiresAt: count,
})
export type ComparisonRow = z.infer<typeof ComparisonRow>
export const ComparisonPart = z.strictObject({
  operationId: Id,
  kind: PartKind,
  provider: Assistant.nullable(),
  state: PartState,
  reason: ComparisonReason.nullable(),
})
export type ComparisonPart = z.infer<typeof ComparisonPart>
export const ComparisonView = ComparisonRow.extend({
  visibility: z.boolean(),
  parts: z.array(ComparisonPart).max(limits.assistants + 2),
  progress: z.strictObject({ done: count.max(limits.pages), total: count.max(limits.pages) }),
  own: Own.nullable(),
  result: Result.nullable(),
  entries: Entries,
  chargedCents: count.nullable(),
})
export type ComparisonView = z.infer<typeof ComparisonView>

const id = z.strictObject({ id: Id })
const retry = id.extend({
  part: Id.describe('Operation ID of the failed part: an answer, the results page or the text.'),
})
const own = id.extend({ url: PublicPage })
const confirm = z.strictObject({ request: Id, previewId: Id, maximumCents: count })
const write = id.extend({ topics: z.array(key).min(1).max(limits.topics).refine(distinct) })
export const ComparisonPreview = z.discriminatedUnion('action', [
  ComparisonSearch.extend({ action: z.literal('start') }),
  retry.extend({ action: z.literal('retry') }),
  own.extend({ action: z.literal('own') }),
])
export type ComparisonPreview = z.infer<typeof ComparisonPreview>
export const comparisonInput = {
  list: z.strictObject({ page: number.max(1000000) }),
  read: z.union([id, z.strictObject({ number })]),
  preview: ComparisonPreview,
  start: confirm,
  stop: id,
  retry: retry.extend(confirm.shape),
  own: own.extend(confirm.shape),
  // Replace all entries. An empty value clears one field.
  fill: id.extend({ entries: Entries }),
  draft: write,
  task: id.extend({ topic: key }),
  remove: id,
}
export type ComparisonInput = {
  [K in keyof typeof comparisonInput]: z.infer<(typeof comparisonInput)[K]>
}
export const comparisonWebInput = {
  ...comparisonInput,
  preview: ComparisonPreview.refine(
    (value) => value.action !== 'start' || value.assistants.length <= limits.webAssistants,
  ),
}
export const comparisonOutput = {
  list: z.strictObject({ rows: z.array(ComparisonRow).max(25), total: count, visibility: z.boolean() }),
  read: ComparisonView,
  preview: PurchasePreview.extend({
    kind: z.literal(comparisonKind),
    comparison: PurchasePreview.shape.comparison.unwrap(),
  }),
  start: ComparisonView,
  stop: ComparisonView,
  retry: ComparisonView,
  own: ComparisonView,
  fill: ComparisonView,
  draft: z.strictObject({
    title: label(limits.phrase),
    text: z.string().max(150000),
    target: page.nullable(),
    missing: z.array(key).max(limits.entries),
  }),
  task: z.strictObject({ packageId: Id }),
  remove: z.strictObject({ removed: z.boolean() }),
} satisfies Record<keyof ComparisonInput, z.ZodType>
export type ComparisonOutput = {
  [K in keyof typeof comparisonOutput]: z.infer<(typeof comparisonOutput)[K]>
}

// Public reads use UUIDs. The website can also open a numbered bookmark.
export const comparisonAgentInput = {
  list: comparisonInput.list,
  read: id,
  preview: comparisonInput.preview,
  start: comparisonInput.start,
  stop: comparisonInput.stop,
  retry: comparisonInput.retry,
  own: comparisonInput.own,
  draft: comparisonInput.draft,
  task: comparisonInput.task,
  remove: comparisonInput.remove,
} satisfies Record<keyof typeof comparisonTools, z.ZodType>
export type ComparisonAgentInput = {
  [K in keyof typeof comparisonAgentInput]: z.infer<(typeof comparisonAgentInput)[K]>
}
export type ComparisonAgentOutput = Pick<ComparisonOutput, keyof ComparisonAgentInput>

export const ComparisonJob = z.strictObject({
  id: Id,
  workspaceId: Id,
  organizationId: Id,
  generation: Id,
  epoch: Id,
})
export type ComparisonJob = z.infer<typeof ComparisonJob>
