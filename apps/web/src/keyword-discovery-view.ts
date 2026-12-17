import {
  DiscoverySource,
  type CandidatePage,
  type CandidateQuery,
  type DiscoveryLanguage,
  type FanoutMatrix,
} from '@crawlfoundry/contracts/keyword-discovery'
import { Intent } from '@crawlfoundry/contracts/keywords'
import type { Preferences } from '@crawlfoundry/contracts/settings'
import type { SymbolName } from '@crawlfoundry/ui'
import type { Search } from './context.ts'

// Pure helpers of the keyword research view: what the address holds, which
// candidate query it asks for and how the AI matrix reads per model.
export type View = 'all' | 'questions' | 'topics' | 'ai'
export type Market = Preferences['market']
// Real pages: 25, 50 or 100 rows, 50 by default, size and page in the address.
export const pageSizes = [25, 50, 100] as const
export const pageSizeOf = (search: Search) => search.kwSize ?? 50
// Small purchases below this maximum may skip the confirmation (per person).
export const quietLimit = 10

export const viewOf = (search: Search): View => search.kwList ?? 'all'

// The address keeps what a bookmark must reopen. Changing a filter starts on page one.
export const filterKeys = [
  'kwText',
  'kwOut',
  'kwVolume',
  'kwDifficulty',
  'kwCpc',
  'kwWords',
  'kwIntent',
  'kwFrom',
  'kwOrder',
  'kwTopic',
  'kwWord',
  'kwShow',
  'kwModel',
  'kwPrompt',
] as const satisfies (keyof Search)[]
export const filtered = (search: Search) => filterKeys.some((key) => search[key] !== undefined)
export function clearFilters(search: Search): Search {
  const next = { ...search, page: undefined }
  for (const key of filterKeys) next[key] = undefined
  return next
}

// "100-" → at least 100, "-29" → at most 29.
export type Range = { min?: number; max?: number }
export function readRange(value: string | undefined): Range | undefined {
  if (!value) return undefined
  const [from = '', to = ''] = value.split('-')
  const range: Range = {}
  if (from) range.min = Number(from)
  if (to) range.max = Number(to)
  if (range.min !== undefined && range.max !== undefined && range.min > range.max)
    return { min: range.max, max: range.min }
  return range.min === undefined && range.max === undefined ? undefined : range
}
export function rangeAddress(from: number | null, to: number | null) {
  if (from === null && to === null) return undefined
  const part = (n: number | null) => (n === null ? '' : String(Math.max(0, Math.round(n))))
  return part(from) + '-' + part(to)
}
export function listOf<T extends string>(value: string | undefined, allowed: readonly T[]): T[] {
  const known = new Set<string>(allowed)
  return [...new Set((value ?? '').split(','))].filter((v): v is T => known.has(v))
}
export const words = (text: string | undefined) =>
  (text ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 10)
    .map((w) => w.slice(0, 80))

export function candidateQuery(search: Search, view: View): CandidateQuery {
  const include = words(search.kwText)
  const exclude = words(search.kwOut)
  let volume = readRange(search.kwVolume)
  let difficulty = readRange(search.kwDifficulty)
  if (search.kwShow === 'easy') difficulty = { ...difficulty, max: Math.min(29, difficulty?.max ?? 29) }
  if (search.kwShow === 'volume') volume = { ...volume, min: Math.max(100, volume?.min ?? 100) }
  if (difficulty?.min !== undefined && difficulty.max !== undefined && difficulty.min > difficulty.max)
    difficulty = { max: difficulty.max }
  const cpc = readRange(search.kwCpc)
  const wordCount = readRange(search.kwWords)
  const intent = listOf(search.kwIntent, Intent.options)
  const sources = listOf(search.kwFrom, DiscoverySource.options)
  return {
    tab: view === 'questions' ? 'questions' : view === 'ai' ? 'fanout' : 'all',
    sort: search.kwSort ?? 'volume',
    desc: search.kwAsc !== '1',
    page: search.page ?? 1,
    pageSize: pageSizeOf(search),
    ...(volume ? { volume } : {}),
    ...(difficulty ? { difficulty } : {}),
    ...(cpc ? { cpc } : {}),
    ...(wordCount ? { words: wordCount } : {}),
    ...(intent.length ? { intent } : {}),
    ...(include.length ? { include } : {}),
    ...(exclude.length ? { exclude } : {}),
    ...(sources.length ? { sources } : {}),
    ...(search.kwOrder ? { order: search.kwOrder } : {}),
    ...(search.kwShow === 'new' ? { onlyNew: true } : {}),
    ...(search.kwShow === 'questions' && view === 'all' ? { onlyQuestions: true } : {}),
    ...(view === 'questions' && search.kwWord ? { questions: [search.kwWord] } : {}),
    ...(view === 'topics' && search.kwTopic ? { topic: search.kwTopic } : {}),
  }
}

