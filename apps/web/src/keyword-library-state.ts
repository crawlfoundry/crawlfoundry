import {
  LibraryColumn,
  type BulkFilter,
  type Filter,
  type SavedViewState,
} from '@crawlfoundry/contracts/keywords'
import type { Search } from './context.ts'

// The keyword database keeps its whole state in the address: layout, sorting,
// page size, columns and filters. This module turns the query into a server
// filter, a saved view and back.
export type Mode = 'table' | 'matrix' | 'topics' | 'board'
export const defaultColumns: LibraryColumn[] = [
  'intent',
  'volume',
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
export function readRange(value: string | undefined) {
  if (!value) return { min: undefined, max: undefined }
  const [from = '', to = ''] = value.split('-')
  const read = (text: string) => (text ? Number(text) : undefined)
  return { min: read(from), max: read(to) }
}
export function writeRange(min: number | null | undefined, max: number | null | undefined) {
  if (min == null && max == null) return undefined
  return (
    (min == null ? '' : String(Math.round(min))) + '-' + (max == null ? '' : String(Math.round(max)))
  )
}

export function readState(search: Search, text: string, fit: number): LibraryState {
  const volume = readRange(search.kbVolume)
  const difficulty = readRange(search.kbDifficulty)
  const size = search.kbSize
  const filter: Filter = {
    order: search.kbSort ?? defaultOrder.order,
    desc: search.kbSort ? search.kbAsc !== '1' : defaultOrder.desc,
    page: search.page ?? 1,
    size: size ?? fit,
    ...(text.trim() && { text: text.trim().slice(0, 180) }),
    ...(search.kbList && { list: search.kbList }),
    ...(search.kbStatus && { status: search.kbStatus }),
    ...(search.kbTag && { tag: search.kbTag }),
    ...(search.kbIntent && { intent: search.kbIntent }),
    ...(search.kbTopic === '~'
      ? { topicState: 'unassigned' as const }
      : search.kbTopic
        ? { topic: search.kbTopic }
        : {}),
    ...(search.kbData && { focus: 'missing' as const }),
    ...(volume.min !== undefined && { volumeMin: volume.min }),
    ...(volume.max !== undefined && { volumeMax: volume.max }),
    ...(difficulty.min !== undefined && { difficultyMin: Math.min(100, difficulty.min) }),
    ...(difficulty.max !== undefined && { difficultyMax: Math.min(100, difficulty.max) }),
    ...(search.kwMarket && { market: search.kwMarket }),
    ...(search.kwLanguage && { language: search.kwLanguage }),
    ...(search.kwDevice && { device: search.kwDevice }),
  }
  return { filter, mode: search.kbMode ?? 'table', columns: readColumns(search.kbCols), size }
}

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
  'kbData',
  'kbVolume',
  'kbDifficulty',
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
] as const satisfies readonly (keyof Search)[]
export function cleared(keys: readonly (keyof Search)[]): Search {
  return Object.fromEntries(keys.map((key) => [key, undefined]))
}
export function sortSearch(order: Filter['order'], desc: boolean): Search {
  const isDefault = order === defaultOrder.order && desc === defaultOrder.desc
  return isDefault
    ? { kbSort: undefined, kbAsc: undefined, page: undefined }
    : { kbSort: order, kbAsc: desc ? undefined : '1', page: undefined }
}

export function toView(state: LibraryState, text: string): SavedViewState {
  const f = state.filter
  return {
    ...(text.trim() && { text: text.trim().slice(0, 180) }),
    ...(f.list && { list: f.list }),
    ...(f.status && { status: f.status }),
    ...(f.tag && { tag: f.tag }),
    ...(f.intent && { intent: f.intent }),
    ...(f.topic && { topic: f.topic }),
    ...(f.topicState && { topicState: f.topicState }),
    ...(f.focus && { focus: f.focus }),
    ...(f.volumeMin !== undefined && { volumeMin: f.volumeMin }),
    ...(f.volumeMax !== undefined && { volumeMax: f.volumeMax }),
    ...(f.difficultyMin !== undefined && { difficultyMin: f.difficultyMin }),
    ...(f.difficultyMax !== undefined && { difficultyMax: f.difficultyMax }),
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
// The address of a saved view. Older views only know a column preset.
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
  return {
    ...cleared(libraryKeys),
    kbView: name,
    ...sortSearch(v.order, v.desc),
    kbMode: mode === 'table' ? undefined : mode,
    kbSize: v.size,
    kbCols: writeColumns(columns),
    kbList: v.list,
    kbStatus: v.status,
    kbTag: v.tag,
    kbIntent: v.intent,
    kbTopic: v.topicState === 'unassigned' ? '~' : v.topic,
    kbData: v.focus === 'missing' ? 'missing' : undefined,
    kbVolume: writeRange(v.volumeMin, v.volumeMax),
    kbDifficulty: writeRange(v.difficultyMin, v.difficultyMax),
  }
}
