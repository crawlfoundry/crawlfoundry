import {
  DiscoverySource,
  type CandidatePage,
  type CandidateQuery,
  type DiscoveryLanguage,
} from '@crawlfoundry/contracts/keyword-discovery'
import { Intent } from '@crawlfoundry/contracts/keywords'
import type { Preferences } from '@crawlfoundry/contracts/settings'
import type { SymbolName } from '@crawlfoundry/ui'
import type { Search } from './context.ts'

// Pure helpers of the keyword research view: what the address holds and which
// candidate query it asks for.
export type Market = Preferences['market']
// Real pages: 25, 50 or 100 rows, 50 by default, size and page in the address.
export const pageSizes = [25, 50, 100] as const
export const pageSizeOf = (search: Search) => search.kwSize ?? 50
// Small purchases below this maximum may skip the confirmation (per person).
export const quietLimit = 10

// One table, one quick filter at a time. Old addresses with a view (?list=) keep working.
export type Quick = 'all' | 'new' | 'questions' | 'ai' | 'easy' | 'volume'
export const quickOf = (search: Search): Quick =>
  search.kwShow ?? (search.kwList === 'questions' || search.kwList === 'ai' ? search.kwList : 'all')
const quickTab = {
  all: 'all',
  new: 'new',
  questions: 'questions',
  ai: 'fanout',
  easy: 'easy',
  volume: 'volume',
} as const satisfies Record<Quick, CandidateQuery['tab']>

// The address keeps what a bookmark must reopen. Changing a filter starts on page one.
export const filterKeys = [
  'kwText',
  'kwMatch',
  'kwOut',
  'kwVolume',
  'kwDifficulty',
  'kwCpc',
  'kwWords',
  'kwIntent',
  'kwFrom',
  'kwOrder',
  'kwTopic',
  'kwShow',
  'kwList',
] as const satisfies (keyof Search)[]
export const filtered = (search: Search) => filterKeys.some((key) => search[key] !== undefined)
// Nothing narrows the run but the quick filter.
export const onlyQuick = (search: Search) =>
  filterKeys.every((key) => key === 'kwShow' || key === 'kwList' || search[key] === undefined)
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
export const topicsOf = (search: Search) => (search.kwTopic ?? '').split(',').filter(Boolean)
export const words = (text: string | undefined) =>
  (text ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 10)
    .map((w) => w.slice(0, 80))

// The town, its order and an order without it.
const orderOf = (search: Search): Pick<CandidateQuery, 'place' | 'sort'> => {
  const place = search.kbPlace
  if (place !== undefined) return { place, sort: search.kwSort ?? 'local' }
  const local = search.kwSort === 'local' || search.kwSort === 'localCpc'
  return { sort: local ? 'volume' : (search.kwSort ?? 'volume') }
}
export function candidateQuery(search: Search): CandidateQuery {
  const phrase = (search.kwText ?? '').trim().slice(0, 180)
  const include = search.kwMatch ? [] : words(search.kwText)
  const exclude = words(search.kwOut)
  const volume = readRange(search.kwVolume)
  const difficulty = readRange(search.kwDifficulty)
  const cpc = readRange(search.kwCpc)
  const wordCount = readRange(search.kwWords)
  const intent = listOf(search.kwIntent, Intent.options)
  const sources = listOf(search.kwFrom, DiscoverySource.options)
  const topics = topicsOf(search)
  return {
    tab: quickTab[quickOf(search)],
    ...orderOf(search),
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
    ...(search.kwMatch === 'starts' && phrase ? { starts: phrase } : {}),
    ...(search.kwMatch === 'exact' && phrase ? { exact: phrase } : {}),
    ...(sources.length ? { sources } : {}),
    ...(search.kwOrder ? { order: search.kwOrder } : {}),
    ...(topics.length ? { topics } : {}),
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

// The AI models that ran or named a phrase, from its origins. observed wins.
export type AiModel = { model: string; origin: 'observed' | 'stated' }
export function aiModels(provenance: Row['provenance']): AiModel[] {
  const models = new Map<string, AiModel>()
  for (const item of provenance) {
    if (!item.model || (item.source !== 'fanout' && item.source !== 'fanout_stated')) continue
    const model = item.model.split('/').at(-1) ?? item.model
    const origin = item.source === 'fanout' ? 'observed' : 'stated'
    if (models.get(model)?.origin !== 'observed') models.set(model, { model, origin })
  }
  return [...models.values()]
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
