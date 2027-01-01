import { useMemo } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExportQuery } from '@crawlfoundry/contracts/rankings'
import type {
  Baseline,
  KeywordTableQuery,
  RankFlag,
  RankingFilter,
  RankStatus,
  SavedViews,
} from '@crawlfoundry/contracts/rankings'
import { previousYear } from '@crawlfoundry/contracts/monitoring'
import type { Tone } from '@crawlfoundry/ui'
import { searchSchema, usePage, type Search } from './context.ts'
import { readRange } from './keyword-discovery-view.ts'
import { rankingsApi } from './rankings-api.ts'
import { againstOf } from './comparison.ts'
import { defaultRange, periodOf, previousOf, type RankingRange } from './period-range.ts'
import type { Label } from './messages.ts'
import { useBinned } from './trash-api.ts'

// Rankings: one period for every card, table delta and detail (period-range.ts).
// Lists are paged, sorted and filtered on the server, the browser holds one page.
export function useRankings() {
  const { data, site, generation, search } = usePage()
  const session = data.identity.session
  const { workspaceId, accessRevision } = site
  const api = useMemo(() => rankingsApi(session, site), [session, workspaceId, accessRevision])
  const range: RankingRange = search.range ?? defaultRange
  const today = new Date().toISOString().slice(0, 10)
  const period = useMemo(() => periodOf(range), [range, today])
  const against = againstOf(search, 'none')
  const previous = useMemo(
    () => (against === 'year' ? previousYear(period) : previousOf(period)),
    [period, against],
  )
  const device = search.device === 'mobile' ? 'mobile' : 'desktop'
  const filter: RankingFilter = { device, tracked: true }
  // Seven days compare with the previous measurement, longer periods with the first one.
  const baseline: Baseline = range === '7d' ? 'previous' : 'start'
  const scope = ['rankings', generation, workspaceId, accessRevision] as const
  return {
    api,
    scope,
    range,
    period,
    previous,
    device,
    filter,
    baseline,
    against,
  } as const
}
export type Rankings = ReturnType<typeof useRankings>

const read = { retry: false, placeholderData: keepPreviousData } as const
export function useSummary(r: Rankings, device = r.device, enabled = true) {
  const filter = { ...r.filter, device }
  return useQuery({
    queryKey: [...r.scope, 'summary', device, r.period] as const,
    queryFn: ({ signal }) => r.api.summary({ period: r.period, filter }, signal),
    enabled,
    retry: false,
    placeholderData: (data, prior) => {
      const key = prior?.queryKey
      return key && r.scope.every((part, i) => key[i] === part) && key[r.scope.length + 1] === device
        ? data
        : undefined
    },
  })
}
export function useTimeline(r: Rankings, previous = false, enabled = !previous || r.against !== 'none') {
  const period = previous ? r.previous : r.period
  return useQuery({
    queryKey: [...r.scope, 'timeline', period, r.filter, r.period.to],
    queryFn: ({ signal }) => r.api.timeline({ period, filter: r.filter, weightAt: r.period.to }, signal),
    enabled,
    ...read,
  })
}
export function useMovers(r: Rankings) {
  return useQuery({
    queryKey: [...r.scope, 'movers', r.period, r.filter],
    queryFn: ({ signal }) => r.api.movers({ period: r.period, filter: r.filter }, signal),
    ...read,
  })
}
export function useCompetitors(r: Rankings, limit = 25, enabled = true) {
  return useQuery({
    queryKey: [...r.scope, 'competitors', r.period, r.filter, limit],
    queryFn: ({ signal }) => r.api.competitors({ period: r.period, filter: r.filter, limit }, signal),
    enabled,
    ...read,
  })
}
// Daily values of the own website, fixed competitors and the strongest others.
export function useCompetitorTimeline(r: Rankings, limit = 5) {
  return useQuery({
    queryKey: [...r.scope, 'competitor-timeline', r.period, r.filter, limit],
    queryFn: ({ signal }) =>
      r.api.competitorTimeline({ period: r.period, filter: r.filter, limit }, signal),
    // Host sums of fresh days take about a minute, then the lines complete.
    refetchInterval: (query) => (query.state.data?.pendingDays ? 20000 : false),
    ...read,
  })
}

