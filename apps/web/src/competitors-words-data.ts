import { useEffect, useRef, useState } from 'react'
import { keepPreviousData, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  GapKind,
  GapRow,
  KeywordGapFilter,
  KeywordGapQuery,
  KeywordGaps,
} from '@crawlfoundry/contracts/competitor-insights'
import { Intent } from '@crawlfoundry/contracts/keywords'
import type {
  CompetitorHeatmap,
  FigureSource,
  KeywordTableQuery,
  Relation,
} from '@crawlfoundry/contracts/rankings'
import { usePage, type Search } from './context.ts'
import { usePoolApi, type Side } from './competitors-data.ts'
import type { Shared } from './competitors-parts.tsx'
import { useProfileApi } from './domain-profile-api.ts'
import { listOf, readRange } from './keyword-discovery-view.ts'
import { tableQuery } from './rankings-data.ts'
import { omit, useCompetitorHeatmap } from './rankings-depth.ts'
import { boughtOn } from './supplier-reading.ts'

// The keyword comparison of the analysis. It reads the saved lists of every domain or the
// tracked keywords, and gives both the same shape.

export type WordKind = NonNullable<Search['cpRel']>
export type WordSource = 'lists' | 'tracked'
export const wordKinds = [
  'gap',
  'weaker',
  'shared',
  'stronger',
  'onlyUs',
] as const satisfies readonly WordKind[]
const savedKind = {
  gap: 'missing',
  weaker: 'weaker',
  shared: 'shared',
  stronger: 'stronger',
  onlyUs: 'exclusive',
} as const satisfies Record<WordKind, GapKind>
const relations = {
  gap: 'onlyThem',
  weaker: 'behind',
  shared: 'shared',
  stronger: 'ahead',
  onlyUs: 'onlyUs',
} as const satisfies Record<WordKind, Relation | 'shared'>
export const wordSizes = [10, 25, 50] as const

// Why a domain has no place: looked and not found, only a part of its list is saved, or none.
export type Place = {
  side: Side
  position: number | null
  url: string | null
  why?: 'unranked' | 'partial' | 'missing'
}
export type Word = {
  id: string
  phrase: string
  volume: number | null
  source: FigureSource | undefined
  // Undefined: this comparison does not know the figure at all.
  difficulty: number | null | undefined
  intent: Intent | null | undefined
  traffic: number | null | undefined
  own: Place
  rivals: Place[]
  // Tracked keywords: places behind (above zero) or ahead of the best competitor.
  distance: number | null | undefined
}
export const bestOf = (word: Word) =>
  word.rivals.reduce<Place | undefined>(
    (best, place) =>
      place.position !== null && (!best || place.position < best.position!) ? place : best,
    undefined,
  )

function savedWord(row: GapRow, found: KeywordGaps, sides: Side[]): Word {
  const lists = new Map(found.compared.map((list) => [list.domain, list.whole]))
  // The own website lacks nothing here: a gap was compared with it by the supplier.
  const why = (host: string): Pick<Place, 'why'> => {
    const whole = lists.get(host)
    return { why: whole === undefined ? 'missing' : whole ? 'unranked' : 'partial' }
  }
  const [own, ...rivals] = sides
  return {
    id: row.phrase,
    phrase: row.phrase,
    volume: row.volume,
    source: row.volume === null ? undefined : boughtOn(row.volumeDay),
    difficulty: row.difficulty === null ? null : Math.round(row.difficulty),
    intent: row.intent,
    traffic: row.traffic,
    distance: undefined,
    own: {
      side: own!,
      position: row.own,
      url: null,
      ...(row.own === null && { why: 'unranked' as const }),
    },
    rivals: rivals.map((side) => {
      const hit = row.rivals.find(({ domain }) => domain === side.host)
      return hit
        ? { side, position: hit.position, url: hit.url }
        : { side, position: null, url: null, ...why(side.host) }
    }),
  }
}
function trackedWord(row: CompetitorHeatmap['rows'][number], hosts: string[], sides: Side[]): Word {
  const place = (side: Side, cell: (typeof row)['own'] | undefined): Place => ({
    side,
    position: cell?.position ?? null,
    url: null,
    ...(!cell ? { why: 'missing' } : cell.position === null ? { why: 'unranked' } : {}),
  })
  const [own, ...rivals] = sides
  return {
    id: row.id,
    phrase: row.phrase,
    volume: row.volume,
    source: row.volumeSource,
    difficulty: undefined,
    intent: undefined,
    traffic: undefined,
    distance: row.gap,
    own: place(own!, row.own),
    rivals: rivals.map((side) => place(side, row.cells[hosts.indexOf(side.host)])),
  }
}

