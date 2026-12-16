import {
  normalize,
  Phrase,
  type Detail,
  type KeywordId,
  type KeywordRow,
  type Statistics,
} from '@crawlfoundry/contracts/keywords'
import type { SearchResult } from '@crawlfoundry/contracts/monitoring'
import type { Search } from './context.ts'
import { periodStart } from './period.ts'

export const modes = ['kwSimilar', 'kwQuestions', 'kwTopics'] as const
export type Mode = (typeof modes)[number]
export type Source = NonNullable<Search['kwSource']>
export type Idea = {
  id: string
  phrase: string
  source: Source | 'sample' | 'sampleAuto' | 'sampleAI'
  sampleReason?: 'krGap' | 'krSampleNear' | 'krSamplePage' | 'krSampleDrop'
  keyword?: KeywordRow
  query?: SearchResult
  shared?: { page: string; via: string; count: number }
  audit?: { kind: 'krAuditTitle' | 'krAuditLink'; path: string; from?: string; text: string }[]
  rival?: { domain: string; rank: number }
  alsoSaved?: true
  savedId?: KeywordId
  pages?: number
  topic?: string
  position?: number | null
  volume?: number | null
  difficulty?: number | null
  intent?: Statistics['intent']
  cpc?: Statistics['cpc']
}

export function savedIdeas(items: KeywordRow[]): Idea[] {
  return items.map((keyword) => {
    const metrics = keyword.metrics?.value
    const topic = keyword.topic ?? keyword.lists[0]
    return {
      id: keyword.id,
      phrase: keyword.phrase,
      source: 'library',
      keyword,
      ...(topic && { topic }),
      position: keyword.position?.organic ?? null,
      volume: metrics?.volume ?? null,
      difficulty: metrics?.difficulty ?? null,
      intent: metrics?.intent ?? null,
      cpc: metrics?.cpc ?? null,
    }
  })
}

export function matchesPosition(results: Detail['results'], position: KeywordRow['position']) {
  return (
    !!results &&
    results.source === position?.source &&
    results.observedAt === position.observedAt &&
    results.value.depth === position.depth
  )
}

// Keep the stored identity intact for opening the keyword and reviewing a separate order.
export function batchReadings(
  detail: Detail | null,
  span: Search['zeit'],
  now: number,
  shared?: KeywordRow['metrics'],
) {
  const start = periodStart(span ?? '30', now)
  const current = <T extends { observedAt: number }>(reading: T | null | undefined) =>
    reading && reading.observedAt >= start && reading.observedAt <= now ? reading : null
  const entry = detail?.entry
  const position = current(entry?.position)
  return {
    entry,
    metrics: current(entry ? entry.metrics : shared),
    position,
    evidence: detail && matchesPosition(detail.results, position) ? detail : null,
  }
}

// Console spelling variants can collapse to one database key. Never merge their measurements.
export function exactQuery(queries: SearchResult[], phrase: string) {
  const key = normalize(phrase)
  const candidates = queries.filter((q) => normalize(q.name) === key)
  return candidates.length === 1 ? candidates[0] : candidates.find((q) => q.name === phrase)
}

export function searchIdeas(queries: SearchResult[], phrase: string): Idea[] {
  const needle = normalize(phrase)
  return queries.flatMap((query, i) => {
    const parsed = Phrase.safeParse(query.name)
    if (!parsed.success || !normalize(parsed.data).includes(needle)) return []
    return [{ id: 'g' + i, phrase: parsed.data, source: 'search', query }]
  })
}

export function suggestionIdeas(items: string[]): Idea[] {
  return items.map((phrase, index) => ({ id: 'a' + index, phrase, source: 'autocomplete' }))
}

// Only classify text that already exists. The original source and wording stay visible.
const question =
  /^(?:w(?:as|ann|arum|o(?:hin|her|zu|mit|bei|für|nach|ran|rauf|rum)?|er|en|em|essen|ie(?:so|viel|lange|oft)?|elche[rsmn]?|eshalb|eswegen)|ist|sind|kann|können|darf|muss|soll(?:te)?|lohnt sich|how|what|when|where|why|which|who|whose|is|are|can|could|does|do|should|will|would|may)\b/iu
export function isQuestion(row: Idea) {
  return (
    row.source === 'sampleAI' ||
    row.source === 'sampleAuto' ||
    /\?$/u.test(row.phrase) ||
    question.test(row.phrase)
  )
}

