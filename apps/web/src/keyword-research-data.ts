import {
  normalize,
  type Detail,
  type KeywordId,
  type KeywordRow,
  type Statistics,
} from '@crawlfoundry/contracts/keywords'
import type { SearchResult } from '@crawlfoundry/contracts/monitoring'
import type { Search } from './context.ts'
import { periodStart } from './period.ts'

// Where a checked term came from. The list check keeps the evidence behind each reading.
export type Source =
  'library' | 'search' | 'landing' | 'related' | 'autocomplete' | 'questions' | 'audit'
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

// Audit evidence filters used by the list check.
export const filters = {
  krAuditTitle: (r: Idea) => !!r.audit?.some((item) => item.kind === 'krAuditTitle'),
  krAuditLink: (r: Idea) => !!r.audit?.some((item) => item.kind === 'krAuditLink'),
}
