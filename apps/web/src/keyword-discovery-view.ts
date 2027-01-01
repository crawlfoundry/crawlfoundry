import {
  CandidateFilter,
  DiscoverySource,
  Opportunity,
  type CandidatePage,
  type CandidateQuery,
  type Topic,
} from '@crawlfoundry/contracts/keyword-discovery'
import { Intent } from '@crawlfoundry/contracts/keywords'
import { orderTopics, type TopicSort } from '@crawlfoundry/contracts/research'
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
export type Quick =
  'all' | 'chances' | 'new' | 'questions' | 'ai' | 'shared' | 'easy' | 'volume' | 'hidden'
export const quickOf = (search: Search): Quick =>
  search.kwShow ?? (search.kwList === 'questions' || search.kwList === 'ai' ? search.kwList : 'all')
const quickTab = {
  all: 'all',
  chances: 'chances',
  new: 'new',
  questions: 'questions',
  shared: 'fanout',
  ai: 'fanout',
  easy: 'easy',
  volume: 'volume',
  hidden: 'all',
} as const satisfies Record<Quick, CandidateQuery['tab']>

export const quickFilters = ['chances', 'new', 'questions', 'ai', 'easy', 'volume', 'hidden'] as const

// The address keeps what a bookmark must reopen. Changing a filter starts on page one.
export const filterKeys = [
  'kwText',
  'kwMatch',
  'kwOut',
  'kwVolume',
  'kwTrend',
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
// A run opens with its topics. Whatever asks for keywords, such as an older address, shows those
// instead, and the keywords of a purchase always do.
export type Look = 'topics' | 'keywords'
const keywordKeys = ['kwSort', 'kwAsc', 'kwSize', 'kbPlace'] as const
export function lookOf(search: Search): Look {
  if (search.kwOrder) return 'keywords'
  if (search.tcLook) return search.tcLook
  const asked = filtered(search) || keywordKeys.some((key) => search[key] !== undefined)
  return asked && search.kwList !== 'topics' ? 'keywords' : 'topics'
}
export function clearFilters(search: Search): Search {
  const next: Search = { ...search, tcLook: 'keywords', page: undefined }
  for (const key of filterKeys) next[key] = undefined
  return next
}

// "100-" → at least 100, "-29" → at most 29.
export type Range = { min?: number; max?: number }
export function readRange(value: string | undefined): Range | undefined {
  if (!value) return undefined
  const [from = '', to = ''] = value.split(value.includes('..') ? '..' : '-')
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
// In the address and in the filter keywords without a topic have this name.
export const noTopic = 'none'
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
  const trend = readRange(search.kwTrend)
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
    ...(quickOf(search) === 'shared' ? { multipleModels: true } : {}),
    ...(quickOf(search) === 'hidden' ? { hidden: true } : {}),
    ...(volume ? { volume } : {}),
    ...(trend ? { trend } : {}),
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
    ...(topics.length ? { topics: topics.map((id) => (id === noTopic ? null : id)) } : {}),
  }
}

// The topics have an address of their own beside that of the keywords.
export const topicFilterKeys = ['tcText', 'tcStep', 'tcVolume', 'tcDifficulty'] as const
export const topicSortOf = (search: Search): TopicSort => search.tcSort ?? '-opportunity'
const inside = (value: number | null, range: Range | undefined) =>
  !range || (value !== null && value >= (range.min ?? 0) && value <= (range.max ?? Infinity))
// Every topic of a run arrives at once, so filters and order need no request. Larger topics come
// first among equals.
export function topicsShown(topics: readonly Topic[], search: Search) {
  const text = words(search.tcText?.toLowerCase())
  const steps = listOf(search.tcStep, Opportunity.shape.next.options)
  const volume = readRange(search.tcVolume)
  const difficulty = readRange(search.tcDifficulty)
  const found = topics.filter((topic) => {
    const names = [topic.name, ...topic.examples].map((name) => name.toLowerCase())
    return (
      names.some((name) => text.every((word) => name.includes(word))) &&
      (!steps.length || steps.includes(topic.opportunity.next)) &&
      inside(topic.volume, volume) &&
      inside(topic.difficulty, difficulty)
    )
  })
  return orderTopics(orderTopics(found), topicSortOf(search))
}
export const topicScope = (topics: string[]): CandidateQuery => ({ tab: 'all', topics })

// The same rows without their order and page.
const order = new Set(['sort', 'desc', 'page', 'pageSize'])
export const filterOf = (query: CandidateQuery) =>
  CandidateFilter.parse(Object.fromEntries(Object.entries(query).filter(([key]) => !order.has(key))))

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
  ai_answers: 'bot',
  fanout_stated: 'bot',
}
export type Row = CandidatePage['rows'][number]
// What the Search Console knew about a keyword when it was collected.
export function ownSearch(row: Row) {
  const from = row.provenance.find((p) => p.source === 'search_console' && p.clicks !== undefined)
  return from?.clicks === undefined
    ? null
    : { clicks: from.clicks, impressions: from.impressions ?? null }
}