export function reason(row: Idea) {
  if (row.source === 'sample' && row.sampleReason) return row.sampleReason
  if (row.rival) return row.position == null ? 'krGap' : 'krCompetitorAhead'
  const { query, keyword } = row
  if (query?.previous && query.clicks < query.previous.clicks) return 'krClicksDrop'
  if (query && query.impressions > 0 && query.clicks === 0) return 'krSeenNoClicks'
  const now = keyword?.position
  const prev = keyword?.previous
  if (
    now &&
    prev &&
    now.observedAt > prev.observedAt &&
    now.depth === prev.depth &&
    now.source === prev.source
  ) {
    if (prev.organic === null && now.organic !== null) return 'krNewRank'
    if (prev.organic !== null && now.organic === null) return 'krRankLost'
    if (now.organic !== null && prev.organic !== null && now.organic !== prev.organic)
      return now.organic < prev.organic ? 'krRankUp' : 'krRankDown'
  }
  if (query?.previous && query.impressions > query.previous.impressions) return 'krImpressionsRise'
  if (query?.previous && query.clicks > query.previous.clicks) return 'krClicksRise'
  if (row.pages && row.pages > 1) return 'krPagesGroup'
  const pos = row.query?.position ?? row.position
  if (pos == null) return
  if (pos > 3 && pos <= 5) return 'krAlmost'
  if (pos > 10 && pos <= 15) return 'krOutside'
  return undefined
}

export function suggestions(rows: Idea[]) {
  const choices = new Map<string, Idea>()
  for (const row of rows.toSorted(
    (a, b) =>
      Number(!!reason(b)) - Number(!!reason(a)) ||
      (b.query?.impressions ?? b.volume ?? -1) - (a.query?.impressions ?? a.volume ?? -1),
  )) {
    const key = normalize(row.phrase)
    if (!choices.has(key)) choices.set(key, row)
    if (choices.size === 4) break
  }
  return [...choices.values()]
}

export const filters = {
  krAll: () => true,
  krAuditTitle: (r: Idea) => !!r.audit?.some((item) => item.kind === 'krAuditTitle'),
  krAuditLink: (r: Idea) => !!r.audit?.some((item) => item.kind === 'krAuditLink'),
  krPurchase: (r: Idea) => r.intent === 'commercial' || r.intent === 'transactional',
  krGuides: (r: Idea) => r.intent === 'informational',
  krEasy: (r: Idea) => r.difficulty != null && r.difficulty <= 40,
  krNotRanked: (r: Idea) => r.position === null && (!!r.keyword?.position || r.source === 'sample'),
  krAutocomplete: (r: Idea) => r.source === 'sampleAuto',
  krAI: (r: Idea) => r.source === 'sampleAI',
  krRivalGap: (r: Idea) => !!r.rival && r.position === null,
  krRepeated: (r: Idea) => !!r.alsoSaved,
  krPagesGroup: (r: Idea) => !!r.pages && r.pages > 1,
}
export type FilterKey = keyof typeof filters
export const filterKeys = Object.keys(filters) as FilterKey[]

const sorters = {
  phrase: (r: Idea) => normalize(r.phrase),
  volume: (r: Idea) => r.volume,
  difficulty: (r: Idea) => r.difficulty,
  clicks: (r: Idea) => r.query?.clicks,
  impressions: (r: Idea) => r.query?.impressions,
  position: (r: Idea) => r.query?.position,
}
export function ordered(rows: Idea[], column: string | undefined, desc: boolean) {
  if (!column || !Object.hasOwn(sorters, column)) return rows
  const get = sorters[column as keyof typeof sorters]
  return rows.toSorted((a, b) => {
    const x = get(a),
      y = get(b)
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    return (desc ? -1 : 1) * (x < y ? -1 : x > y ? 1 : 0)
  })
}
export function byTopic(rows: Idea[]) {
  const groups = new Map<string | undefined, Idea[]>()
  for (const row of rows) {
    const entries = groups.get(row.topic)
    if (entries) entries.push(row)
    else groups.set(row.topic, [row])
  }
  return groups
}
export function chosenTerms(items: Idea[]) {
  const terms = new Map<string, string>()
  for (const row of items) {
    const key = normalize(row.phrase)
    if (!terms.has(key)) terms.set(key, row.phrase)
  }
  return [...terms.values()]
}