// One language per market, the English one where the market speaks it too.
const marketLanguage: Partial<Record<Market, DiscoveryLanguage>> = {
  DE: 'de',
  AT: 'de',
  CH: 'de',
  FR: 'fr',
  BE: 'fr',
  ES: 'es',
}
export function regionOptions(markets: readonly Market[]) {
  return markets.flatMap((market) => {
    const own = marketLanguage[market] ?? 'en'
    return (own === 'en' ? ['en'] : [own, 'en']).map((language) => ({
      market,
      language: language as DiscoveryLanguage,
    }))
  })
}

// Phrases harvested from AI answers, one row per phrase and one mark per model.
export type ModelMark = 'observed' | 'stated' | 'none'
export type FanoutRow = {
  key: string
  query: string
  marks: ModelMark[]
  prompts: number[]
  volume: number | null
  hasVolume: boolean
}
export function fanoutRows(matrix: FanoutMatrix): FanoutRow[] {
  const rows = new Map<string, FanoutRow>()
  for (const item of matrix.queries) {
    const row = rows.get(item.key) ?? {
      key: item.key,
      query: item.query,
      marks: matrix.models.map((): ModelMark => 'none'),
      prompts: [],
      volume: item.volume,
      hasVolume: item.hasVolume,
    }
    for (const seen of item.seen) {
      const current = row.marks[seen.model]
      if (current !== undefined && current !== 'observed') row.marks[seen.model] = item.origin
      if (!row.prompts.includes(seen.prompt)) row.prompts.push(seen.prompt)
    }
    row.hasVolume ||= item.hasVolume
    row.volume ??= item.volume
    rows.set(item.key, row)
  }
  return [...rows.values()].sort(
    (a, b) =>
      b.marks.filter((m) => m !== 'none').length - a.marks.filter((m) => m !== 'none').length ||
      (b.volume ?? -1) - (a.volume ?? -1) ||
      a.query.localeCompare(b.query),
  )
}
// How a model column reads as a whole: searches shown, only named, hidden or none.
export type ModelState = 'observed' | 'stated' | 'not_exposed' | 'failed' | 'no_search' | 'pending'
export function modelState(matrix: FanoutMatrix, model: number): ModelState {
  const cells = matrix.cells.filter((cell) => cell.model === model)
  if (!cells.length) return 'pending'
  if (cells.some((cell) => cell.state === 'ok')) return 'observed'
  if (cells.some((cell) => cell.state === 'stated')) return 'stated'
  if (cells.every((cell) => cell.state === 'not_exposed')) return 'not_exposed'
  if (cells.every((cell) => cell.state === 'failed')) return 'failed'
  return 'no_search'
}

// Monthly change between the first and last trend month, in percent.
export function trendChange(trend: { volume: number }[]) {
  const first = trend[0]?.volume
  const last = trend.at(-1)?.volume
  if (first === undefined || last === undefined || trend.length < 2 || first === 0) return null
  return Math.round(((last - first) / first) * 100)
}
export const difficultyBand = (value: number) => (value < 30 ? 'easy' : value < 60 ? 'medium' : 'hard')

// Free sources in the order the bar shows them.
export const freeSources = ['autocomplete', 'questions', 'search_console', 'saved', 'audit'] as const
export const sourceIcon: Record<DiscoverySource, SymbolName> = {
  seed: 'search',
  autocomplete: 'search',
  questions: 'help',
  search_console: 'chart',
  saved: 'bookmark',
  audit: 'audit',
  serp_related: 'list',
  related: 'link',
  competitor: 'target',
  fanout: 'bot',
  fanout_stated: 'bot',
}
export type Row = CandidatePage['rows'][number]
