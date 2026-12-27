import {
  answerSummary as summary,
  grouped,
  latestAnswers,
  pairs,
  type Observation,
  type Question,
} from '@crawlfoundry/contracts/visibility'
import type { Prompt } from '@crawlfoundry/contracts/documents'

export { latestAnswers, summary }
export type Campaign = Pick<Prompt, 'market' | 'language' | 'brand'>
const normalize = (text: string) => text.trim().toLowerCase()
export const campaignKey = ({ market, language, brand }: Campaign) =>
  JSON.stringify([market, language, normalize(brand)])
export const sameModel = (a: string, b: string) => normalize(a) === normalize(b)

const day = 86_400_000
const utcDay = (timestamp: number) => Math.floor(timestamp / day)
// A weekly change requires the same measured prompts in both windows. Keep it
// separate from the comparison with the immediately preceding observation.
function weeklyChange(entries: Observation[], latest: number) {
  if (!entries.length) return null
  const end = utcDay(latest)
  const currentHits = new Set<string>()
  const previousHits = new Set<string>()
  for (const group of pairs(entries)) {
    const current = group[0]
    const before = group.find((entry) => utcDay(entry.observedAt) <= end - 7)
    if (
      !current ||
      utcDay(current.observedAt) < end - 6 ||
      !before ||
      utcDay(before.observedAt) < end - 13
    )
      return null
    if (current.mentioned) currentHits.add(current.prompt)
    if (before.mentioned) previousHits.add(before.prompt)
  }
  return currentHits.size - previousHits.size
}
export function byAssistant(entries: Observation[]) {
  return grouped(entries, (entry) => normalize(entry.model)).flatMap((list) => {
    const first = list[0]
    const stats = summary(list)
    return first ? [{ name: first.model, ...stats, week: weeklyChange(list, stats.latest) }] : []
  })
}

export function promptResults(question: Question, entries: Observation[]) {
  const latest = latestAnswers(entries.filter((entry) => entry.prompt === question.id))
  const hits = latest.filter((entry) => entry.mentioned)
  const ranks = hits.flatMap((entry) => entry.mentionRank ?? [])
  const links = latest.flatMap((entry) => [...(entry.citationUrls ?? []), ...(entry.sourceUrls ?? [])])
  const known = latest.every(hasLinks)
  const single = latest.length === 1 ? latest[0] : undefined
  return {
    id: question.id,
    text: question.body.text,
    question,
    mentions: hits.length,
    total: latest.length,
    rank: ranks.length && ranks.length === hits.length ? Math.min(...ranks) : null,
    sources: !latest.length
      ? null
      : known
        ? new Set(links).size
        : single
          ? single.citations + single.sources
          : null,
  }
}

function hasLinks(entry: Observation) {
  return (
    (entry.citationUrls?.length ?? 0) === entry.citations &&
    (entry.sourceUrls?.length ?? 0) === entry.sources
  )
}
