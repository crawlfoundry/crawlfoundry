import type { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  named as names,
  ownNames,
  type BrandSpelling,
  type VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import {
  comparableCoverage,
  rivalLimit,
  summaryPointLimit,
  type PeriodComparison,
  type RivalReason,
  type ShareOfVoice,
} from '@crawlfoundry/contracts/visibility-summary'
import type { TopicStake } from '@crawlfoundry/contracts/visibility-export'
import type { visibilitySummary } from '@crawlfoundry/database'

// The arithmetic of a period, without any access to stored data.
export type Pair = visibilitySummary.Pair
export type Voice = visibilitySummary.Voice
export type Rival = { id: DocumentId; domain: string; brand: string | null }

export const bare = (host: string) => host.replace(/^www\./, '')

// Always keeps the first and the latest measurement and an even step between them.
export function thinned<T>(list: readonly T[], limit = summaryPointLimit) {
  const last = list.length - 1
  for (let step = 1; ; step++) {
    const kept = list.filter((_, i) => i === 0 || (last - i) % step === 0)
    if (kept.length <= limit || step >= last) return kept
  }
}

// Whether two periods may be compared: 90 percent of all pairs were measured in both.
export function comparison({
  all,
  common,
  before,
}: {
  all: number
  common: number
  before: boolean
}): PeriodComparison {
  if (!before || !all) return { state: 'none' }
  const coverage = Math.floor((100 * common) / all)
  return common && common * 100 >= all * comparableCoverage
    ? { state: 'ready', pairs: common, coverage }
    : { state: 'partial', coverage }
}

// A changed question is a new one. Without its stored text nothing proves that it stayed the same.
const inBoth = (pair: Pair) => pair.question !== null && pair.answers > 0 && pair.answers_before > 0
export const compared = (pairs: readonly Pair[]) =>
  comparison({
    all: pairs.length,
    common: pairs.filter(inBoth).length,
    before: pairs.some((pair) => pair.answers_before > 0),
  })

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
// Whole percentage points. Never minus zero.
export const points = (value: number) => Math.round(value) || 0

// First the share of each pair, then the mean over the pairs. So a pair that is measured more often
// does not count more.
export function changes(pairs: readonly Pair[]) {
  if (compared(pairs).state !== 'ready') return null
  const common = pairs.filter(inBoth)
  const move = (now: 'mentioned' | 'cited', then: 'mentioned_before' | 'cited_before') =>
    points(100 * mean(common.map((p) => p[now] / p.answers - p[then] / p.answers_before)))
  return {
    mentioned: move('mentioned', 'mentioned_before'),
    cited: move('cited', 'cited_before'),
  }
}

export const mentionShare = (total: { answers: number; mentioned: number }) =>
  Math.round((100 * total.mentioned) / total.answers)

export function tally(pairs: readonly Pair[]) {
  const sum = (key: 'answers' | 'mentioned' | 'cited') =>
    pairs.reduce((total, pair) => total + pair[key], 0)
  return { answers: sum('answers'), mentioned: sum('mentioned'), cited: sum('cited') }
}

export function assistants(pairs: readonly Pair[]) {
  return [...Map.groupBy(pairs, (pair) => pair.who).values()]
    .map((group) => {
      const provider: VisibilityProvider | null = group[0]?.provider ?? null
      const largest = group.reduce((a, b) => (b.answers > a.answers ? b : a))
      return { provider, model: largest.model, ...tally(group) }
    })
    .filter((row) => row.answers > 0)
    .sort((a, b) => b.mentioned - a.mentioned || a.model.localeCompare(b.model))
}

const keyOf = (row: { prompt: string; question: string | null; who: string }) =>
  JSON.stringify([row.prompt, row.question, row.who])

type Questions = ReadonlyMap<string, { text: string; brand: string }>
// Whether a question, as it was asked, names the own brand and so provokes the mention.
export const provokes =
  (questions: Questions, spelling: BrandSpelling | null) =>
  (pair: { prompt: string; question: string | null }) => {
    const question = questions.get(pair.prompt)
    return !!question && names(pair.question ?? question.text, ownNames(question.brand, spelling))
  }

type VoiceInput = {
  pairs: readonly Pair[]
  voices: readonly Voice[]
  questions: Questions
  spelling?: BrandSpelling | null
  // Null without the module. The server then names no competitor and no number of them.
  rivals: readonly Rival[] | null
  reason: RivalReason | null
  offer: string[]
  domain: string
}
export const shareOfVoice = (input: VoiceInput): ShareOfVoice => sharesOfVoice(input).share
// With the way of every brand since the period before, own first. Empty unless both can be compared.
export function sharesOfVoice({
  pairs,
  voices,
  questions,
  spelling = null,
  rivals,
  reason,
  offer,
  domain,
}: VoiceInput): { share: ShareOfVoice; moves: { domain: string; points: number }[] } {
  const naming = provokes(questions, spelling)
  const asked = pairs.filter((pair) => !naming(pair))
  const inside = new Set(asked.map(keyOf))
  const brandQuestions = new Set(
    pairs.filter((pair) => pair.answers > 0 && naming(pair)).map((pair) => pair.prompt),
  ).size
  const own = { id: null, domain, brand: null, mentioned: tally(asked).mentioned }
  const tracked = reason || !rivals ? [] : rivals.slice(0, rivalLimit)
  const counted = voices.filter((voice) => inside.has(keyOf(voice)))
  const rows = tracked.map((rival) => ({
    ...rival,
    mentioned: rival.brand
      ? counted.filter((v) => v.domain === rival.domain).reduce((sum, v) => sum + v.mentioned, 0)
      : null,
  }))
  const named = rows.filter((row) => row.mentioned !== null)
  const sum = own.mentioned + named.reduce((total, row) => total + (row.mentioned ?? 0), 0)
  // Without another brand the own share would always be 100 percent and say nothing.
  const part = (value: number | null) =>
    value === null || !sum || !named.length ? null : Math.round((100 * value) / sum)
  const moves = shareMoves(
    asked,
    counted,
    named.map((row) => row.domain),
  )
  return {
    share: {
      reason,
      offer,
      brandQuestions,
      brands: [own, ...rows].map((row) => ({ ...row, share: part(row.mentioned) })),
      change: moves[0] ?? null,
    },
    moves: moves.map((points, at) => ({ domain: at ? named[at - 1]!.domain : domain, points })),
  }
}

// Each share out of the mean of each brand over the pairs measured in both periods, the own one first.
function shareMoves(
  pairs: readonly Pair[],
  voices: readonly Voice[],
  brands: readonly string[],
): number[] {
  if (!brands.length || compared(pairs).state !== 'ready') return []
  const common = new Map(pairs.filter(inBoth).map((pair) => [keyOf(pair), pair]))
  const list = [...common.values()]
  const own = {
    now: list.reduce((sum, p) => sum + p.mentioned / p.answers, 0),
    then: list.reduce((sum, p) => sum + p.mentioned_before / p.answers_before, 0),
  }
  const heard = new Map(brands.map((brand) => [brand, { now: 0, then: 0 }]))
  for (const voice of voices) {
    const pair = common.get(keyOf(voice))
    const brand = heard.get(voice.domain)
    if (!pair || !brand) continue
    brand.now += voice.mentioned / pair.answers
    brand.then += voice.before / pair.answers_before
  }
  const each = [own, ...heard.values()]
  const all = { now: 0, then: 0 }
  for (const { now, then } of each) {
    all.now += now
    all.then += then
  }
  return all.now && all.then
    ? each.map(({ now, then }) => points(100 * (now / all.now - then / all.then)))
    : []
}

type Standing = {
  topic: string | null
  answers: number
  share: number | null
  demand: { searches: number | null }
}
// Where work on a topic pays off. Weak is an own share at least a fifth below the one of all topics
// together. Important is at least the average topic, once by answers and once by searches. The two are
// named apart and never become one number. Questions without a topic are none to work on.
export function stakes(rows: readonly Standing[], overall: number | null) {
  const named = rows.filter((row) => row.topic !== null)
  const average = (values: readonly number[]) => (values.length ? mean(values) : 0)
  const answers = average(named.flatMap((row) => row.answers || []))
  const searches = average(named.flatMap((row) => row.demand.searches || []))
  return (row: Standing): TopicStake[] => {
    if (row.topic === null || row.share === null || !overall || row.share * 5 > overall * 4) return []
    return [
      ...(row.answers && row.answers >= answers ? (['answers'] as const) : []),
      ...(row.demand.searches && row.demand.searches >= searches ? (['searches'] as const) : []),
    ]
  }
}
