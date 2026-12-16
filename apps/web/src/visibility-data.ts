import type { Observation, Question } from '@crawlfoundry/contracts/visibility'
import type { Prompt } from '@crawlfoundry/contracts/documents'

export type Campaign = Pick<Prompt, 'market' | 'language' | 'brand'>
const normalize = (text: string) => text.trim().toLowerCase()
export const campaignKey = ({ market, language, brand }: Campaign) =>
  JSON.stringify([market, language, normalize(brand)])
export const sameModel = (a: string, b: string) => normalize(a) === normalize(b)

function grouped(entries: Observation[], key: (entry: Observation) => string) {
  const groups = new Map<string, Observation[]>()
  for (const item of entries) {
    const id = key(item)
    const group = groups.get(id) ?? []
    group.push(item)
    groups.set(id, group)
  }
  return [...groups.values()]
}
function pairs(entries: Observation[]) {
  return grouped(entries, (entry) => JSON.stringify([entry.prompt, normalize(entry.model)])).map(
    (group) => group.sort((a, b) => b.observedAt - a.observedAt || a.id.localeCompare(b.id)),
  )
}
export function latestAnswers(entries: Observation[]) {
  return pairs(entries).flatMap((group) => group.slice(0, 1))
}

export function summary(entries: Observation[]) {
  const groups = pairs(entries)
  let mentions = 0,
    cited = 0,
    comparisons = 0,
    change = 0,
    latest = 0,
    citations = 0
  for (const [current, previous] of groups) {
    if (!current) continue
    latest = Math.max(latest, current.observedAt)
    mentions += Number(current.mentioned)
    cited += Number(current.cited)
    citations += current.citations
    if (previous && current.observedAt !== previous.observedAt) {
      comparisons++
      change += Number(current.mentioned) - Number(previous.mentioned)
    }
  }
  return { total: groups.length, mentions, cited, citations, comparisons, change, latest }
}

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
export function promptCounts(entries: Observation[]) {
  const latest = latestAnswers(entries)
  const count = new Set(latest.filter((o) => o.mentioned).map((o) => o.prompt)).size
  const total = new Set(latest.map((o) => o.prompt)).size
  const week = weeklyChange(entries, Math.max(...latest.map((o) => o.observedAt)))
  return { count, total, week }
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

export function sourceDomains(entries: Observation[]) {
  const latest = latestAnswers(entries)
  if (!latest.every(hasLinks)) return null
  const domains = new Map<
    string,
    { domain: string; citations: number; sources: number; answers: Observation[] }
  >()
  for (const entry of latest) {
    const hosts = (urls?: string[]) => new Set(urls?.map((url) => new URL(url).hostname))
    const cited = hosts(entry.citationUrls)
    const extra = hosts(entry.sourceUrls)
    for (const domain of new Set([...cited, ...extra])) {
      const row = domains.get(domain) ?? { domain, citations: 0, sources: 0, answers: [] }
      row.citations += Number(cited.has(domain))
      row.sources += Number(extra.has(domain))
      row.answers.push(entry)
      domains.set(domain, row)
    }
  }
  return [...domains.values()].sort(
    (a, b) => b.citations - a.citations || b.sources - a.sources || a.domain.localeCompare(b.domain),
  )
}

// Use the last response as the right edge. A missing day is a gap and a
// measured day with no mention is zero. Count one answer per pair and day.
export function dailyMentions(entries: Observation[], unit: 'answers' | 'prompts' = 'answers') {
  if (!entries.length) return []
  const days = entries.map((entry) => utcDay(entry.observedAt))
  const last = Math.max(...days)
  const first = Math.max(Math.min(...days), last - 27)
  return Array.from({ length: last - first + 1 }, (_, offset) => {
    const current = offset + first
    const responses = entries.filter((entry) => utcDay(entry.observedAt) === current)
    return {
      date: new Date(current * day).toISOString().slice(0, 10),
      value: responses.length
        ? unit === 'prompts'
          ? promptCounts(responses).count
          : summary(responses).mentions
        : null,
    }
  })
}
