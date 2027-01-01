import {
  Intent,
  LibraryColumn,
  Priority,
  SerpType,
  rangeFields,
  type BulkFilter,
  type Filter,
  type KeywordRow,
  type Library,
  type Market,
  type RangeBounds,
  type RangeField,
  type SavedViewState,
} from '@crawlfoundry/contracts/keywords'
import { suppliedLasts } from '@crawlfoundry/contracts/data-suppliers'
import type { Search } from './context.ts'
import { listOf } from './keyword-discovery-view.ts'
import { manyAddress, readMany } from './rankings-data.ts'

// The keyword database keeps its whole state in the address: layout, sorting,
// page size, columns and filters. This module turns the query into a server
// filter, a saved view and back.
export type Mode = 'table' | 'matrix' | 'topics' | 'board'
export const defaultColumns: LibraryColumn[] = [
  'volume',
  'aiRequests',
  'intent',
  'change',
  'trend',
  'difficulty',
  'position',
  'tags',
  'status',
]
// Templates of the columns dialog. Every column has a data source.
export const columnTemplates = {
  klStandard: defaultColumns,
  klPotential: ['volume', 'trend', 'potential', 'cpc', 'competition', 'difficulty', 'intent'],
  klRanking: ['position', 'movement', 'url', 'volume', 'targetPage', 'status'],
  klPlanning: ['status', 'priority', 'topic', 'targetPage', 'tags', 'lists', 'updated'],
} as const satisfies Record<string, readonly LibraryColumn[]>
export const offeredColumns: LibraryColumn[] = LibraryColumn.options.filter(
  (column) => column !== 'ranks',
)
export const pageSizes = [10, 25, 50, 100] as const
export const defaultOrder = { order: 'volume', desc: true } as const

export type LibraryState = {
  filter: Filter
  mode: Mode
  columns: LibraryColumn[]
  // Rows that fill the window unless a size was chosen.
  size: number | undefined
}

export function readColumns(value: string | undefined): LibraryColumn[] {
  if (!value) return defaultColumns
  const chosen = [
    ...new Set(value.split(',').flatMap((v) => LibraryColumn.safeParse(v).data ?? [])),
  ].filter((column) => offeredColumns.includes(column))
  return chosen.length ? chosen : defaultColumns
}
export function writeColumns(columns: LibraryColumn[]) {
  return columns.join(',') === defaultColumns.join(',') ? undefined : columns.join(',')
}
export const intentValues = [...Intent.options, 'unknown'] as const
export const priorityValues = [...Priority.options, 'none'] as const
export const rangeKeys = {
  volume: 'kbVolume',
  difficulty: 'kbDifficulty',
  position: 'kbPosition',
  cpc: 'kbCpc',
  potential: 'kbPotential',
  momentum: 'kbMomentum',
  competition: 'kbCompetition',
  aiRequests: 'kbAi',
  local: 'kbLocal',
} as const satisfies Record<RangeField, keyof Search>
// What the server accepts, for addresses typed by hand.
const limits: Record<RangeField, readonly [number, number]> = {
  volume: [0, 10_000_000_000],
  difficulty: [0, 100],
  position: [1, 100],
  cpc: [0, 100_000_000],
  potential: [0, 10_000_000_000],
  momentum: [-100, 1_000_000],
  competition: [0, 100],
  aiRequests: [0, 10_000_000_000],
  local: [0, 10_000_000_000],
}
// "10-20", "10-" and "-20", with a sign of its own for changes: "-20--5".
export function readRange(value: string | undefined): {
  min: number | undefined
  max: number | undefined
} {
  const [, from, to] = /^(-?\d+)?-(-?\d+)?$/.exec(value ?? '') ?? []
  const min = from === undefined ? undefined : Number(from)
  const max = to === undefined ? undefined : Number(to)
  return min !== undefined && max !== undefined && min > max ? { min: max, max: min } : { min, max }
}
export function writeRange(min: number | null | undefined, max: number | null | undefined) {
  if (min == null && max == null) return undefined
  return (
    (min == null ? '' : String(Math.round(min))) + '-' + (max == null ? '' : String(Math.round(max)))
  )
}

function readBounds(search: Search): RangeBounds {
  const bounds: RangeBounds = {}
  for (const field of rangeFields) {
    const { min, max } = readRange(search[rangeKeys[field]])
    const [low, high] = limits[field]
    const fit = (n: number) => Math.min(high, Math.max(low, n))
    if (min !== undefined) bounds[`${field}Min`] = fit(min)
    if (max !== undefined) bounds[`${field}Max`] = fit(max)
  }
  return bounds
}
const boundsOf = (source: RangeBounds): RangeBounds =>
  Object.fromEntries(
    rangeFields
      .flatMap((field) => [`${field}Min` as const, `${field}Max` as const])
      .flatMap((key) => (source[key] === undefined ? [] : [[key, source[key]]])),
  )