export const pageSizes = [10, 25, 50, 100] as const
// Without a size in the address a table card shows the rows that fill the
// window (usePageFit). The other lists fall back to 25 and 10 rows.
export const keywordPageSize = 25
export const listPageSize = 10
export type Fit = { ref: (node: HTMLElement | null) => void; rows: number | undefined }
export const sizeAddress = (next: { pageSize: number; auto?: boolean }) =>
  next.auto ? undefined : pageSizes.find((s) => s === next.pageSize)

// Several values of one column in the address: "|" between them, "~" for
// national (location) or no topic.
export function readMany(value: string | undefined): (string | null)[] {
  return [...new Set((value ?? '').split('|'))].filter(Boolean).map((v) => {
    if (v === '~') return null
    if (v === '%7E') return '~'
    return v.replace(/%(?:25|7C)/g, (code) => decodeURIComponent(code))
  })
}
// Choice values use the same escaping as individual address parts.
export function manyValue(value: string | null) {
  if (value === '~') return '%7E'
  return value?.replace(/[%|]/g, (sign) => encodeURIComponent(sign)) ?? '~'
}
export const joinMany = (parts: string[]) => parts.join('|') || undefined
export function manyAddress(values: (string | null)[]) {
  return joinMany(values.map(manyValue))
}
const clamp = (v: number | undefined, low: number, high: number) =>
  v === undefined || !Number.isFinite(v) ? undefined : Math.min(high, Math.max(low, Math.round(v)))
const bounds = (
  range: { min?: number | undefined; max?: number | undefined } | undefined,
  low: number,
  high: number,
) => {
  const min = clamp(range?.min, low, high)
  const max = clamp(range?.max, low, high)
  if (min === undefined && max === undefined) return undefined
  return min !== undefined && max !== undefined && min > max
    ? { min: max, max: min }
    : { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) }
}
// "-20_-5": change between −20 and −5 positions, either side open.
export function readDelta(value: string | undefined) {
  if (!value) return undefined
  const [from = '', to = ''] = value.split('_')
  return bounds({ min: from ? Number(from) : undefined, max: to ? Number(to) : undefined }, -99, 99)
}
export function deltaAddress(from: number | null, to: number | null) {
  if (from === null && to === null) return undefined
  const part = (v: number | null) =>
    v === null ? '' : String(Math.min(99, Math.max(-99, Math.round(v))))
  return part(from) + '_' + part(to)
}

// The table request from the address: quick filter, column filters, sort, page.
export function tableQuery(r: Rankings, search: Search, rows?: number): KeywordTableQuery {
  const show = search.rkShow
  const status: RankStatus | undefined =
    show === 'up' || show === 'down' || show === 'new' || show === 'lost' ? show : undefined
  const band = show === 'top10' ? 'top10' : show === 'notFound' ? 'unranked' : undefined
  const flag = search.rkFlag ?? (show === 'flagged' ? 'any' : undefined)
  const position = bounds(readRange(search.rkPos), 1, 100)
  const volume = bounds(readRange(search.kwVolume), 0, 2_000_000_000)
  const change = readDelta(search.rkDelta)
  const lists = readMany(search.rkTag).filter((v): v is string => v !== null)
  const locations = readMany(search.rkPlace)
  const topics = readMany(search.rkTopic)
  const text = (v: string | undefined) => v?.trim().slice(0, 180) || undefined
  const phrase = text(search.kwText)
  const without = text(search.kwOut)
  const url = text(search.rkUrl)?.slice(0, 200)
  const noUrl = text(search.rkNoUrl)?.slice(0, 200)
  return {
    period: r.period,
    filter: { ...r.filter, ...(phrase ? { search: phrase } : {}) },
    baseline: r.baseline,
    ...(status ? { status } : {}),
    ...(band ? { band } : {}),
    ...(flag ? { flag } : {}),
    ...(search.rkMeasured ? { measurement: search.rkMeasured } : {}),
    ...(url ? { url } : {}),
    ...(noUrl ? { excludeUrl: noUrl } : {}),
    ...(without ? { excludePhrase: without } : {}),
    ...(position ? { position } : {}),
    ...(volume ? { volume } : {}),
    ...(change ? { change } : {}),
    ...(lists.length ? { lists: lists.slice(0, 50) } : {}),
    ...(locations.length ? { locations: locations.slice(0, 100) } : {}),
    ...(topics.length ? { topics: topics.slice(0, 100) } : {}),
    facets: true,
    sort: search.rkSort ?? 'position',
    desc: search.direction === 'desc',
    page: search.page ?? 1,
    pageSize: search.rkSize ?? rows ?? keywordPageSize,
  }
}
// The same rows without paging, for measuring by filter.
export function exportQuery(query: KeywordTableQuery): ExportQuery {
  const paging = new Set(['page', 'pageSize', 'facets'])
  return ExportQuery.parse(Object.fromEntries(Object.entries(query).filter(([k]) => !paging.has(k))))
}
// True when a column filter or a quick filter narrows the table.
export const filterKeys = [
  'rkShow',
  'rkTag',
  'rkUrl',
  'rkNoUrl',
  'rkPos',
  'rkDelta',
  'rkFlag',
  'rkMeasured',
  'rkPlace',
  'rkTopic',
  'kwText',
  'kwOut',
  'kwVolume',
] as const satisfies (keyof Search)[]
export const narrowed = (search: Search) => filterKeys.some((key) => search[key] !== undefined)
export function resetFilters(search: Search): Search {
  const next = { ...search, page: undefined }
  for (const key of filterKeys) next[key] = undefined
  return next
}

