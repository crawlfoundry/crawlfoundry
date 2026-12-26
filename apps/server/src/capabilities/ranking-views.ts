import { instant, sorted } from '@crawlfoundry/contracts/agent/common'
import { ViewFilter, type ViewRow } from '@crawlfoundry/contracts/agent/rankings'
import { RankingSort, type SavedView } from '@crawlfoundry/contracts/rankings'

// A saved view keeps the table as the address of the page writes it (apps/web/src/rankings-data.ts).
// Programs read and write the same views in the words of the filters.

type State = Record<string, unknown>
const texts = {
  show: 'rkShow',
  state: 'rkMeasured',
  flag: 'rkFlag',
  url: 'rkUrl',
  excludeUrl: 'rkNoUrl',
  search: 'kwText',
  excludePhrase: 'kwOut',
} as const
const many = { lists: 'rkTag', locations: 'rkPlace', topics: 'rkTopic' } as const
const ranges = {
  position: { key: 'rkPos', sign: '-' },
  volume: { key: 'kwVolume', sign: '-' },
  // A change can be negative.
  change: { key: 'rkDelta', sign: '_' },
} as const
type Range = keyof typeof ranges
const names = Object.keys(ranges) as Range[]
const word = (state: State, key: string) => {
  const value = state[key]
  return typeof value === 'string' && value ? value : undefined
}
// "|" separates several values, "~" stands for none.
const written = (values: readonly (string | null)[]) =>
  values.map((v) => v?.replace(/[%|]/g, (sign) => encodeURIComponent(sign)) ?? '~').join('|')
const read = (value: string) =>
  value
    .split('|')
    .filter(Boolean)
    .map((v) => (v === '~' ? null : v.replace(/%(?:25|7C)/g, (code) => decodeURIComponent(code))))

export function stateOf(filter: ViewFilter, sort: ViewRow['sort']): Record<string, string> {
  const state: Record<string, string> = {}
  for (const [name, key] of Object.entries(texts)) {
    const value = filter[name as keyof typeof texts]
    if (value) state[key] = value
  }
  for (const [name, key] of Object.entries(many)) {
    const values = filter[name as keyof typeof many]
    if (values) state[key] = written(values)
  }
  for (const name of names) {
    const [min, max] = [filter[`${name}Min`], filter[`${name}Max`]]
    const { key, sign } = ranges[name]
    if (min !== undefined || max !== undefined) state[key] = `${min ?? ''}${sign}${max ?? ''}`
  }
  if (sort) {
    const { by, desc } = sorted(sort)
    state.rkSort = by
    if (desc) state.direction = 'desc'
  }
  return state
}
// What the app stored and no field of the filter names is left out, not guessed.
export function filterOf(state: State): ViewFilter {
  const found: Record<string, unknown> = {}
  for (const [name, key] of Object.entries(texts)) found[name] = word(state, key)
  for (const [name, key] of Object.entries(many)) {
    const value = word(state, key)
    found[name] = value && read(value)
  }
  for (const name of names) {
    const { key, sign } = ranges[name]
    const [min, max] = word(state, key)?.split(sign) ?? []
    found[`${name}Min`] = min ? Number(min) : undefined
    found[`${name}Max`] = max ? Number(max) : undefined
  }
  const kept = Object.entries(found).filter(
    ([name, value]) =>
      value !== undefined && ViewFilter.shape[name as keyof ViewFilter].safeParse(value).success,
  )
  return ViewFilter.parse(Object.fromEntries(kept))
}
export function sortOf(state: State): ViewRow['sort'] {
  const by = RankingSort.safeParse(state.rkSort)
  if (!by.success) return null
  return state.direction === 'desc' ? `-${by.data}` : by.data
}
export const viewRow = ({ id, name, state, version, updatedAt }: SavedView): ViewRow => ({
  ...{ id, name, version },
  ...{ filter: filterOf(state), sort: sortOf(state), updatedAt: instant(updatedAt) },
})