export const rivalsIn = (search: Search, sides: Side[]) =>
  listOf(
    search.cpRivals,
    sides.slice(1).map((side) => side.host),
  )
export const intentsIn = (search: Search) => listOf(search.kwIntent, Intent.options)
type SavedFilter = Partial<KeywordGapFilter>
function savedFilter(search: Search, sides: Side[], kind: WordKind): SavedFilter {
  const text = search.kwText?.trim().slice(0, 200)
  const volume = readRange(search.kwVolume)
  const difficulty = readRange(search.kwDifficulty)
  const intents = intentsIn(search)
  const rivals = rivalsIn(search, sides)
  // Only you: against every competitor or it means nothing.
  const all = kind === 'onlyUs'
  return {
    kind: savedKind[kind],
    ...(text && { search: text }),
    ...(volume && { volume }),
    ...(difficulty && { difficulty }),
    ...(intents.length && { intents }),
    ...(!all && rivals.length && { rivals }),
    ...(!all && search.cpMin && { minRivals: search.cpMin }),
    ...(search.cpHidden && { hidden: true }),
  }
}
// The filters both comparisons share and the ones only one of them has.
export const wordFilters = {
  lists: ['kwText', 'kwVolume', 'kwDifficulty', 'kwIntent', 'cpRivals', 'cpMin', 'cpHidden'],
  tracked: ['kwText', 'kwVolume', 'kwIntent', 'rkTopic', 'rkTag'],
} as const satisfies Record<WordSource, readonly (keyof Search)[]>
export const filtered = (search: Search, source: WordSource) =>
  wordFilters[source].some((key) => search[key] !== undefined)

function savedQuery(search: Search, shared: Shared, kind: WordKind): KeywordGapQuery {
  const sort = search.cpSort === 'distance' ? undefined : search.cpSort
  return {
    ...savedFilter(search, shared.sides, kind),
    market: shared.market,
    ...(sort && { sort, direction: search.direction ?? 'asc' }),
  }
}
function trackedQuery(search: Search, shared: Shared, size: number): KeywordTableQuery {
  const { kwText, kwVolume, rkTopic, rkTag, page } = search
  const query = tableQuery(shared.r, { kwText, kwVolume, rkTopic, rkTag, page })
  const [intent] = intentsIn(search)
  const sort = search.cpSort
  return {
    ...query,
    ...(intent && { filter: { ...query.filter, intent } }),
    ...(sort === 'phrase' || sort === 'volume' || sort === 'position'
      ? { sort, desc: search.direction === 'desc' }
      : {}),
    pageSize: size,
  }
}

