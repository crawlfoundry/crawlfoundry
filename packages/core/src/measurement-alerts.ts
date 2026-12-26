import type { automation, measurementAlerts } from '@crawlfoundry/database'
import { changes, compared, shareOfVoice, tally } from './visibility-figures.ts'

// The limits of the AI, local and ranking measurements. Like automation-alerts.ts every measure answers
// one question: did this run cross the limit against the measurement before it? Without a comparable
// one it stays silent. Rules, messages and channels belong to the schedules.

type Ranked = NonNullable<automation.AlertFacts['rankings']>
type Visibility = measurementAlerts.VisibilityFacts
export type MeasurementHit = {
  // The measurement before.
  at: number
  before?: number
  now?: number
  count?: number
  keywords?: { phrase: string; before?: number; now?: number | null; target?: string; page?: string }[]
  pages?: string[]
}

// Answers that wait to be counted could still change every figure.
const settled = (facts: Visibility | null) => (facts && !facts.waiting ? facts : null)
const share = (part: number, whole: number) => Math.round((100 * part) / whole)

// Percentage points of the checked points, all keywords and devices of the grid together.
function local(
  facts: measurementAlerts.LocalFacts | null,
  key: 'found' | 'top3',
  limit: number,
): MeasurementHit | null {
  const rows = (facts ?? []).filter((row) => row[key].eligible)
  const sum = (side: 'eligible' | 'before' | 'now') => rows.reduce((all, row) => all + row[key][side], 0)
  const eligible = sum('eligible')
  if (!eligible) return null
  const [before, now] = [share(sum('before'), eligible), share(sum('now'), eligible)]
  if (now >= before || before - now < limit) return null
  const lost = rows
    .map((row) => ({ phrase: row.phrase, before: row[key].before, now: row[key].now }))
    .filter((row) => row.now < row.before)
    .sort((a, b) => b.before - b.now - (a.before - a.now) || a.phrase.localeCompare(b.phrase))
  return {
    at: Math.max(...rows.map((row) => row.at)),
    ...{ before, now, count: lost.length, keywords: lost.slice(0, 3) },
  }
}

export const measurementMeasures = {
  // AI answers name the website less often, in percentage points.
  mentions_drop(facts: Visibility | null, limit: number): MeasurementHit | null {
    const known = settled(facts)
    const change = known && changes(known.pairs)?.mentioned
    if (!known || !change || -change < limit) return null
    const both = known.pairs.filter((pair) => pair.answers && pair.answers_before)
    const { answers, mentioned } = tally(both)
    const now = share(mentioned, answers)
    return { at: known.at, before: now - change, now, count: both.length }
  },
  // The own part of all named brands, in percentage points. The figure of the overview.
  voice_drop(facts: Visibility | null, limit: number): MeasurementHit | null {
    const known = settled(facts)
    if (!known) return null
    const { pairs, voices, spelling, rivals, domain } = known
    const { brands, change } = shareOfVoice({
      ...{ pairs, voices, spelling, rivals, domain, reason: rivals.length ? null : 'none', offer: [] },
      questions: new Map(known.questions.map((question) => [question.id, question])),
    })
    const now = brands[0]?.share
    if (now === null || now === undefined || !change || -change < limit) return null
    return { at: known.at, before: now - change, now, count: brands.length }
  },
  // Own pages the run before still linked to and this one does not. Counts pages.
  citations_lost(facts: Visibility | null, limit: number): MeasurementHit | null {
    const known = settled(facts)
    if (!known?.lost || known.lost < limit || compared(known.pairs).state !== 'ready') return null
    return { at: known.at, count: known.lost, pages: known.pages }
  },
  local_found_drop: (facts: measurementAlerts.LocalFacts | null, limit: number) =>
    local(facts, 'found', limit),
  local_top3_drop: (facts: measurementAlerts.LocalFacts | null, limit: number) =>
    local(facts, 'top3', limit),
  // Keywords that were on the first page and no longer are.
  top10_lost(rankings: Ranked | null, limit: number): MeasurementHit | null {
    if (!rankings || rankings.depth < 10) return null
    const lost = rankings.keywords
      .flatMap(({ phrase, before, now, at }) =>
        before !== null && before <= 10 && (now === null || now > 10)
          ? [{ phrase, before, now, at }]
          : [],
      )
      .sort((a, b) => a.before - b.before || a.phrase.localeCompare(b.phrase))
    if (!lost.length || lost.length < limit) return null
    return {
      at: Math.max(...lost.map((row) => row.at)),
      count: lost.length,
      keywords: lost.slice(0, 3).map(({ phrase, before, now }) => ({ phrase, before, now })),
    }
  },
  // Keywords for which another page than the chosen one appears since this run.
  target_changed(facts: measurementAlerts.TargetFacts | null, limit: number): MeasurementHit | null {
    if (!facts || facts.count < limit) return null
    const { at, count, keywords } = facts
    return {
      at,
      count,
      keywords: keywords.map(({ phrase, target, now }) => ({ phrase, target, page: now })),
    }
  },
}
export type MeasurementMetric = keyof typeof measurementMeasures