export function readState(search: Search, text: string, fit: number): LibraryState {
  const intents = listOf(search.kbIntent, intentValues)
  const priorities = listOf(search.kbPriority, priorityValues)
  const topics = readMany(search.kbTopic)
    .filter((topic) => topic === null || topic.length <= 64)
    .slice(0, 50)
  const size = search.kbSize
  // A town belongs to one country and language. Without them the address names none.
  const place = search.kwMarket && search.kwLanguage ? search.kbPlace : undefined
  const order = search.kbSort ?? (place === undefined ? defaultOrder.order : 'localVolume')
  const lonely = place === undefined && (order === 'localVolume' || order === 'localCpc')
  const filter: Filter = {
    order: lonely ? defaultOrder.order : order,
    desc: search.kbSort ? search.kbAsc !== '1' : defaultOrder.desc,
    page: search.page ?? 1,
    size: size ?? fit,
    ...(text.trim() && { text: text.trim().slice(0, 180) }),
    ...(search.kbList && { list: search.kbList }),
    ...(search.kbStatus && { status: search.kbStatus }),
    ...(search.kbTag && { tag: search.kbTag }),
    ...(intents.length > 0 && { intents }),
    ...(priorities.length > 0 && { priorities }),
    ...(topics.length > 0 && { topics }),
    ...(search.kbQuestion && { question: search.kbQuestion === 'yes' }),
    ...(search.kbSerp && {
      serp: {
        type: SerpType.parse(search.kbSerp.split('-')[1]),
        present: search.kbSerp.startsWith('with-'),
      },
    }),
    ...(search.kbData && { focus: 'missing' as const }),
    ...(search.kbCurrency && { cpcCurrency: search.kbCurrency }),
    ...(search.kbSupplier && { supplier: search.kbSupplier }),
    ...(search.kbPosition === 'none' && { positionBand: 'unranked' as const }),
    ...readBounds(place === undefined ? { ...search, kbLocal: undefined } : search),
    ...(search.kwMarket && { market: search.kwMarket }),
    ...(search.kwLanguage && { language: search.kwLanguage }),
    ...(search.kwDevice && { device: search.kwDevice }),
    ...(place !== undefined && {
      place,
      ...(search.kbLocalState && { localState: search.kbLocalState }),
    }),
  }
  return { filter, mode: search.kbMode ?? 'table', columns: readColumns(search.kbCols), size }
}

// Keywords of a filter without national figures.
export const withoutFigures = (data: Library | undefined) => (data ? data.total - data.withMetrics : 0)
// Rows whose national figures can be bought. A keyword with a place of its own has none, and
// one of them would refuse the order for all others.
export const lacksNational = (rows: readonly KeywordRow[]) =>
  rows.filter((row) => !row.metrics && !row.location && !askedLately(row.suppliers?.silentAt))
// The second supplier had nothing for it and is not asked again yet, neither is the first one.
export const askedLately = (at: number | null | undefined) =>
  at != null && Date.now() - at < suppliedLasts.unknown * 86400000

// The selection of a filter without paging and sorting, for bulk changes,
// the matrix and the board.
export function selection(f: Filter): BulkFilter {
  const rest: Partial<Filter> = { ...f }
  delete rest.page
  delete rest.order
  delete rest.desc
  delete rest.size
  return rest
}

export const filterKeys = [
  'kbStatus',
  'kbTag',
  'kbIntent',
  'kbTopic',
  'kbQuestion',
  'kbSerp',
  'kbData',
  'kbPriority',
  'kbVolume',
  'kbDifficulty',
  'kbLocal',
  'kbLocalState',
  'kbSupplier',
  'kbPosition',
  'kbCpc',
  'kbCurrency',
  'kbPotential',
  'kbMomentum',
  'kbCompetition',
  'kbAi',
] as const satisfies readonly (keyof Search)[]
export const libraryKeys = [
  ...filterKeys,
  'page',
  'kbMode',
  'kbSort',
  'kbAsc',
  'kbSize',
  'kbCols',
  'kbList',
  'kbView',
  'kbPlace',
] as const satisfies readonly (keyof Search)[]
export function cleared(keys: readonly (keyof Search)[]): Search {
  return Object.fromEntries(keys.map((key) => [key, undefined]))
}
export function sortSearch(order: Filter['order'], desc: boolean, place?: number): Search {
  const first = place === undefined ? defaultOrder.order : 'localVolume'
  const isDefault = order === first && desc === defaultOrder.desc
  return isDefault
    ? { kbSort: undefined, kbAsc: undefined, page: undefined }
    : { kbSort: order, kbAsc: desc ? undefined : '1', page: undefined }
}

// The town, its country and language always change together. National filters stay.
// Without a town the given country and language remain a filter. See countryFilter.
export function placeSearch(
  town?: { place?: number | undefined } & Pick<Market, 'market' | 'language'>,
): Search {
  return {
    kbPlace: town?.place,
    kwMarket: town?.market,
    kwLanguage: town?.language,
    ...cleared(['kbLocal', 'kbLocalState', 'kbSort', 'kbAsc', 'page']),
  }
}

// A country and language without a town are a filter of their own, shown as a tag.
export const countryFilter = (search: Search) =>
  !!(search.kwMarket || search.kwLanguage) && readState(search, '', 25).filter.place === undefined

export const isFiltered = (search: Search) =>
  filterKeys.some((key) => search[key] !== undefined) || countryFilter(search)
