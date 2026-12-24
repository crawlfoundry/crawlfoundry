import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { mentions, type VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import {
  comparableCoverage,
  rivalLimit,
  summaryPointLimit,
  type PeriodComparison,
  type RivalReason,
  type ShareOfVoice,
} from '@crawlfoundry/contracts/visibility-summary'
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

export function shareOfVoice({
  pairs,
  voices,
  questions,
  rivals,
  reason,
  offer,
  domain,
}: {
  pairs: readonly Pair[]
  voices: readonly Voice[]
  questions: ReadonlyMap<string, { text: string; brand: string }>
  // Null without the module. The server then names no competitor and no number of them.
  rivals: readonly Rival[] | null
  reason: RivalReason | null
  offer: string[]
  domain: string
}): ShareOfVoice {
  const naming = (pair: Pair) => {
    const question = questions.get(pair.prompt)
    return !!question && mentions(pair.question ?? question.text, question.brand)
  }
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
  return {
    reason,
    offer,
    brandQuestions,
    brands: [own, ...rows].map((row) => ({ ...row, share: part(row.mentioned) })),
    change: ownChange(asked, counted, new Set(named.map((row) => row.domain))),
  }
}

// The own share out of the mean of each brand over the pairs measured in both periods.
function ownChange(
  pairs: readonly Pair[],
  voices: readonly Voice[],
  brands: ReadonlySet<string>,
): number | null {
  if (!brands.size || compared(pairs).state !== 'ready') return null
  const common = new Map(pairs.filter(inBoth).map((pair) => [keyOf(pair), pair]))
  const list = [...common.values()]
  const own = {
    now: list.reduce((sum, p) => sum + p.mentioned / p.answers, 0),
    then: list.reduce((sum, p) => sum + p.mentioned_before / p.answers_before, 0),
  }
  const all = { ...own }
  for (const voice of voices) {
    const pair = common.get(keyOf(voice))
    if (!pair || !brands.has(voice.domain)) continue
    all.now += voice.mentioned / pair.answers
    all.then += voice.before / pair.answers_before
  }
  return all.now && all.then ? points(100 * (own.now / all.now - own.then / all.then)) : null
}