export function useTable(r: Rankings, query: KeywordTableQuery) {
  return useQuery({
    queryKey: [...r.scope, 'keywords', query],
    queryFn: ({ signal }) => r.api.keywords(query, signal),
    ...read,
  })
}
export function useHistory(r: Rankings, keywordId: string | undefined) {
  return useQuery({
    queryKey: [...r.scope, 'history', keywordId, r.period],
    queryFn: ({ signal }) => r.api.history(keywordId ?? '', { period: r.period }, signal),
    enabled: !!keywordId,
    retry: false,
  })
}

// Why a row stands out, the most important reason first (server flags).
export const flagLabels: Record<RankFlag, Label> = {
  leftTop100: 'rkFlagLost',
  leftTop10: 'rkFlagPageOne',
  drop: 'rkFlagDrop',
  urlChanged: 'rkFlagUrl',
  multipleUrls: 'rkFlagMultiple',
  targetMismatch: 'rkFlagTarget',
}
export const flagTone = (flag: RankFlag): Tone =>
  flag === 'leftTop100' || flag === 'leftTop10' || flag === 'drop' ? 'red' : 'amber'

// Saved table views of the signed-in person, kept on the server per website.
const viewKeys = ['rkSort', 'direction', 'rkSize', ...filterKeys] as const
export function useSavedViews(r: Rankings) {
  const queries = useQueryClient()
  const binned = useBinned()
  const key = [...r.scope, 'views'] as const
  const views = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => r.api.views('rankings', signal),
    retry: false,
  })
  const items = views.data?.items ?? []
  const keep = (next: SavedViews) => queries.setQueryData(key, next)
  return {
    items: items.map((v) => ({ id: v.id, name: v.name })),
    // A taken name updates that view, so saving twice never fails.
    save: async (name: string, search: Search) => {
      const state = Object.fromEntries(
        viewKeys.filter((k) => search[k] !== undefined).map((k) => [k, search[k]]),
      )
      const same = items.find((v) => v.name === name)
      keep(
        await r.api.saveView({
          area: 'rankings',
          name,
          state,
          ...(same ? { id: same.id, version: same.version } : {}),
        }),
      )
    },
    remove: async (id: string) => {
      const name = items.find((v) => v.id === id)?.name
      keep(await r.api.removeView({ area: 'rankings', id }))
      binned({ kind: 'rankings.view', items: [id], ...(name && { name }) })
    },
    apply: (id: string, search: Search): Search | undefined => {
      const view = items.find((v) => v.id === id)
      if (!view) return undefined
      const base = Object.fromEntries(
        Object.entries(search).filter(([k]) => !(viewKeys as readonly string[]).includes(k)),
      )
      const picked = Object.fromEntries(
        Object.entries(view.state).filter(([k]) => (viewKeys as readonly string[]).includes(k)),
      )
      const parsed = searchSchema.safeParse({ ...base, ...picked, page: undefined })
      return parsed.success ? parsed.data : undefined
    },
  }
}

// Visibility bands of the distribution tile and chart.
export const bands = ['top3', 'top10', 'top20', 'rest'] as const
export function bandCounts(groups: {
  pos1: number
  pos2_3: number
  pos4_10: number
  pos11_20: number
  pos21_30: number
  pos31_40: number
  pos41_50: number
  pos51_100: number
}) {
  return [
    groups.pos1 + groups.pos2_3,
    groups.pos4_10,
    groups.pos11_20,
    groups.pos21_30 + groups.pos31_40 + groups.pos41_50 + groups.pos51_100,
  ]
}