export const withoutFilters = (search: Search): Search => ({
  ...cleared(filterKeys),
  ...(countryFilter(search) && cleared(['kwMarket', 'kwLanguage'])),
  page: undefined,
})

export function toView(state: LibraryState, text: string): SavedViewState {
  const f = state.filter
  return {
    ...(text.trim() && { text: text.trim().slice(0, 180) }),
    ...(f.list && { list: f.list }),
    ...(f.status && { status: f.status }),
    ...(f.tag && { tag: f.tag }),
    ...(f.intents && { intents: f.intents }),
    ...(f.priorities && { priorities: f.priorities }),
    ...(f.topics && { topics: f.topics }),
    ...(f.focus && { focus: f.focus }),
    ...(f.question !== undefined && { question: f.question }),
    ...(f.serp && { serp: f.serp }),
    ...(f.supplier && { supplier: f.supplier }),
    ...(f.positionBand && { positionBand: f.positionBand }),
    ...(f.cpcCurrency && { cpcCurrency: f.cpcCurrency }),
    ...boundsOf(f),
    ...(f.market && { market: f.market }),
    ...(f.language && { language: f.language }),
    ...(f.place !== undefined && {
      place: f.place,
      ...(f.localState && { localState: f.localState }),
    }),
    order: f.order,
    desc: f.desc,
    columns: 'standard',
    visible: state.columns,
    ...(state.size !== undefined && { size: state.size }),
    mode: state.mode === 'board' ? 'kanban' : state.mode === 'table' ? 'table' : 'matrix',
    axis: state.mode === 'topics' ? 'status' : 'intent',
  }
}

const presetColumns = {
  standard: columnTemplates.klStandard,
  potenzial: columnTemplates.klPotential,
  ranking: columnTemplates.klRanking,
} as const
// The address of a saved view. Older views only know a column preset, one intent,
// one topic and one priority.
export function fromView(name: string, v: SavedViewState): Search {
  const columns = v.visible?.length ? v.visible : [...presetColumns[v.columns]]
  const mode: Mode =
    v.mode === 'kanban'
      ? 'board'
      : v.mode === 'matrix'
        ? v.axis === 'status'
          ? 'topics'
          : 'matrix'
        : 'table'
  const topics = v.topics ?? (v.topicState === 'unassigned' ? [null] : v.topic ? [v.topic] : [])
  const ranges: Search = {}
  for (const field of rangeFields)
    ranges[rangeKeys[field]] = writeRange(v[`${field}Min`], v[`${field}Max`])
  return {
    ...cleared(libraryKeys),
    kbView: name,
    ...placeSearch(),
    kwMarket: v.market,
    kwLanguage: v.language,
    kbPlace: v.market && v.language ? v.place : undefined,
    ...sortSearch(v.order, v.desc, v.place),
    ...ranges,
    ...(v.positionBand === 'unranked' && { kbPosition: 'none' }),
    kbLocalState: v.localState,
    kbCurrency: v.cpcCurrency,
    kbQuestion: v.question === undefined ? undefined : v.question ? 'yes' : 'no',
    kbSerp: v.serp && `${v.serp.present ? 'with' : 'without'}-${v.serp.type}`,
    kbSupplier: v.supplier,
    kbMode: mode === 'table' ? undefined : mode,
    kbSize: v.size,
    kbCols: writeColumns(columns),
    kbList: v.list,
    kbStatus: v.status,
    kbTag: v.tag,
    kbIntent: (v.intents ?? (v.intent ? [v.intent] : [])).join(',') || undefined,
    kbPriority: (v.priorities ?? (v.priority ? [v.priority] : [])).join(',') || undefined,
    kbTopic: manyAddress(topics),
    kbData: v.focus === 'missing' ? 'missing' : undefined,
  }
}

export type Quadrant = 'quick' | 'big' | 'niche' | 'hold'
export function inQuadrant(
  filter: Filter,
  quadrant: Quadrant,
  median: { volume: number; difficulty: number },
): Filter {
  const high = quadrant === 'quick' || quadrant === 'big'
  const easy = quadrant === 'quick' || quadrant === 'niche'
  return {
    ...filter,
    volumeMin: Math.max(filter.volumeMin ?? 0, high ? median.volume : 0),
    difficultyMin: Math.max(filter.difficultyMin ?? 0, easy ? 0 : median.difficulty),
    ...(!high && { volumeMax: Math.min(filter.volumeMax ?? Infinity, median.volume - 1) }),
    ...(easy && { difficultyMax: Math.min(filter.difficultyMax ?? 100, median.difficulty - 1) }),
  }
}

export function inCell(raw: number, edges: number[], cell: number) {
  // The logarithmic volume scale starts at one, difficulty at zero.
  const value = Math.max(raw, edges[0]!)
  return (
    value >= edges[cell]! &&
    (cell === edges.length - 2 ? value <= edges[cell + 1]! : value < edges[cell + 1]!)
  )
}

export function lastPage(page: number, size: number, total: number | undefined) {
  return total === undefined ? page : Math.min(page, Math.max(1, Math.ceil(total / size)))
}