export type Count = { total: number; whole: boolean }
// One page of the comparison with the number of keywords per kind.
export function useWords(shared: Shared) {
  const { search } = usePage()
  const api = usePoolApi()
  const { sides, r } = shared
  const kind: WordKind = search.cpRel ?? 'gap'
  // Whoever measures keywords and has bought no comparison sees something without a purchase.
  const [first] = useState<WordSource>(() =>
    shared.measured && !shared.keywordGaps.size ? 'tracked' : 'lists',
  )
  const source = search.cpFrom ?? first
  const listed = source === 'lists'
  const page = search.page ?? 1
  const size = wordSizes.find((value) => value === search.rkSize) ?? 10
  // A fetched comparison of a competitor changes the gap.
  const stand = [...shared.keywordGaps].map(([host, { date }]) => host + date)
  const key = [...r.scope, 'word-lists', sides.map(({ host }) => host), stand]
  const query = savedQuery(search, shared, kind)
  const saved = useQuery({
    queryKey: [...key, query, page, size],
    queryFn: async ({ signal }) => ({
      kind,
      found: await api.gaps(
        { ...query, limit: size, ...(page > 1 && { cursor: String((page - 1) * size) }) },
        signal,
      ),
    }),
    enabled: listed,
    retry: false,
    placeholderData: keepPreviousData,
  })
  const sizes = useQueries({
    queries: wordKinds.map((each) => {
      const filter = { ...savedFilter(search, sides, each), market: shared.market, limit: 1 }
      return {
        queryKey: [...key, filter],
        queryFn: ({ signal }: { signal: AbortSignal }) => api.gaps(filter, signal),
        enabled: listed && each !== kind,
        retry: false,
      }
    }),
  })
  // The active list already counts all matches before paging.
  const listCount = (each: WordKind) => {
    const found =
      each === kind
        ? saved.isPlaceholderData
          ? undefined
          : saved.data?.found
        : sizes[wordKinds.indexOf(each)]?.data
    return found && { total: found.total, whole: !found.unavailable }
  }
  const back = search.direction === 'desc'
  // Without a competitor beside you there is no distance.
  const byDistance = kind !== 'onlyUs' && (search.cpSort === undefined || search.cpSort === 'distance')
  const heatQuery = trackedQuery(search, shared, size)
  const behind = search.cpSort ? back : kind !== 'stronger'
  const gap = byDistance ? (behind ? ('behind' as const) : ('ahead' as const)) : undefined
  const tracked = useCompetitorHeatmap(r, heatQuery, relations[kind], gap, !listed && shared.measured)
  const wide = {
    ...omit(heatQuery, 'facets', 'page', 'pageSize'),
    relation: relations[kind],
    ...(gap && { gap }),
  }
  const heat = tracked.data?.relations
  const heatCount = (each: WordKind) =>
    heat && {
      total: each === 'shared' ? heat.ahead + heat.behind : heat[relations[each]],
      whole: true,
    }
  const found = listed ? saved.data?.found : undefined
  const compared = query.rivals
    ? sides.filter((side) => side.own || query.rivals?.includes(side.host))
    : sides
  const rows = listed
    ? found?.rows.map((row) => savedWord(row, found, compared))
    : tracked.data?.rows.map((row) => trackedWord(row, tracked.data!.hosts, sides))
  return {
    kind,
    source,
    page,
    size,
    key,
    compared,
    query: listed ? saved : tracked,
    // The kind the rows belong to. While the next one loads the old rows stay.
    shown: listed ? (saved.data?.kind ?? kind) : kind,
    old: listed ? saved.isPlaceholderData : tracked.isPlaceholderData,
    found,
    rows,
    total: (listed ? found?.total : tracked.data?.total) ?? 0,
    count: (each: WordKind): Count | undefined => (listed ? listCount(each) : heatCount(each)),
    counting: (each: WordKind) =>
      listed
        ? each === kind
          ? saved.isFetching
          : sizes[wordKinds.indexOf(each)]!.isPending
        : shared.measured && !tracked.data && !tracked.isError,
    // What a file of all matches asks for.
    asked: listed
      ? { kind: 'competitors.keyword_gaps' as const, filter: query }
      : { kind: 'competitors.keywords' as const, filter: wide },
  }
}
export type Words = ReturnType<typeof useWords>

// The whole lists behind every kind but the gap: what is saved of each domain that is missing
// or incomplete, whether it is on its way and what the supplier has in all.
export function partialLists(found: KeywordGaps, shown: WordKind) {
  return found.compared.filter(
    (list) => !list.whole && (shown !== 'onlyUs' || list.domain !== found.domain),
  )
}

export function useWordLists(shared: Shared, words: Words) {
  const { market, sides } = shared
  const { found, shown, key } = words
  const profile = useProfileApi()
  const queries = useQueryClient()
  const partial = found ? partialLists(found, shown).map(({ domain }) => domain) : []
  const wanted = shown === 'gap' ? [] : [...(found?.missing ?? []), ...partial]
  const states = useQueries({
    queries: wanted.map((domain) => ({
      queryKey: ['word-list-state', ...shared.r.scope, domain, market],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const { modules, canBuy } = await profile.status({ domain, group: 'keywords', market }, signal)
        return { canBuy, list: modules.find((item) => item.module === 'ranked') }
      },
      retry: false,
      // Look again every six seconds while a list is on its way.
      refetchInterval: ({
        state,
      }: {
        state: { data?: { list?: { state: string } | undefined } | undefined }
      }) => (state.data?.list?.state === 'running' ? 6000 : (false as const)),
    })),
  })
  const items = wanted.map((domain, i) => {
    const data = states[i]?.data
    return {
      domain,
      side: sides.find((side) => side.host === domain),
      missing: !!found?.missing.includes(domain),
      state: data?.list?.state,
      rows: data?.list?.rows ?? null,
      total: data?.list?.total ?? null,
      reason: data?.list?.reason ?? null,
      canBuy: data?.canBuy ?? false,
    }
  })
  const running = items.filter((item) => item.state === 'running').map((item) => item.domain)
  // A list that arrived changes every kind.
  const waiting = useRef<string[]>([])
  useEffect(() => {
    const arrived = waiting.current.some((domain) => !running.includes(domain))
    waiting.current = running
    if (arrived) queries.invalidateQueries({ queryKey: key }).catch(() => undefined)
  }, [running.join()])
  return {
    items,
    running,
    refresh: () => {
      // A reused or fast delivery may never appear as running.
      queries.invalidateQueries({ queryKey: key }).catch(() => undefined)
      queries
        .invalidateQueries({ queryKey: ['word-list-state', ...shared.r.scope] })
        .catch(() => undefined)
    },
  }
}
export type WordLists = ReturnType<typeof useWordLists>
