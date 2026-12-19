// Rankings in the browser against test doubles of the rankings read model and the
// keyword order routes: tiles and chart, one period for the whole page in the
// address, quick and column filters, saved views, sorting, real pages, selection,
// detail with page band and links, adding, measuring with a price, the states,
// keyboard and layout at three widths. 1,240 and 10,000 keywords keep one page in the DOM.
// CF_WEB_DIST serves a separately built web bundle (the shared dist stays untouched).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { BrowserContext, Page, Route } from 'playwright'
import { Detail, KeywordRow, Library } from '@crawlfoundry/contracts/keywords'
import { KeywordOrder, KeywordOrders, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import type { z } from 'zod'
import {
  CannibalQuery,
  CompetitorHeatmapQuery,
  CompetitorTimeline,
  FixedCompetitors,
  GroupQuery,
  HeatmapQuery,
  OrderKeywords,
  OverlapQuery,
  ScatterQuery,
  SerpKeywordsQuery,
  SerpQuery,
  CompetitorHeatmap,
  CompetitorOverlap,
  KeywordHistory,
  RankingCannibalization,
  RankingGroups,
  RankingHeatmap,
  RankingScatter,
  SerpKeywords,
  SerpOverview,
  MeasurePrice,
  MeasureQuotes,
  RankingCompetitors,
  RankingMovers,
  RankingSummary,
  RankingTable,
  RankingTimeline,
  SavedViews,
  type RankFlag,
  type RankingRow,
} from '@crawlfoundry/contracts/rankings'
import { CompetitorPool, PoolResult } from '@crawlfoundry/contracts/competitors'
import { product } from './product.ts'
import { accessibility, verifyLayout } from './checks.ts'

const shots = '.agent-work/staging/rank-design/built/'
const domain = 'garten.example'
const rivals = ['rosenhof.example', 'pflanzenwelt.example', 'gartenzeit.example', 'beet.example']
const words = [
  'schneiden',
  'düngen',
  'pflanzen',
  'kaufen',
  'sorten',
  'krankheiten',
  'überwintern',
  'umtopfen',
]
const day = 86400000
const cents = 3
// Own provider access: USD per keyword at Top 100 and the operator's rate.
const usdEach = 0.002
const eurPerUsd = 0.9
const now = Date.now()
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const uuid = (i: number) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
const empty = { up: 0, down: 0, unchanged: 0, new: 0, lost: 0, first: 0, unknown: 0 }
type Range = { min?: number; max?: number }
type Body = {
  period?: { from: string; to: string }
  filter?: { device?: string; search?: string; list?: string }
  status?: string | undefined
  by?: string
  columns?: number
  type?: string
  changed?: boolean
  relation?: string
  gap?: string
  conflicted?: boolean
  measurement?: string | undefined
  count?: number
  depth?: number
  band?: string
  url?: string
  flag?: string | undefined
  position?: Range
  volume?: Range
  change?: Range
  excludePhrase?: string
  excludeUrl?: string
  lists?: string[] | undefined
  locations?: (string | null)[] | undefined
  topics?: (string | null)[] | undefined
  facets?: boolean
  sort?: string
  desc?: boolean
  page?: number
  pageSize?: number
  baseline?: string
  limit?: number
  selection?: { ids?: string[]; query?: Body }
  orderId?: string
  name?: string
  id?: string
  version?: number
  state?: Record<string, unknown>
  domain?: string
  label?: string | null
}
const inRange = (value: number | null, range: Range | undefined) =>
  !range ||
  (value !== null &&
    (range.min === undefined || value >= range.min) &&
    (range.max === undefined || value <= range.max))

// Observed keywords without a measurement: never measured or in an open order.
const unmeasured = (i: number) => (i % 97 === 5 ? 'never' : i % 97 === 6 ? 'measuring' : undefined)
function row(i: number, device: 'desktop' | 'mobile'): RankingRow {
  const open = unmeasured(i)
  if (open) return { ...measuredRow(i, device), ...openRow, measurement: open }
  return measuredRow(i, device)
}
const openRow = {
  measuredAt: null,
  position: null,
  depth: null,
  url: null,
  baseline: null,
  status: null,
  change: null,
  flags: [] as RankingRow['flags'],
  sparkline: [] as RankingRow['sparkline'],
}
function measuredRow(i: number, device: 'desktop' | 'mobile'): RankingRow {
  const lost = i % 11 === 0
  const fresh = !lost && i % 17 === 0
  // A first measurement without a position.
  const first = !lost && !fresh && i % 89 === 3
  const position = lost || first ? null : 1 + ((i * 7) % 60)
  const shift = i % 5 === 0 ? 3 : i % 5 === 1 ? -6 : 0
  const before = fresh || first ? null : lost ? 8 : Math.min(100, Math.max(1, (position ?? 1) + shift))
  const status = first
    ? 'first'
    : lost
      ? 'lost'
      : fresh
        ? 'new'
        : shift > 0 && before! > position!
          ? 'up'
          : shift < 0 && before! < position!
            ? 'down'
            : 'unchanged'
  const url = position ? `https://${domain}/rosen/${i % 20}/` : null
  return {
    id: uuid(i) as RankingRow['id'],
    version: 1,
    phrase: `rosen ${words[i % 8]} ${i}`,
    market: 'DE',
    language: 'de',
    device,
    location: i % 9 === 0 ? 'Berlin' : null,
    topic: i % 7 === 0 ? 'Pflege' : null,
    lists: i % 4 === 0 ? ['Kern'] : [],
    tracked: true,
    measuredAt: now - ((i % 3) + 1) * day,
    position,
    depth: 100,
    measurement: 'measured',
    url,
    targetPage: null,
    targetMismatch: false,
    baseline: {
      measuredAt: now - 30 * day,
      position: before,
      depth: 100,
      url: i % 13 === 0 && url ? `https://${domain}/rosen/alt/` : url,
    },
    status,
    change: position && before ? before - position : null,
    flags: [
      ...(status === 'lost' ? (['leftTop100'] as const) : []),
      ...(i % 13 === 0 && url ? (['urlChanged'] as const) : []),
    ],
    features: {
      ai: i % 6 === 0 ? 'own' : 'absent',
      snippet: i % 10 === 0 ? 'other' : 'absent',
      local: 'unknown',
    },
    volume: Math.round(9000 / (1 + i / 5)),
    cpc: i % 4 === 0 ? null : { minor: 40 + i, currency: 'EUR' },
    traffic: position && position <= 10 ? Math.round(9000 / (1 + i / 5)) / 10 : 0,
    serp: i % 5 === 0 ? null : ['people_also_ask', 'images'],
    searchConsole: null,
    sparkline: Array.from({ length: 8 }, (_, k) => ({
      day: iso(now - (8 - k) * 3 * day),
      position: position ? Math.min(100, position + ((k * i) % 5)) : null,
      depth: 100,
    })),
  }
}

function days({ from, to }: { from: string; to: string }) {
  const out: string[] = []
  for (let t = Date.parse(from); t <= Date.parse(to); t += day) out.push(iso(t))
  return out
}
function groups(n: number, lift: number) {
  // Shares add up to 80 %, so lifts up to 0.45 stay below every measured keyword.
  const scale = (share: number) => Math.round(n * share * (1 + lift / 2))
  return {
    pos1: scale(0.02),
    pos2_3: scale(0.05),
    pos4_10: scale(0.15),
    pos11_20: scale(0.18),
    pos21_30: scale(0.12),
    pos31_40: scale(0.08),
    pos41_50: scale(0.06),
    pos51_100: scale(0.14),
  }
}
function state(n: number, lift: number) {
  const g = groups(n, lift)
  const ranked = Object.values(g).reduce((a, b) => a + b, 0)
  const top3 = g.pos1 + g.pos2_3
  const top10 = top3 + g.pos4_10
  return {
    measured: n,
    ranked,
    notFound: n - ranked,
    beyond: 0,
    visibility: Math.min(100, 18 + lift * 20),
    visibilityVolume: n ? Math.min(100, 26 + lift * 20) : null,
    volumeKnown: Math.max(0, n - 40),
    averagePosition: n ? 24 - lift * 6 : null,
    groups: g,
    top3,
    top10,
    top20: top10 + g.pos11_20,
    top50: top10 + g.pos11_20 + g.pos21_30 + g.pos31_40 + g.pos41_50,
    top100: ranked,
    nearTop10: g.pos11_20,
    estimatedClicks: n ? 1200 + lift * 300 : null,
    demand: n
      ? { pos1_3: 9000, pos4_10: 5400, pos11_20: 2100, pos21_100: 800, notFound: 300, unknownVolume: 40 }
      : null,
  }
}

// Result features of a fake row: the stored types plus the owned AI overview.
const serpOf = (r: RankingRow) =>
  r.serp === null ? [] : [...r.serp, ...(r.features.ai !== 'absent' ? ['ai_overview'] : [])]
const serpChanges = (r: RankingRow) =>
  r.serp !== null && parseInt(r.id.slice(-4), 16) % 7 === 0 ? ['images'] : []

// The rankings read model for one workspace, kept in memory for one test.
function rankings(
  workspaceId: string,
  release: string,
  quote: (ids: string[]) => ReturnType<typeof KeywordQuote.parse>,
  operator: () => boolean,
) {
  const fake = {
    total: 1240,
    requests: [] as { path: string; body: Body }[],
    // Requests the real request schema refused: must stay empty.
    rejected: [] as string[],
    views: [] as SavedViews['items'],
    // Only measurements from before element types were stored.
    bare: false,
    // Measurements in the timeline: every day of the period, or only the newest ones.
    points: undefined as number | undefined,
    fixed: [{ host: rivals[0]!, label: 'Rosenhof', createdAt: now - 9 * day }] as {
      host: string
      label: string | null
      createdAt: number
    }[],
  }
  const cache = new Map<string, RankingRow[]>()
  const rows = (device: 'desktop' | 'mobile') => {
    const key = device + fake.total
    if (!cache.has(key))
      cache.set(
        key,
        Array.from({ length: fake.total }, (_, i) => row(i, device)),
      )
    return cache.get(key)!
  }
  function select(body: Body) {
    const filter = body.filter ?? {}
    const device = filter.device === 'mobile' ? 'mobile' : 'desktop'
    const band = body.band
    const limit = { top3: 3, top10: 10, top20: 20, top50: 50, top100: 100 }[band ?? ''] ?? 100
    return rows(device).filter(
      (r) =>
        (!filter.search || r.phrase.includes(filter.search)) &&
        (!filter.list || r.lists.includes(filter.list)) &&
        (!body.status || r.status === body.status) &&
        (!body.measurement || r.measurement === body.measurement) &&
        (!body.url || (r.url ?? '').includes(body.url)) &&
        (!body.excludeUrl || !(r.url ?? '').includes(body.excludeUrl)) &&
        (!body.excludePhrase || !r.phrase.includes(body.excludePhrase)) &&
        (!body.flag ||
          (body.flag === 'any' ? r.flags.length > 0 : r.flags.includes(body.flag as RankFlag))) &&
        inRange(r.position, body.position) &&
        inRange(r.volume, body.volume) &&
        inRange(r.change, body.change) &&
        (!body.lists || body.lists.some((l) => r.lists.includes(l))) &&
        (!body.locations || body.locations.includes(r.location)) &&
        (!body.topics || body.topics.includes(r.topic)) &&
        (band === 'notFound'
          ? r.position === null
          : !band || (r.position !== null && r.position <= limit)),
    )
  }
  // Counts per value of each column under every other filter.
  function facets(body: Body) {
    const count = <T>(list: RankingRow[], pick: (r: RankingRow) => T[]) => {
      const out = new Map<T, number>()
      for (const r of list) for (const v of pick(r)) out.set(v, (out.get(v) ?? 0) + 1)
      return [...out].map(([value, n]) => ({ value, count: n })).toSorted((a, b) => b.count - a.count)
    }
    return {
      devices: count(select(body), (r) => [r.device]),
      locations: count(select({ ...body, locations: undefined }), (r) => [r.location]),
      lists: count(select({ ...body, lists: undefined }), (r) => r.lists),
      topics: count(select({ ...body, topics: undefined }), (r) => [r.topic]),
      statuses: count(select({ ...body, status: undefined }), (r) => [r.status]),
      measurements: count(select({ ...body, measurement: undefined }), (r) => [r.measurement]),
      flags: count(select({ ...body, flag: undefined }), (r) => r.flags),
    }
  }
  const views = (items: SavedViews['items']) =>
    SavedViews.parse({ workspaceId, area: 'rankings', items })
  const fixed = () => FixedCompetitors.parse({ workspaceId, items: fake.fixed, canManage: true })
  // Binding quotes of at most 100 keywords each, like the server split.
  function quotes(ids: string[]) {
    const parts: string[][] = []
    for (let i = 0; i < ids.length; i += 100) parts.push(ids.slice(i, i + 100))
    const list = parts.map(quote)
    return MeasureQuotes.parse({
      workspaceId,
      keywords: ids.length,
      maximumCents: list.reduce((n, q) => n + q.maximumCents, 0),
      operatorCost:
        list[0]?.externalUsd != null
          ? {
              usd: (ids.length * usdEach).toFixed(3),
              cents: list.reduce((n, q) => n + (q.availability?.budget?.maximumCents ?? 0), 0),
            }
          : null,
      quotes: list,
    })
  }
  const hostDays = (period: { from: string; to: string }, shift: number) =>
    days(period).map((d, k, all) => ({
      day: d,
      sample: 900,
      keywords: 400 - shift * 40,
      top10: 120 - shift * 20 + Math.round((k / all.length) * 20),
      averagePosition: 14 + shift * 3 - (k / all.length) * 2,
      visibility: Math.max(0, 22 - shift * 5 + (k / all.length) * 4),
    }))
  function sorted(list: RankingRow[], sort: string, desc: boolean) {
    const value = (r: RankingRow) =>
      sort === 'phrase'
        ? r.phrase
        : sort === 'volume'
          ? (r.volume ?? -1)
          : sort === 'change'
            ? (r.change ?? -100)
            : sort === 'url'
              ? (r.url ?? '')
              : sort === 'measured'
                ? (r.measuredAt ?? 0)
                : sort === 'traffic'
                  ? (r.traffic ?? -1)
                  : (r.position ?? 101)
    return list.toSorted((a, b) => {
      const x = value(a)
      const y = value(b)
      const order = x < y ? -1 : x > y ? 1 : 0
      return desc ? -order : order
    })
  }
  const lift = (period: { from: string }) => (Date.parse(period.from) % (7 * day)) / (7 * day) / 4
  async function handle(route: Route) {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^.*\/rankings\//, '')
    const body = (request.postDataJSON() ?? {}) as Body
    fake.requests.push({ path, body })
    const json = (data: unknown) =>
      route.fulfill({ headers: { 'X-Crawl-Release': release }, json: data })
    const period = body.period!
    const n = fake.total
    const method = request.method()
    if (path === 'views/rankings') return json(views(fake.views))
    if (path === 'views' && method === 'PUT') {
      const old = fake.views.find((v) => v.id === body.id)
      const view = {
        id: old?.id ?? randomUUID(),
        area: 'rankings' as const,
        name: body.name!,
        state: body.state ?? {},
        createdAt: old?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
        version: (old?.version ?? 0) + 1,
      }
      fake.views = [...fake.views.filter((v) => v.id !== view.id), view]
      return json(views(fake.views))
    }
    if (path === 'views' && method === 'DELETE') {
      fake.views = fake.views.filter((v) => v.id !== body.id)
      return json(views(fake.views))
    }
    if (path === 'competitors/fixed') {
      if (method === 'PUT')
        fake.fixed = [
          ...fake.fixed.filter((f) => f.host !== body.domain),
          { host: body.domain!, label: body.label ?? null, createdAt: Date.now() },
        ]
      if (method === 'DELETE') fake.fixed = fake.fixed.filter((f) => f.host !== body.domain)
      return json(fixed())
    }
    if (path === 'competitors/timeline')
      return json(
        CompetitorTimeline.parse({
          workspaceId,
          period,
          source: 'hostSums',
          weighted: true,
          own: { host: domain, points: n ? hostDays(period, 1) : [] },
          items: n
            ? rivals.slice(0, body.limit ?? 5).map((host, k) => ({
                host,
                label: k === 0 ? 'Rosenhof' : null,
                fixed: k === 0,
                points: hostDays(period, k === 0 ? 0 : k + 1),
              }))
            : [],
          pendingDays: 0,
        }),
      )
    // Data depth: the same selection as the table, computed from the fake rows.
    const paged = <T>(list: T[]) => {
      const page = Number(body.page ?? 1)
      const pageSize = Number(body.pageSize ?? 50)
      return {
        page,
        pageSize,
        total: list.length,
        slice: list.slice((page - 1) * pageSize, page * pageSize),
      }
    }
    // Every request of the data depth client must pass the real request schema.
    const queries: Record<string, z.ZodType> = {
      heatmap: HeatmapQuery,
      scatter: ScatterQuery,
      groups: GroupQuery,
      cannibalization: CannibalQuery,
      'competitors/overlap': OverlapQuery,
      'competitors/heatmap': CompetitorHeatmapQuery,
      serp: SerpQuery,
      'serp/keywords': SerpKeywordsQuery,
    }
    const schema = queries[path]
    if (schema) {
      const checked = schema.safeParse(request.postDataJSON())
      if (!checked.success) {
        fake.rejected.push(path + ': ' + checked.error.message)
        return route.fulfill({ status: 400, json: { error: { code: 'invalid_request' } } })
      }
    }
    const heat = (position: number | null, depth = 100) =>
      position === null
        ? { position: null, depth, class: 'notFound' as const }
        : {
            position,
            depth,
            class:
              position <= 3
                ? ('top3' as const)
                : position <= 10
                  ? ('top10' as const)
                  : position <= 20
                    ? ('top20' as const)
                    : position <= 50
                      ? ('top50' as const)
                      : ('top100' as const),
          }
    if (path === 'heatmap') {
      const all = days(period)
      const count = Math.min(body.columns ?? 30, all.length)
      const step = all.length / count
      const columns = Array.from({ length: count }, (_, k) => ({
        from: all[Math.floor(k * step)]!,
        to: all[Math.min(all.length - 1, Math.floor((k + 1) * step) - 1)]!,
      }))
      const list = paged(sorted(select(body), body.sort ?? 'position', body.desc === true))
      return json(
        RankingHeatmap.parse({
          workspaceId,
          period,
          columns,
          page: list.page,
          pageSize: list.pageSize,
          total: list.total,
          rows: list.slice.map((r) => ({
            id: r.id,
            phrase: r.phrase,
            device: r.device,
            location: r.location,
            cells: columns.map((_, k) =>
              r.measurement !== 'measured' || (r.status === 'new' && k < count / 2)
                ? null
                : heat(
                    r.position === null
                      ? null
                      : Math.max(1, Math.min(100, r.position + ((k * 3) % 5) - 2)),
                  ),
            ),
            // The page switches in the middle of the period for changed URLs.
            urls: columns.map((_, k) =>
              r.measurement !== 'measured' || r.url === null
                ? null
                : {
                    url: r.flags.includes('urlChanged') && k < count / 2 ? r.baseline!.url : r.url,
                    changed: r.flags.includes('urlChanged') && k === Math.floor(count / 2),
                  },
            ),
          })),
        }),
      )
    }
    if (path === 'scatter') {
      const list = select(body).filter((r) => r.measurement === 'measured')
      const plotted = list.filter((r) => r.volume !== null)
      return json(
        RankingScatter.parse({
          workspaceId,
          period,
          aggregated: false,
          plotted: plotted.length,
          withoutVolume: list.length - plotted.length,
          points: plotted.slice(0, 2000).map((r) => ({
            position: r.position,
            volume: r.volume,
            keywords: 1,
            keyword: { id: r.id, phrase: r.phrase },
            top: [{ id: r.id, phrase: r.phrase, position: r.position, volume: r.volume }],
          })),
        }),
      )
    }
    if (path === 'groups') {
      const rivalsOf = (list: RankingRow[]) => {
        const count = new Map<string, number>()
        for (const r of list)
          if (r.flags.includes('urlChanged') && r.baseline?.url && r.baseline.url !== r.url)
            count.set(r.baseline.url, (count.get(r.baseline.url) ?? 0) + 1)
        const items = [...count]
          .toSorted((a, b) => b[1] - a[1])
          .map(([url, keywords]) => ({ url, path: new URL(url).pathname, keywords }))
        return { total: items.length, items: items.slice(0, 5) }
      }
      const by = body.by ?? 'page'
      const groups = new Map<string | null, RankingRow[]>()
      for (const r of select(body)) {
        if (r.measurement !== 'measured') continue
        const name =
          by === 'topic'
            ? r.topic
            : r.url === null
              ? undefined
              : by === 'directory'
                ? new URL(r.url).pathname.split('/').slice(0, 2).join('/') + '/'
                : r.url
        if (name === undefined) continue
        groups.set(name, [...(groups.get(name) ?? []), r])
      }
      const items = [...groups].map(([name, list]) => {
        const ranked = list.filter((r) => r.position !== null)
        const traffic = list.reduce((s, r) => s + (r.traffic ?? 0), 0)
        return {
          name,
          keywords: list.length,
          pages: new Set(list.map((r) => r.url)).size,
          averagePosition: ranked.length
            ? Math.round((10 * ranked.reduce((s, r) => s + r.position!, 0)) / ranked.length) / 10
            : null,
          change: list.length % 3 === 0 ? -0.5 : 1.5,
          volume: list.reduce((s, r) => s + (r.volume ?? 0), 0),
          traffic,
          best: ranked.length
            ? (({ phrase, position }) => ({ phrase, position: position! }))(
                ranked.toSorted((a, b) => a.position! - b.position!)[0]!,
              )
            : null,
          conflicts: list.filter((r) => r.flags.includes('urlChanged')).length,
          // The previous page of a keyword that changed its page competes with it.
          rivals: by === 'page' ? rivalsOf(list) : null,
          distribution: {
            top3: ranked.filter((r) => r.position! <= 3).length,
            top10: ranked.filter((r) => r.position! > 3 && r.position! <= 10).length,
            top20: ranked.filter((r) => r.position! > 10 && r.position! <= 20).length,
            top100: ranked.filter((r) => r.position! > 20).length,
            notFound: list.length - ranked.length,
            beyond: 0,
          },
        }
      })
      items.sort((a, b) => (b.traffic ?? 0) - (a.traffic ?? 0))
      const list = paged(body.conflicted ? items.filter((g) => g.conflicts > 0) : items)
      return json(
        RankingGroups.parse({
          workspaceId,
          period,
          by,
          page: list.page,
          pageSize: list.pageSize,
          total: list.total,
          withConflict: items.filter((g) => g.conflicts > 0).length,
          items: list.slice,
        }),
      )
    }
    if (path === 'cannibalization') {
      const hits = select(body).filter((r) => r.flags.includes('urlChanged'))
      const list = paged(hits)
      return json(
        RankingCannibalization.parse({
          workspaceId,
          period,
          measured: select(body).length,
          keywords: hits.length,
          pages: new Set(hits.flatMap((r) => [r.url, r.baseline?.url])).size,
          share: Math.round((1000 * hits.length) / Math.max(1, select(body).length)) / 10,
          switches: hits.length,
          page: list.page,
          pageSize: list.pageSize,
          total: list.total,
          items: list.slice.map((r) => ({
            id: r.id,
            phrase: r.phrase,
            position: r.position,
            urls: [
              { url: r.url!, position: r.position! },
              { url: r.baseline!.url!, position: Math.min(100, r.position! + 12) },
            ],
            switches: [{ day: days(period).at(-3)!, from: r.baseline!.url, to: r.url! }],
            band: [
              { from: days(period)[0]!, to: days(period).at(-4)!, url: r.baseline!.url },
              { from: days(period).at(-3)!, to: days(period).at(-1)!, url: r.url! },
            ],
          })),
        }),
      )
    }
    if (path === 'competitors/overlap') {
      const fixedHosts = new Set(fake.fixed.map((f) => f.host))
      const hosts = [...rivals, 'youtube.example', 'pinterest.example', 'forum.example']
      return json(
        CompetitorOverlap.parse({
          workspaceId,
          period,
          sample: n,
          page: 1,
          pageSize: 100,
          total: n ? hosts.length : 0,
          items: n
            ? hosts.map((host, k) => ({
                host,
                fixed: fixedHosts.has(host),
                shared: 400 - k * 30,
                ahead: 120 - k * 10,
                behind: 200 - k * 12,
                only: 30 + k,
                top3: 40 - k,
                top10: 90 - k * 5,
                averagePosition: 12 + k,
                aiCitations: k === 0 ? 4 : null,
                snippets: null,
              }))
            : [],
        }),
      )
    }
    if (path === 'competitors/heatmap') {
      const hosts = fake.fixed.map((f) => f.host)
      const all = sorted(select(body), body.sort ?? 'position', body.desc === true).map((r, i) => {
        const cells = hosts.map((_, k) =>
          (i + k) % 7 === 0 ? null : heat((i + k) % 5 === 0 ? null : 1 + ((i * 3 + k * 11) % 40)),
        )
        const own = r.measurement === 'measured' ? heat(r.position) : null
        const theirs = cells.map((c) => c?.position ?? null).filter((p): p is number => p !== null)
        const best = theirs.length ? Math.min(...theirs) : null
        const mine = own?.position ?? null
        const relation = !hosts.length
          ? null
          : mine !== null && best !== null
            ? mine <= best
              ? ('ahead' as const)
              : ('behind' as const)
            : best !== null
              ? ('onlyThem' as const)
              : mine !== null
                ? ('onlyUs' as const)
                : null
        const gap = relation === null ? null : (mine ?? 101) - (best ?? 101)
        return { id: r.id, phrase: r.phrase, volume: r.volume, relation, gap, own, cells }
      })
      const counted = (k: string) => all.filter((x) => x.relation === k).length
      // The gap order replaces the sort: largest deficit or lead first, no gap last.
      if (body.gap) {
        const sign = body.gap === 'behind' ? 1 : -1
        all.sort(
          (a, b) => (b.gap === null ? -1e9 : sign * b.gap) - (a.gap === null ? -1e9 : sign * a.gap),
        )
      }
      const list = paged(all.filter((x) => !body.relation || x.relation === body.relation))
      return json(
        CompetitorHeatmap.parse({
          workspaceId,
          period,
          hosts,
          relations: {
            ahead: counted('ahead'),
            behind: counted('behind'),
            onlyThem: counted('onlyThem'),
            onlyUs: counted('onlyUs'),
          },
          page: list.page,
          pageSize: list.pageSize,
          total: list.total,
          rows: list.slice,
        }),
      )
    }
    if (path === 'serp') {
      const list = select(body).filter((r) => r.measurement === 'measured')
      const known = fake.bare ? [] : list.filter((r) => r.serp !== null)
      const share = (count: number) => Math.round((1000 * count) / Math.max(1, known.length)) / 10
      const count = (type: string) => known.filter((r) => serpOf(r).includes(type)).length
      const types = ['images', 'people_also_ask', 'ai_overview', 'featured_snippet', 'local_pack']
      return json(
        SerpOverview.parse({
          workspaceId,
          period,
          analyzed: known.length,
          unknown: list.length - known.length,
          ownAiCitations: 12,
          ownSnippets: 3,
          changes: known.filter((r) => serpChanges(r).length).length,
          features: (fake.bare ? [] : types).map((type) => ({
            type,
            keywords: count(type),
            share: share(count(type)),
            owners: ['ai_overview', 'featured_snippet', 'local_pack'].includes(type)
              ? {
                  own: Math.round(count(type) / 4),
                  competitor: Math.round(count(type) / 3),
                  other: 2,
                  unknown: 0,
                }
              : null,
            hosts:
              type === 'ai_overview'
                ? [
                    { host: domain, keywords: 40, owner: 'own' },
                    { host: rivals[1]!, keywords: 31, owner: 'competitor' },
                    { host: 'wiki.example', keywords: 12, owner: 'other' },
                  ]
                : type === 'featured_snippet' || type === 'local_pack'
                  ? []
                  : null,
          })),
        }),
      )
    }
    // A measurement without stored element types or feature sources.
    const bareRow = (r: RankingRow): RankingRow =>
      fake.bare
        ? { ...r, serp: null, features: { ai: 'unknown', snippet: 'unknown', local: 'unknown' } }
        : r
    if (path === 'serp/keywords') {
      const list = select(body).filter(
        (r) =>
          r.measurement === 'measured' &&
          (!body.type || serpOf(r).includes(body.type)) &&
          (!body.changed || serpChanges(r).length > 0),
      )
      const page = paged(sorted(list, body.sort ?? 'position', body.desc === true))
      return json(
        SerpKeywords.parse({
          workspaceId,
          period,
          page: page.page,
          pageSize: page.pageSize,
          total: page.total,
          items: page.slice.map(bareRow).map((r) => ({
            id: r.id,
            phrase: r.phrase,
            position: r.position,
            measuredAt: r.measuredAt,
            types: r.serp === null ? null : serpOf(r),
            volume: r.volume,
            added: serpChanges(r),
            removed: r.serp !== null && parseInt(r.id.slice(-4), 16) % 11 === 0 ? ['video'] : [],
            owners:
              r.features.ai === 'absent'
                ? []
                : [
                    {
                      feature: 'ai',
                      owner: r.features.ai === 'own' ? 'own' : 'competitor',
                      hosts: r.features.ai === 'own' ? [] : [rivals[1]!],
                    },
                  ],
            changes: serpChanges(r).map((type) => ({
              day: days(period).at(-2)!,
              type,
              change: 'added',
            })),
          })),
        }),
      )
    }
    const orderKeywords = /^orders\/([0-9a-f-]{36})\/keywords$/.exec(path)
    if (orderKeywords)
      return json(
        OrderKeywords.parse({
          workspaceId,
          orderId: orderKeywords[1],
          depth: 100,
          items: rows('desktop')
            .slice(0, 12)
            .map((r, i) => ({
              id: r.id,
              phrase: r.phrase,
              state: i % 6 === 5 ? 'missing' : 'delivered',
              position: i % 6 === 5 ? null : i % 4 === 3 ? null : r.position,
              depth: i % 6 === 5 ? null : 100,
              measuredAt: i % 6 === 5 ? null : now - day,
            })),
        }),
      )
    if (path === 'measure/price') {
      const selection = body.selection
      const keywords =
        body.count ??
        (selection?.ids ?? select({ ...selection?.query, period }).map((r) => r.id as string)).length
      const each = body.depth === 10 ? 1 : cents
      const own = operator()
      return json(
        MeasurePrice.parse({
          workspaceId,
          keywords,
          orders: Math.ceil(keywords / 100),
          depth: body.depth ?? 100,
          channel: own ? 'selfhost' : 'cloud',
          simulated: false,
          maximumCents: own ? 0 : keywords * each,
          operatorCost: own
            ? {
                usd: (keywords * usdEach * (body.depth === 10 ? 0.1 : 1)).toFixed(4),
                cents: Math.ceil(
                  keywords * usdEach * (body.depth === 10 ? 0.1 : 1) * eurPerUsd * 100 - 1e-6,
                ),
              }
            : null,
          validUntil: Date.now() + 600000,
        }),
      )
    }
    if (path === 'measure/quotes') {
      const selection = body.selection ?? {}
      const ids = selection.ids ?? select({ ...selection.query, period }).map((r) => r.id as string)
      return json(quotes(ids))
    }
    if (path === 'measure/retry')
      return json(
        quotes(
          rows('desktop')
            .slice(0, 10)
            .map((r) => r.id),
        ),
      )
    if (path === 'summary') {
      const length = days(period).length
      const previousPeriod = {
        from: iso(Date.parse(period.from) - length * day),
        to: iso(Date.parse(period.from) - day),
      }
      return json(
        RankingSummary.parse({
          workspaceId,
          period,
          previousPeriod,
          keywords: n,
          current: state(n, 0.2),
          previous: state(n, 0.05),
          comparable: n,
          sinceLast: {
            ...empty,
            up: Math.round(n * 0.2),
            down: Math.round(n * 0.2),
            new: 70,
            lost: 110,
          },
          basis: {
            visibility: 'ctr',
            clickRates: [0.3, 0.15, 0.1, 0.07, 0.05, 0.04, 0.03, 0.02, 0.02, 0.01],
            pageTwo: 0.01,
          },
          lastMeasuredAt: n ? now - day : null,
        }),
      )
    }
    if (path === 'timeline')
      return json(
        RankingTimeline.parse({
          workspaceId,
          period,
          source: 'daySums',
          points: n
            ? days(period)
                .slice(fake.points ? -fake.points : 0)
                .map((d, k, all) => {
                  const p = state(n, lift(period) + (k / all.length) * 0.2)
                  const { measured, ranked, notFound, beyond, visibility, averagePosition, groups } = p
                  return {
                    measured,
                    ranked,
                    notFound,
                    beyond,
                    visibility,
                    visibilityVolume: p.visibilityVolume,
                    volumeKnown: p.volumeKnown,
                    averagePosition,
                    groups,
                    nearTop10: p.nearTop10,
                    estimatedClicks: p.estimatedClicks,
                    never: Math.max(0, n - measured),
                    day: d,
                  }
                })
            : [],
        }),
      )
    if (path === 'movers') {
      const all = rows(body.filter?.device === 'mobile' ? 'mobile' : 'desktop')
      const pick = (status: string) => all.filter((r) => r.status === status).slice(0, 10)
      // Measured keywords that sit in an open order arrive as 'measuring' (live case).
      const fresh = pick('new').map((r) => ({ ...r, measurement: 'measuring' as const }))
      const lists = { up: pick('up'), down: pick('down'), new: fresh, lost: pick('lost') }
      const counts = (status: string) => all.filter((r) => r.status === status).length
      const since = {
        ...empty,
        up: counts('up'),
        down: counts('down'),
        new: counts('new'),
        lost: counts('lost'),
      }
      return json(
        RankingMovers.parse({
          workspaceId,
          period,
          sinceLast: since,
          sinceStart: since,
          lists: { previous: lists, start: lists },
        }),
      )
    }
    if (path === 'competitors') {
      const l = lift(period)
      return json(
        RankingCompetitors.parse({
          workspaceId,
          period,
          sample: n,
          weighted: true,
          own: {
            host: domain,
            keywords: n,
            top3: 90,
            top10: 270,
            averagePosition: 22 - l * 4,
            visibility: 21 + l * 8,
          },
          items: rivals.map((host, k) => ({
            host,
            label: null,
            fixed: k === 0,
            keywords: n - k * 100,
            shared: n - k * 120,
            top3: 120 - k * 25,
            top10: 330 - k * 60,
            averagePosition: 15 + k * 4 + l * 3,
            visibility: 28 - k * 6 + l * 5,
          })),
          canManage: true,
        }),
      )
    }
    if (path === 'keywords') {
      const list = sorted(select(body), body.sort ?? 'position', body.desc === true)
      const page = Number(body.page ?? 1)
      const pageSize = Number(body.pageSize ?? 50)
      return json(
        RankingTable.parse({
          workspaceId,
          period,
          baseline: body.baseline ?? 'previous',
          page,
          pageSize,
          total: list.length,
          flaggedCount: select({ ...body, flag: undefined }).filter((r) => r.flags.length).length,
          items: list.slice((page - 1) * pageSize, page * pageSize),
          facets: body.facets ? facets(body) : null,
        }),
      )
    }
    const history = /^keywords\/([0-9a-f-]{36})\/history$/.exec(path)
    if (history) {
      const id = history[1]!
      const i = parseInt(id.slice(-12), 16)
      const r = row(i, 'desktop')
      const all = days(period)
      return json(
        KeywordHistory.parse({
          workspaceId,
          keyword: {
            id: r.id,
            phrase: r.phrase,
            market: r.market,
            language: r.language,
            device: r.device,
            location: r.location,
            topic: r.topic,
            targetPage: null,
          },
          period,
          points: all.map((d, k) => ({
            day: d,
            measuredAt: Date.parse(d) + 6 * 3600000,
            position: 4 + (k % 7),
            depth: 100,
            url: `https://${domain}/rosen/${k < all.length / 2 ? 'alt' : i % 20}/`,
            features: r.features,
            results: 100,
            // The first ten organic results, the own page at 4 to 10 swapping in.
            top10: Array.from({ length: 10 }, (_, slot) => {
              const own = slot + 1 === 4 + (k % 7)
              const rival = rivals[(slot + k) % rivals.length]!
              return {
                position: slot + 1,
                host: own ? domain : slot < 4 ? rival : `shop${slot}.example`,
                url: own
                  ? `https://${domain}/rosen/${i % 20}/`
                  : slot < 4
                    ? `https://${rival}/rosen-${words[slot]}/`
                    : `https://shop${slot}.example/rosen/`,
                own,
              }
            }),
          })),
          competitors: rivals.slice(0, 3).map((host, c) => ({
            host,
            fixed: c === 0,
            points: all.map((d, k) => ({ day: d, position: 2 + c + ((k + c) % 4) })),
          })),
          urlChanges: [],
          urls: [
            { url: `https://${domain}/rosen/alt/`, days: 10, first: all[0], last: all[0], best: 4 },
            {
              url: `https://${domain}/rosen/${i % 20}/`,
              days: 10,
              first: all.at(-1),
              last: all.at(-1),
              best: 3,
            },
          ],
        }),
      )
    }
    if (path === 'export')
      return route.fulfill({
        headers: { 'X-Crawl-Release': release, 'content-type': 'text/csv' },
        body: 'keyword\n',
      })
    return route.fulfill({
      status: 404,
      json: { type: 'about:blank', title: 'not_found', status: 404, code: 'not_found' },
    })
  }
  return { fake, handle }
}

// Keyword orders, quotes, detail, lists, import and bulk changes for the same workspace.
function keywords(workspaceId: string, organizationId: string, release: string) {
  const fake = {
    enabled: true,
    // Own provider access: the balance pays nothing, the provider cost is in USD.
    operator: false,
    orders: [] as KeywordOrder[],
    quotes: [] as { targets: unknown[]; cents: number }[],
    confirmed: [] as { body: Record<string, unknown>; key: string | null }[],
    imported: [] as Record<string, unknown>[],
    bulk: [] as Record<string, unknown>[],
    searches: [] as Record<string, unknown>[],
  }
  const quotes = new Map<string, number>()
  function order(id: string, requested: number, state: KeywordOrder['state'], delivered = 0) {
    return KeywordOrder.parse({
      id,
      workspaceId,
      organizationId,
      kind: 'tracking',
      depth: 100,
      channel: 'cloud',
      simulated: false,
      priceVersion: 1,
      state,
      requested,
      cached: 0,
      delivered,
      maximumCents: fake.operator ? 0 : requested * cents,
      chargedCents: state === 'partial' ? (fake.operator ? 0 : delivered * cents) : null,
      ...(fake.operator
        ? {
            channel: 'selfhost',
            externalUsd: (requested * usdEach).toFixed(3),
            actualUsd: state === 'running' ? null : (delivered * usdEach).toFixed(3),
            budget: {
              maximumCents: Math.ceil(requested * usdEach * eurPerUsd * 100 - 1e-6),
              eurPerUsd: String(eurPerUsd),
              usedCents:
                state === 'running' ? null : Math.ceil(delivered * usdEach * eurPerUsd * 100 - 1e-6),
            },
          }
        : {}),
      createdAt: now,
      finishedAt: state === 'partial' ? now : null,
      nextCheckAt: null,
      reducedUrls: false,
    })
  }
  function detail(i: number) {
    const r = row(i, 'desktop')
    const observedAt = now - day
    const position = {
      organic: r.position,
      absolute: r.position,
      url: r.url,
      observedAt,
      depth: 100,
      source: 'manual' as const,
    }
    const results = [
      ...rivals.map((host, k) => ({
        absolute: k + 1,
        organic: k + 1,
        url: `https://${host}/rosen-${words[k]}/`,
        title: host,
      })),
      ...Array.from({ length: 6 }, (_, k) => ({
        absolute: k + 5,
        organic: k + 5,
        url: k === 0 && r.url ? r.url : `https://shop${k}.example/rosen/`,
        title: null,
      })),
    ]
    return Detail.parse({
      workspaceId,
      revision: 1,
      entry: KeywordRow.parse({
        id: r.id,
        phrase: r.phrase,
        market: 'DE',
        language: 'de',
        device: 'desktop',
        location: r.location,
        engine: 'google',
        lists: r.lists,
        topic: null,
        version: 3,
        source: 'manual',
        tracked: true,
        createdAt: now - 60 * day,
        updatedAt: now - day,
        metrics: {
          kind: 'metrics',
          source: 'manual',
          observedAt,
          costCents: 0,
          value: {
            volume: r.volume,
            trend: [],
            difficulty: null,
            cpc: { currency: 'EUR', minor: 85 },
            intent: null,
            competition: null,
          },
        },
        position: r.position ? position : null,
        previous: null,
      }),
      results: {
        kind: 'serp',
        source: 'manual',
        observedAt,
        costCents: 0,
        value: { depth: 10, results },
      },
      history: [],
      metricsHistory: [],
      costCents: 0,
    })
  }
  // A binding tracking quote for these keywords, confirmable like any other.
  function quote(ids: string[]) {
    const id = randomUUID()
    quotes.set(id, ids.length)
    fake.quotes.push({ targets: ids.map((k) => ({ id: k, version: 1 })), cents: ids.length * cents })
    return KeywordQuote.parse({
      id,
      workspaceId,
      organizationId,
      kind: 'tracking',
      depth: 100,
      channel: 'cloud',
      simulated: false,
      priceVersion: 1,
      maximumCents: fake.operator ? 0 : ids.length * cents,
      externalUsd: fake.operator ? (ids.length * usdEach).toFixed(3) : null,
      ...(fake.operator
        ? {
            channel: 'selfhost',
            availability: {
              checkedAt: now,
              budget: {
                maximumCents: Math.ceil(ids.length * usdEach * eurPerUsd * 100 - 1e-6),
                eurPerUsd: String(eurPerUsd),
              },
              availableCents: null,
              giftCents: null,
              reason: null,
            },
          }
        : {}),
      createdAt: now,
      expiresAt: Date.now() + 600000,
      fresh: true,
      items: ids.map((k) => ({ id: k, version: 1, measuredAt: null, unit: k })),
    })
  }
  async function handle(route: Route) {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^.*\/keywords\//, '')
    const method = request.method()
    const json = (data: unknown) =>
      route.fulfill({ headers: { 'X-Crawl-Release': release }, json: data })
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>
    if (path === 'orders' && method === 'GET')
      return json(
        KeywordOrders.parse({
          workspaceId,
          canOrder: fake.enabled,
          enabled: fake.enabled,
          simulated: false,
          orders: fake.orders,
        }),
      )
    if (path === 'quotes') {
      const targets = body.targets as { id: string; version: number }[]
      return json(quote(targets.map((t) => t.id)))
    }
    if (path === 'orders' && method === 'POST') {
      fake.confirmed.push({ body, key: request.headers()['idempotency-key'] ?? null })
      const created = order(String(body.id), quotes.get(String(body.id)) ?? 1, 'queued')
      return json(created)
    }
    if (path === 'lists' && method === 'GET')
      return json({
        workspaceId,
        lists: [
          {
            id: '00000000-0000-4000-8000-00000000aaaa',
            name: 'Kern',
            mode: 'manual',
            rules: null,
            color: 'teal',
            icon: 'list',
            count: 7,
            figures: { withVolume: 6, volume: 41000, difficulty: null, topTen: 2 },
            createdAt: now - 9 * day,
            updatedAt: now - day,
          },
          {
            id: '00000000-0000-4000-8000-00000000bbbb',
            name: 'Chancen',
            mode: 'smart',
            rules: { match: 'all', conditions: [{ field: 'data', operator: 'missing' }] },
            color: 'amber',
            icon: 'list',
            count: 12,
            figures: { withVolume: 0, volume: 0, difficulty: null, topTen: 0 },
            createdAt: now - 9 * day,
            updatedAt: now - day,
          },
        ],
      })
    // The keywords of a saved list: seven, two of them tracked, one without volume.
    if (path === 'search') {
      fake.searches.push(body)
      const members = Array.from({ length: 7 }, (_, k) => {
        const entry = detail(20 + k).entry
        return { ...entry, tracked: k < 2, metrics: k === 6 ? null : entry.metrics }
      })
      const items = body.tracked === false ? members.filter((m) => !m.tracked) : members
      return json(
        Library.parse({
          workspaceId,
          revision: 1,
          total: items.length,
          tracked: items.filter((m) => m.tracked).length,
          withMetrics: 6,
          withSerp: 0,
          topTen: 0,
          lists: ['Kern'],
          items,
          page: 1,
          costCents: 0,
        }),
      )
    }
    if (path === 'import') {
      fake.imported.push(body)
      const entries = body.entries as unknown[]
      return json({
        workspaceId,
        ids: entries.map(() => randomUUID()),
        changed: entries.length,
        costCents: 0,
      })
    }
    if (path === 'bulk') {
      fake.bulk.push(body)
      const selection = body.selection as { ids?: string[] }
      return json({
        workspaceId,
        ids: selection.ids ?? [],
        changed: selection.ids?.length ?? 0,
        costCents: 0,
      })
    }
    if (/^[0-9a-f-]{36}$/.test(path)) return json(detail(parseInt(path.slice(-12), 16)))
    return route.fallback()
  }
  return { fake, order, quote, handle }
}

async function preview(context: BrowserContext, total: () => number, release: string) {
  await context.route('**/api/v1/workspaces/*/automation/preview', (route) =>
    route.fulfill({
      headers: { 'X-Crawl-Release': release },
      json: {
        mode: 'cents',
        pricePerRunCents: total() * cents,
        itemCount: total(),
        cachedCount: 0,
        capPerRunCents: null,
        capPerMonthCents: null,
        payerName: 'Demo',
        availableCents: 100000,
        monthSpentCents: 0,
        monthPlannedCents: 0,
        thisScheduleMonthCents: 0,
        runsInMonth: 1,
        priceValidUntil: null,
        rateVersion: 1,
        nextDates: [],
        exceedsRunCap: false,
        exceedsMonthCap: false,
        exceedsBalance: false,
      },
    }),
  )
}

const shot = (page: Page, name: string, full = true) =>
  page.screenshot({ path: shots + name + '.png', fullPage: full })
async function theme(page: Page, dark: boolean) {
  await page.evaluate((d) => {
    document.documentElement.dataset.theme = d ? 'dark' : 'light'
  }, dark)
}
async function noOverflow(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  assert.ok(overflow <= 1, name + ' overflows by ' + overflow)
}
// Waits until the last request of a path matches, the page sends them asynchronously.
async function sent(
  requests: { path: string; body: Body }[],
  path: string,
  match: (body: Body) => boolean,
) {
  for (let i = 0; i < 100; i++) {
    const last = requests.findLast((r) => r.path === path)
    if (last && match(last.body)) return last.body
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.fail(
    'no matching request ' +
      path +
      ': ' +
      JSON.stringify(requests.findLast((r) => r.path === path)?.body),
  )
}
const periodOf = (requests: { path: string; body: Body }[], path: string) => {
  const last = requests.findLast((r) => r.path === path)
  assert.ok(last, 'no request ' + path)
  return days(last.body.period!).length
}

async function open() {
  const p = await product()
  const { page, context, site } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const terms = keywords(site.fixture.a, site.fixture.org, release)
  const ranks = rankings(site.fixture.a, release, terms.quote, () => terms.fake.operator)
  await context.route('**/api/v1/workspaces/*/rankings/**', ranks.handle)
  await context.route('**/api/v1/workspaces/*/keywords/**', terms.handle)
  // The competitor pool shared with the competitor analysis: its confirmed
  // hosts are the fixed competitors of this fake.
  await context.route('**/api/v1/workspaces/*/competitors/pool**', (route) => {
    const request = route.request()
    const body = (request.postDataJSON() ?? {}) as { state?: string; domain?: string; label?: string }
    if (request.method() !== 'POST') {
      const host = body.domain!
      ranks.fake.fixed = ranks.fake.fixed.filter((f) => f.host !== host)
      if (request.method() === 'PUT' && body.state === 'confirmed')
        ranks.fake.fixed.push({ host, label: body.label ?? null, createdAt: Date.now() })
      return route.fulfill({
        headers: { 'X-Crawl-Release': release },
        json: PoolResult.parse({ workspaceId: site.fixture.a, entry: null }),
      })
    }
    const state = body.state ?? 'confirmed'
    const entry = (host: string, label: string | null, at: number, confirmed: boolean) => ({
      host,
      label,
      state: confirmed ? 'confirmed' : 'suggested',
      sources: ['tracking'],
      evidence: null,
      createdAt: at,
      updatedAt: at,
      confirmedAt: confirmed ? at : null,
    })
    const confirmed = ranks.fake.fixed.map((f) => entry(f.host, f.label, f.createdAt, true))
    // Every host of the overlap fake that is not fixed waits as a suggestion.
    const open = [...rivals, 'youtube.example', 'pinterest.example', 'forum.example']
      .filter((host) => !ranks.fake.fixed.some((f) => f.host === host))
      .map((host) => entry(host, null, Date.now(), false))
    const items = state === 'confirmed' ? confirmed : state === 'suggested' ? open : []
    const counts = { confirmed: confirmed.length, suggested: open.length, hidden: 0 }
    return route.fulfill({
      headers: { 'X-Crawl-Release': release },
      json: CompetitorPool.parse({
        workspaceId: site.fixture.a,
        state,
        page: 1,
        pageSize: 10,
        total: items.length,
        items,
        counts,
        limit: 10,
        canManage: true,
      }),
    })
  })
  await preview(context, () => ranks.fake.total, release)
  await page.goto(site.origin + '/')
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(overview)
  return { p, ranks, terms, base: site.origin + overview + '/rankings' }
}

await test('rankings: tiles, one period, filters, pages, selection, detail and adding', async () => {
  const { p: opened, ranks, terms, base } = await open()
  await using p = opened
  const { page, dialog } = p
  const main = page.getByRole('main')
  const url = () => new URL(page.url())

  // Head: one row with areas, device, period, schedule, measuring and adding.
  await page.setViewportSize({ width: 1480, height: 960 })
  await page.goto(base)
  await main.getByRole('heading', { name: 'Rankings', exact: true }).waitFor()
  const table = main.locator('.rk-table table')
  const areas = main.getByRole('navigation', { name: 'Bereiche der Rankings' })
  const oneRow = async (selector: string) =>
    page.evaluate((s) => {
      const row = document.querySelector(s)!
      const kids = [...row.querySelectorAll(':scope > *, :scope > * > *')].filter(
        (e) => e.getBoundingClientRect().height > 0,
      )
      const tops = kids.map((e) => {
        const box = e.getBoundingClientRect()
        return Math.round(box.top + box.height / 2)
      })
      return Math.max(...tops) - Math.min(...tops)
    }, selector)
  assert.notEqual(await page.locator('.page-bar').getAttribute('data-fit'), 'wrap')
  // With six areas the period folds into a compact choice when its buttons do not fit.
  const picker = main.getByRole('group', { name: 'Zeitraum' })
  const periodSelect = picker.getByRole('combobox')
  const choose = async (name: string) => {
    const values: Record<string, string> = {
      '7 Tage': '7d',
      '1 Monat': '1m',
      '3 Monate': '3m',
      '6 Monate': '6m',
    }
    if (await periodSelect.count()) await periodSelect.selectOption(values[name]!)
    else await picker.getByRole('button', { name, exact: true }).click()
  }
  assert.equal(await periodSelect.inputValue(), '3m')
  const space = await page.evaluate(() => {
    const head = document.querySelector('.page-head')!.getBoundingClientRect()
    const next = document.querySelector('.page-head + *')!.getBoundingClientRect()
    return Math.round(next.top - head.bottom)
  })
  assert.equal(space, 12, 'head to content')
  assert.equal(await page.locator('.rk [class*=handeln]').count(), 0)

  // Overview (round 5): six histories with one hover, distribution over every
  // measurement, demand, scatter, competitors, movers, top keywords and pages.
  const histories = main.locator('.rk-history')
  await histories.nth(5).locator('svg').waitFor()
  assert.deepEqual(await histories.locator('.rk-history-name > span:first-child').allInnerTexts(), [
    'Klicks/Monat',
    'Ø Position',
    'Sichtbarkeit',
    'Top 10',
    'Kurz vor Top 10',
    'Nicht in der Messtiefe',
  ])
  // The name says what the figure counts: tracked keywords outside the measured depth.
  assert.match(
    (await histories.nth(5).locator('.rk-history-name').getAttribute('title')) ?? '',
    /nicht in den gemessenen Top 100/,
  )
  const firstPlot = histories.first().locator('input[type=range]')
  const plotBox = (await firstPlot.boundingBox())!
  await page.mouse.move(plotBox.x + plotBox.width * 0.3, plotBox.y + plotBox.height / 2)
  const hovered = await histories.locator('.rk-history-name .sub').allInnerTexts()
  assert.ok(
    hovered.every((text) => /^\d\d\.\d\d\.$/.test(text) && text === hovered[0]),
    'one hovered day in every history: ' + hovered.join(', '),
  )
  await page.mouse.move(0, 0)
  // Twelve weeks of daily sums condense to one column per week, joined by flows.
  const dist = main.locator('.rk-dist')
  await dist.locator('rect.rk-dist-bar').first().waitFor()
  assert.ok((await dist.locator('path.rk-flow').count()) > 20, 'flows between the columns')
  await dist.getByText(/· 1[234] Säulen verdichtet/).waitFor()
  await dist.locator('rect.rk-dist-bar.heat-top3').last().hover()
  await dist
    .getByRole('tooltip')
    .getByText(/^Messung vom /)
    .waitFor()
  await main.locator('.rk-demand svg[aria-label^="Suchnachfrage gesamt"]').waitFor()
  await main.locator('.rk-ov-scatter svg circle').nth(5).waitFor()
  // Competitors as lines over the period, one per host.
  const rivalCard = main.locator('.rk-rivals')
  await rivalCard.locator('svg[aria-label="Sichtbarkeit im Vergleich mit Wettbewerbern"]').waitFor()
  assert.equal(await rivalCard.locator('path.other').count(), 4)
  assert.equal(await rivalCard.locator('.rk-rival-list li').count(), 5)
  const topKeywords = main.locator('.rk-top-keywords')
  await topKeywords.locator('tbody tr').nth(7).waitFor()
  assert.equal(await topKeywords.locator('tbody tr').count(), 8)
  await sent(ranks.fake.requests, 'keywords', (b) => b.sort === 'traffic' && b.pageSize === 8)
  await topKeywords.getByRole('button', { name: 'Kurz vor Top 10' }).click()
  await sent(ranks.fake.requests, 'keywords', (b) => b.position?.min === 11 && b.position.max === 20)
  await main.locator('.rk-top-pages tbody tr').nth(2).waitFor()
  assert.equal(await main.locator('.rk-overview-table, .rk-table-panel').count(), 0)
  await verifyLayout(page, 'overview')
  await shot(page, 'main-light')
  await theme(page, true)
  await shot(page, 'main-dark')
  await theme(page, false)
  // A class of the distribution opens the Keywords tab with that filter.
  await dist.getByRole('button', { name: /^4–10/ }).click()
  await page.waitForURL(
    () => url().searchParams.get('view') === 'keywords' && url().searchParams.get('pos') === '4-10',
  )
  await page.goto(base)
  await periodSelect.waitFor()

  // The period controls every card, the table and the detail, and lives in the address.
  await choose('1 Monat')
  await page.waitForURL(() => url().searchParams.get('range') === '1m')
  const periodPaths = ['summary', 'timeline', 'movers', 'competitors/timeline', 'keywords']
  for (const path of periodPaths)
    // 30 complete days up to yesterday and the running day with its fresh measurements.
    await sent(ranks.fake.requests, path, (b) => days(b.period!).length === 31)
  for (const path of periodPaths) assert.equal(periodOf(ranks.fake.requests, path), 31, path)
  assert.equal(await main.getByRole('heading', { name: 'Gewinner und Verlierer' }).count(), 1)
  // Regression: measured new keywords in an open order show "neu", on one line.
  const movers = main.locator('.rk-movers')
  await movers.locator('.rk-list').getByText('neu', { exact: true }).first().waitFor()
  assert.equal(await movers.getByText('wird gemessen').count(), 0)
  for (const box of await movers
    .locator('.rk-list .btn')
    .evaluateAll((list) => list.map((e) => e.getBoundingClientRect().height)))
    assert.ok(box <= 40, 'mover row wraps: ' + box)
  await choose('7 Tage')
  await page.waitForURL(() => url().searchParams.get('range') === '7d')
  await main.getByRole('heading', { name: 'Seit der letzten Messung' }).waitFor()
  await sent(ranks.fake.requests, 'keywords', (b) => b.baseline === 'previous')
  await picker.getByRole('button', { name: 'Mit Vorperiode vergleichen' }).click()
  await page.waitForURL(() => url().searchParams.get('compare') === '1')
  await main.locator('.rk-history .compare path').first().waitFor()
  await choose('3 Monate')
  await page.waitForURL(() => url().searchParams.get('range') === null)
  assert.equal(url().searchParams.get('compare'), '1')
  await picker.getByRole('button', { name: 'Mit Vorperiode vergleichen' }).click()
  await page.waitForURL(() => !url().searchParams.has('compare'))

  // Device switch right of the period, also in the address.
  await main.getByRole('button', { name: 'Mobil', exact: true }).click()
  await page.waitForURL(() => url().searchParams.get('device') === 'mobile')
  await sent(ranks.fake.requests, 'keywords', (b) => b.filter?.device === 'mobile')
  await main.getByRole('button', { name: 'Desktop', exact: true }).click()
  await page.waitForURL(() => !url().searchParams.has('device'))

  // A table card that fills the window: no scrollbar inside, no fat band
  // below. Alone on the page it ends at the window edge, so the page does
  // not scroll, below other cards it fills one screen under the top bar.
  const fitted = async (selector: string, label: string, alone: boolean) => {
    await page.waitForTimeout(400)
    const m = await main
      .locator(selector)
      .first()
      .evaluate((node) => {
        const card = node.closest('.panel') ?? node
        const box = card.getBoundingClientRect()
        const body = card.querySelector('tbody')
        const rows = body ? body.rows.length : 0
        return {
          top: box.top + scrollY,
          bottom: box.bottom + scrollY,
          height: box.height,
          inner: card.scrollHeight - card.clientHeight,
          row: body && rows ? body.getBoundingClientRect().height / rows : 0,
          view: innerHeight,
          page: document.documentElement.scrollHeight,
          bar: document.querySelector<HTMLElement>('.top')?.offsetHeight ?? 0,
        }
      })
    assert.ok(m.inner <= 1, label + ': no scrollbar inside the card')
    assert.ok(m.row > 0, label + ': rows')
    if (alone) {
      assert.ok(m.page <= m.view + 1, label + ': the page does not scroll ' + JSON.stringify(m))
      assert.ok(m.view - m.bottom < 49, label + ': no empty band below ' + JSON.stringify(m))
    } else {
      const room = m.view - m.bar
      assert.ok(m.height <= room + 1, label + ': the card fits one screen ' + JSON.stringify(m))
      assert.ok(room - m.height < m.row + 64, label + ': and fills it ' + JSON.stringify(m))
    }
  }

  // Keywords tab: without a chosen size the rows fill the window at any
  // height. One tool row with search, four quick filters, filter, views,
  // layout and export.
  await areas.getByRole('button', { name: 'Keywords' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'keywords')
  await table.locator('tbody tr').nth(4).waitFor()
  for (const height of [900, 1300]) {
    await page.setViewportSize({ width: 1480, height })
    await fitted('.rk-table-panel', 'keywords ' + height, true)
  }
  const sizes = main.getByRole('navigation', { name: 'Seiten der Tabelle' }).getByRole('combobox')
  assert.equal(await sizes.inputValue(), 'auto')
  await sizes.selectOption('25')
  await page.waitForURL(() => url().searchParams.get('size') === '25')
  await table.locator('tbody tr').nth(24).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 25)
  await main.getByText('1 bis 25 von 1.240').waitFor()
  for (const width of [1480, 1100]) {
    await page.setViewportSize({ width, height: 960 })
    await page.waitForTimeout(150)
    assert.ok((await oneRow('.page-bar')) <= 4, 'head in one row at ' + width)
    assert.ok((await oneRow('.rk .table-filter-row')) <= 4, 'tools in one row at ' + width)
    const clipped = await page.evaluate(() => {
      const row = document.querySelector('.rk .table-filter-row')!
      const end = row.getBoundingClientRect().right
      return (
        Math.max(...[...row.querySelectorAll('.btn')].map((e) => e.getBoundingClientRect().right)) - end
      )
    })
    assert.ok(clipped <= 0, 'tools inside the row at ' + width + ': ' + clipped)
  }
  await page.setViewportSize({ width: 1480, height: 960 })
  // Quick filters: one click, server side, in the address.
  const quick = main.getByRole('group', { name: 'Schnellfilter' })
  assert.deepEqual(
    (await quick.getByRole('button').allInnerTexts()).map((s) => s.replace(/\s+[\d.]+$/, '')),
    ['Alle', 'Top 10', 'Gewinner', 'Verlierer'],
  )
  await quick.getByRole('button', { name: /Gewinner/ }).click()
  await page.waitForURL(() => url().searchParams.get('show') === 'up')
  await sent(ranks.fake.requests, 'keywords', (b) => b.status === 'up')
  await quick.getByRole('button', { name: /Top 10/ }).click()
  await page.waitForURL(() => url().searchParams.get('show') === 'top10')
  // Needs a look: in the filter dialog, filtered on the server, the reason in the title of the dot.
  await main.getByRole('button', { name: 'Filter', exact: true }).click()
  await dialog.getByRole('group', { name: 'Zustand' }).getByText('Auffällig').click()
  await dialog.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL(() => url().searchParams.get('show') === 'flagged')
  await sent(ranks.fake.requests, 'keywords', (b) => b.flag === 'any')
  await main.getByText(/^1 bis 50 von 1\.240$/).waitFor({ state: 'detached' })
  const dot = table.locator('.rk-flag').first()
  assert.match((await dot.getAttribute('title')) ?? '', /Aus den Top 100 gefallen|Andere Seite rankt/)
  await quick.getByRole('button', { name: 'Alle' }).click()
  await page.waitForURL(() => !url().searchParams.has('show'))

  // Column filters in a dialog: ranges, does not contain, several values per
  // column with their counts, active ones as removable tags with the match count.
  await main.getByRole('button', { name: 'Filter', exact: true }).click()
  await dialog.getByRole('heading', { name: 'Filter' }).waitFor()
  const urlField = dialog.getByRole('group', { name: 'Rankende URL' })
  await urlField.getByRole('textbox').fill('/rosen/3/')
  const positions = dialog.getByRole('group', { name: 'Position' }).getByRole('spinbutton')
  await positions.nth(0).fill('1')
  await positions.nth(1).fill('20')
  await dialog.getByRole('group', { name: 'Listen' }).getByText('Kern').click()
  const places = dialog.getByRole('group', { name: 'Ort' })
  assert.match(await places.innerText(), /Berlin\s*\d+/)
  assert.match(await places.innerText(), /Landesweit\s*[\d.]+/)
  await places.getByText('Berlin').click()
  await places.getByText('Landesweit').click()
  await shot(page, 'filter-light', false)
  await dialog.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL(
    () =>
      url().searchParams.get('path') === '/rosen/3/' &&
      url().searchParams.get('pos') === '1-20' &&
      url().searchParams.get('tag') === 'Kern' &&
      url().searchParams.get('place') === 'Berlin|~',
  )
  const tags = main.locator('.table-tags')
  await tags.getByText(/Treffer/).waitFor()
  assert.equal(await tags.locator('.table-tag').count(), 4)
  await sent(
    ranks.fake.requests,
    'keywords',
    (b) =>
      b.url === '/rosen/3/' &&
      b.position?.min === 1 &&
      b.position.max === 20 &&
      b.lists?.join() === 'Kern' &&
      JSON.stringify(b.locations) === '["Berlin",null]' &&
      b.facets === true,
  )
  await shot(page, 'filtered-light')
  await tags.getByRole('button', { name: /Rankende URL enthält/ }).click()
  await page.waitForURL(() => !url().searchParams.has('path'))
  await main.getByRole('button', { name: /^Filter \d+$/ }).click()
  await urlField.getByRole('combobox').selectOption('excludes')
  await urlField.getByRole('textbox').fill('/blog/')
  await dialog.getByRole('group', { name: 'Änderung' }).getByRole('spinbutton').nth(1).fill('-5')
  await dialog.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL(
    () => url().searchParams.get('nopath') === '/blog/' && url().searchParams.get('delta') === '_-5',
  )
  await sent(
    ranks.fake.requests,
    'keywords',
    (b) => b.excludeUrl === '/blog/' && b.change?.max === -5 && b.change.min === undefined,
  )
  await tags.getByRole('button', { name: /Rankende URL enthält nicht/ }).click()
  await tags.getByRole('button', { name: /Änderung/ }).click()
  await page.waitForURL(() => !url().searchParams.has('nopath') && !url().searchParams.has('delta'))

  // Saved views: per person and website on the server, a taken name updates.
  await main.getByRole('button', { name: 'Ansichten' }).click()
  await dialog.getByPlaceholder('Name der Ansicht').fill('Kern Top 20')
  await dialog.getByRole('button', { name: 'Aktuelle Ansicht speichern' }).click()
  await dialog.getByRole('button', { name: 'Kern Top 20', exact: true }).waitFor()
  assert.equal(ranks.fake.views.length, 1)
  assert.equal(ranks.fake.views[0]!.state.rkPos, '1-20')
  await page.keyboard.press('Escape')
  await tags.getByRole('button', { name: 'Alle entfernen' }).click()
  await page.waitForURL(() => !url().searchParams.has('pos') && !url().searchParams.has('tag'))
  await main.getByRole('button', { name: 'Ansichten' }).click()
  await dialog.getByRole('button', { name: 'Kern Top 20', exact: true }).click()
  await page.waitForURL(
    () => url().searchParams.get('pos') === '1-20' && url().searchParams.get('place') === 'Berlin|~',
  )
  await main.getByRole('button', { name: 'Ansichten' }).click()
  await dialog.getByRole('button', { name: 'Ansicht Kern Top 20 löschen' }).click()
  await dialog.getByText(/Noch keine gespeicherte Ansicht/).waitFor()
  assert.equal(ranks.fake.views.length, 0)
  await page.keyboard.press('Escape')
  await tags.getByRole('button', { name: 'Alle entfernen' }).click()
  await page.waitForURL(() => !url().searchParams.has('pos'))
  assert.equal(
    await page.evaluate(
      () => Object.keys(localStorage).filter((k) => k.startsWith('cf.rankViews')).length,
    ),
    0,
  )

  // Sort in the column head, pages and rows per page.
  await table
    .locator('thead')
    .getByRole('button', { name: /Suchvolumen/ })
    .click()
  await page.waitForURL(() => url().searchParams.get('by') === 'volume')
  assert.equal(url().searchParams.get('dir'), 'desc')
  await sent(ranks.fake.requests, 'keywords', (b) => b.sort === 'volume' && b.desc === true)
  const pages = main.getByRole('navigation', { name: 'Seiten der Tabelle' })
  await pages.getByRole('button', { name: 'Seite 2', exact: true }).click()
  await page.waitForURL(() => url().searchParams.get('page') === '2')
  await main.getByText('26 bis 50 von 1.240').waitFor()
  await pages.getByRole('combobox').selectOption('100')
  await page.waitForURL(() => url().searchParams.get('size') === '100')
  await main.getByText('1 bis 100 von 1.240').waitFor()
  assert.equal(await table.locator('tbody tr').count(), 100)
  await pages.getByRole('button', { name: 'Seite 13', exact: true }).click()
  await main.getByText('1.201 bis 1.240 von 1.240').waitFor()
  await page.goBack()
  await main.getByText('1 bis 100 von 1.240').waitFor()

  // Every ranking URL is a link: icon, path only, new tab, full value in the title.
  const link = table.locator('a.url-link').first()
  assert.equal(await link.getAttribute('target'), '_blank')
  assert.match((await link.getAttribute('rel')) ?? '', /noopener/)
  assert.match((await link.getAttribute('title')) ?? '', /^https:\/\/garten\.example\/rosen\//)
  assert.match((await link.innerText()).trim(), /^\/rosen\//)
  assert.ok((await table.locator('.rk-flag').count()) > 0, 'rows that need a look carry a dot')
  // The head measures what the filters select, also beyond 100 keywords.
  await page.goto(base + '?view=keywords&show=flagged&size=100')
  await table.locator('tbody tr').first().waitFor()
  await sent(ranks.fake.requests, 'keywords', (b) => b.flag === 'any')
  await main.getByRole('button', { name: /Treffer messen/ }).click()
  const measured = await sent(ranks.fake.requests, 'measure/quotes', (b) => !!b.selection?.query)
  assert.equal(measured.selection?.query?.flag, 'any')
  assert.equal(measured.selection?.query?.page, undefined)
  await dialog.getByRole('heading', { name: 'Rankings messen' }).waitFor()
  await dialog.getByText(/Aufträge zu höchstens 100 Keywords/).waitFor()
  await shot(page, 'measure-filter-light', false)
  await page.keyboard.press('Escape')
  await quick.getByRole('button', { name: 'Alle' }).click()
  await page.waitForURL(() => !url().searchParams.has('show'))

  // Selection: the shared one-row bar, saving as a list, measure with the price.
  const checks = table.locator('tbody input[type=checkbox]')
  await checks.nth(0).check()
  await checks.nth(1).check()
  const actions = main.getByRole('region', { name: 'Auswahl' })
  await actions.getByText('2 ausgewählt').first().waitFor()
  await actions.getByRole('button', { name: /^Messen\s*0,06 €$/ }).waitFor()
  await shot(page, 'selection-light', false)
  assert.equal(await actions.evaluate((bar) => bar.getBoundingClientRect().height < 60), true)
  await actions.getByRole('button', { name: 'Liste', exact: true }).click()
  await dialog.getByRole('heading', { name: 'Als Liste speichern' }).waitFor()
  // An existing manual list or a new name. Rule lists fill themselves and are not offered.
  await dialog.getByRole('button', { name: 'Vorhandene Liste' }).click()
  assert.deepEqual(
    await dialog.getByRole('combobox', { name: 'Vorhandene Liste' }).locator('option').allInnerTexts(),
    ['Kern'],
  )
  await dialog.getByRole('button', { name: 'Neue Liste' }).click()
  await dialog.getByRole('textbox', { name: 'Name der Liste' }).fill('Saison')
  await shot(page, 'selection-list-light', false)
  await dialog.getByRole('button', { name: '2 Keywords speichern' }).click()
  await main.getByText('2 Keywords stehen in der Liste Saison').waitFor()
  assert.deepEqual(terms.fake.bulk.at(-1)?.change, { type: 'add', list: 'Saison' })
  await page.goto(base + '?view=keywords&size=100')
  await table.locator('tbody tr').nth(99).waitFor()
  await table.locator('thead input[type=checkbox]').check()
  await actions.getByText('100 ausgewählt').first().waitFor()
  await actions.getByRole('button', { name: /^Messen\s*3,00 €$/ }).click()
  await dialog.getByRole('heading', { name: 'Rankings messen' }).waitFor()
  await dialog.getByText('100 Keywords jetzt messen').waitFor()
  await shot(page, 'measure-light', false)
  await theme(page, true)
  await shot(page, 'measure-dark', false)
  await theme(page, false)
  await noOverflow(page, 'measure dialog')
  await dialog.getByRole('button', { name: 'Für 3,00 € messen' }).click()
  await main.getByText(/Messung gestartet · 100 Keywords · höchstens 3,00\s€/).waitFor()
  assert.equal(terms.fake.confirmed.length, 1)
  assert.ok(terms.fake.confirmed[0]!.key)
  assert.equal(terms.fake.confirmed[0]!.body.maximumCents, 300)
  assert.equal(terms.fake.quotes.at(-1)?.targets.length, 100)

  // Detail E2: position, link, one history with competitor lines, page band, top ten, facts.
  await page.goto(base + '?view=keywords')
  await table.locator('tbody tr').nth(10).waitFor()
  const firstPhrase = (await table.locator('button.rk-phrase').first().innerText()).trim()
  const secondPhrase = (await table.locator('button.rk-phrase').nth(1).innerText()).trim()
  await table.locator('button.rk-phrase').first().click()
  await dialog.getByRole('heading', { name: firstPhrase }).waitFor()
  await dialog.locator('svg[aria-label^="Positionsverlauf von"]').waitFor()
  const band = dialog.locator('.rk-band svg[aria-label="Rankende Seiten im Zeitverlauf"] rect')
  assert.ok((await band.count()) >= 2, 'page band shows each page')
  assert.match((await band.first().locator('title').textContent()) ?? '', /\/rosen\/alt\/ · /)
  await dialog.getByRole('button', { name: rivals[0]! }).click()
  await dialog.locator('.rk-detail-chart path.other-1').waitFor()
  // Top ten of any measurement from the history, no second source.
  const top = dialog.locator('.rk-top li')
  assert.equal(await top.count(), 10)
  assert.equal(await dialog.locator('.rk-top li.own').count(), 1)
  const rivalLink = top.first().locator('a.url-link')
  assert.equal(await rivalLink.getAttribute('target'), '_blank')
  assert.match(
    (await rivalLink.getAttribute('title')) ?? '',
    /^https:\/\/[a-z]+\.example\/rosen-schneiden\/$/,
  )
  assert.equal((await rivalLink.innerText()).trim(), '/rosen-schneiden/')
  const ownBefore = await dialog.locator('.rk-top li.own .rk-num').innerText()
  const points = dialog.getByRole('combobox', { name: 'Messung wählen' })
  await points.selectOption({ index: 1 })
  await page.waitForFunction(
    (before) => document.querySelector('.rk-top li.own .rk-num')?.textContent !== before,
    ownBefore,
  )
  await points.selectOption({ index: 0 })
  await dialog.locator('.rk-facts').getByText('Suchvolumen').waitFor()
  assert.equal(await dialog.locator('details, [role=tablist]').count(), 0)
  await shot(page, 'detail-light', false)
  await theme(page, true)
  await shot(page, 'detail-dark', false)
  await theme(page, false)
  await verifyLayout(page, 'detail')
  await accessibility(page)
  await page.keyboard.press('ArrowRight')
  await dialog.getByRole('heading', { name: secondPhrase }).waitFor()
  await page.keyboard.press('ArrowLeft')
  await dialog.getByRole('heading', { name: firstPhrase }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // Adding keywords: typed phrases, both devices, a tag, the price of one measurement.
  await main.locator('.page-actions').getByRole('button', { name: 'Keywords', exact: true }).click()
  await dialog.getByRole('heading', { name: 'Keywords hinzufügen' }).waitFor()
  // Without input no amount, only the depth.
  await dialog.getByRole('button', { name: 'Top 10', exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Top 100', exact: true }).waitFor()
  await dialog
    .getByRole('textbox', { name: /Keywords, eines je Zeile/ })
    .fill('rosen düngen\nrosen schneiden, rosen')
  await dialog.getByText('3 erkannt').waitFor()
  await dialog.getByRole('button', { name: 'Beide', exact: true }).click()
  await dialog.getByRole('textbox', { name: /^Liste/ }).fill('Neu')
  await dialog.getByText('6 Messungen je Lauf', { exact: false }).waitFor()
  // Top 10 is the default: 6 measurements at 1 cent, Top 100 at 3 cents each.
  await dialog.getByRole('button', { name: /^Top 10\s*0,06\s€$/ }).waitFor()
  await dialog.getByRole('button', { name: /^Top 100\s*0,18\s€$/ }).waitFor()
  // Both depths stand side by side as one even segment.
  const depthBoxes = await dialog
    .getByRole('group', { name: 'Suchtiefe' })
    .getByRole('button')
    .evaluateAll((buttons) =>
      buttons.map((b) => {
        const box = b.getBoundingClientRect()
        return [Math.round(box.top), Math.round(box.width)]
      }),
    )
  assert.equal(depthBoxes.length, 2)
  assert.deepEqual(depthBoxes[0], depthBoxes[1], 'depth choices on one row with one width')
  await dialog
    .getByRole('button', { name: '3 neue Keywords für 0,06 € beobachten und messen' })
    .waitFor()
  await shot(page, 'add-light', false)
  await theme(page, true)
  await shot(page, 'add-dark', false)
  await theme(page, false)
  await noOverflow(page, 'add dialog')
  await dialog.getByRole('button', { name: '3 neue Keywords nur beobachten' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(terms.fake.imported.length, 2)
  assert.deepEqual(
    terms.fake.imported.map((b) => [b.device, b.list, b.tracked, (b.entries as unknown[]).length]),
    [
      ['desktop', 'Neu', true, 3],
      ['mobile', 'Neu', true, 3],
    ],
  )

  // A saved list shows its keywords: tracked ones are marked, each new one can stay
  // out of this tracking order. Count and price follow, the list itself stays.
  await main.locator('.page-actions').getByRole('button', { name: 'Keywords', exact: true }).click()
  await dialog.getByRole('button', { name: 'Gespeicherte Liste' }).click()
  await dialog.getByText('Nach der Wahl stehen hier die Keywords der Liste').waitFor()
  const listPick = dialog.getByRole('combobox', { name: 'Gespeicherte Liste' })
  assert.deepEqual(await listPick.locator('option').allInnerTexts(), [
    'Liste wählen',
    'Kern · 7 Keywords',
    'Chancen · 12 Keywords',
  ])
  await listPick.selectOption({ label: 'Kern · 7 Keywords' })
  const members = dialog.locator('.rk-add-list li')
  await members.nth(6).waitFor()
  // Tracked keywords carry a check mark instead of a checkbox, the head counts them.
  assert.equal(await members.filter({ hasText: 'wird bereits getrackt' }).count(), 2)
  assert.equal(await members.locator('.rk-add-done').count(), 2)
  assert.equal(await members.getByRole('checkbox').count(), 5)
  await dialog.getByText('7 Keywords · 2 bereits getrackt · 5 neu').waitFor()
  await dialog.getByText('5 Keywords beobachten').waitFor()
  await dialog.getByRole('button', { name: /^Top 10\s*0,05\s€$/ }).waitFor()
  await members.nth(2).getByRole('checkbox').uncheck()
  await dialog.getByText('4 Keywords beobachten').waitFor()
  await dialog.getByText('7 Keywords · 2 bereits getrackt · 4 neu').waitFor()
  await dialog
    .getByRole('button', { name: '4 neue Keywords für 0,04 € beobachten und messen' })
    .waitFor()
  // Both halves of the dialog end on one line: no hole beside the list.
  const halves = await dialog
    .locator('.rk-add-columns > *')
    .evaluateAll((columns) => columns.map((c) => Math.round(c.getBoundingClientRect().bottom)))
  assert.equal(halves[0], halves[1], 'list and settings end together')
  await shot(page, 'add-list-light', false)
  await noOverflow(page, 'add dialog list')
  await dialog.getByRole('button', { name: '4 neue Keywords nur beobachten' }).click()
  await dialog.waitFor({ state: 'detached' })
  const tracked = terms.fake.bulk.at(-1) as { selection: { ids?: string[] }; change: unknown }
  assert.deepEqual(tracked.change, { type: 'track', enabled: true })
  assert.equal(tracked.selection.ids?.length, 4)
  assert.ok(terms.fake.searches.every((s) => s.listId === '00000000-0000-4000-8000-00000000aaaa'))

  // Prices come from the free server preview: head by query, new keywords by count.
  assert.ok(ranks.fake.requests.some((x) => x.path === 'measure/price' && !!x.body.selection?.query))
  assert.ok(ranks.fake.requests.some((x) => x.path === 'measure/price' && x.body.count === 6))

  // Observed keywords without a measurement stay in the table: "–" and a quiet state.
  await page.goto(base + '?view=keywords&measure=never')
  const never = main.locator('.rk-table tbody tr').first()
  await never.getByText('noch nie gemessen').waitFor()
  assert.equal(
    (await sent(ranks.fake.requests, 'keywords', (x) => x.measurement === 'never')).measurement,
    'never',
  )
  await main.getByRole('button', { name: /^Filter 1$/ }).waitFor()
  // Rows without data stay calm: no chart frame, and columns without any
  // value on the page keep a short head.
  assert.equal(await main.locator('.rk-table tbody .rk-spark').count(), 0)
  assert.ok((await main.locator('.rk-table thead .rk-col-empty').count()) >= 2, 'short heads')
  await shot(page, 'never-light', false)
  await page.goto(base + '?view=keywords&measure=measuring')
  await main.locator('.rk-table tbody tr').first().getByText('wird gemessen').waitFor()
  await shot(page, 'unmeasured-light', false)
  await page.goto(base)

  // No child reaches past the edge of its card, and no card table scrolls sideways.
  const contained = async (label: string) => {
    const out = await main.locator('.panel').evaluateAll((cards) =>
      cards.flatMap((card) => {
        const box = card.getBoundingClientRect()
        const name: string = card.querySelector('h2')?.textContent ?? String(card.className)
        const wide = [...card.querySelectorAll<HTMLElement>('.rk-ov-table')]
          .filter((e) => e.scrollWidth > e.clientWidth + 1)
          .map(() => name + ': table scrolls')
        const past = [...card.querySelectorAll<HTMLElement>('*')]
          .filter((e) => {
            const r = e.getBoundingClientRect()
            return r.width > 1 && r.height > 1 && (r.right > box.right + 1 || r.left < box.left - 1)
          })
          .slice(0, 2)
          .map((e) => name + ': ' + e.tagName + '.' + String(e.className))
        return [...wide, ...past]
      }),
    )
    assert.deepEqual(out, [], label)
  }

  const views = async (name: string, widths = [1480, 1100, 375]) => {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 1000 })
      await verifyLayout(page, name + ' ' + width)
      await shot(page, name + '-' + width + '-light')
      if (width !== 1100) {
        await theme(page, true)
        await shot(page, name + '-' + width + '-dark')
        await theme(page, false)
      }
    }
    await page.setViewportSize({ width: 1480, height: 1000 })
    await accessibility(page)
  }

  // Keywords tab: the one list with full data depth, as table, heatmap or scatter.
  await areas.getByRole('button', { name: 'Keywords' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'keywords')
  await table.locator('tbody tr').nth(4).waitFor()
  for (const column of ['CPC', 'Klicks/Monat', 'Merkmale'])
    await table
      .getByRole('columnheader', { name: new RegExp(column) })
      .first()
      .waitFor()
  assert.ok((await table.locator('.rk-features').count()) > 0, 'SERP features per row')
  await views('keywords-table')
  const layout = main.getByRole('group', { name: 'Ansicht' })
  await layout.getByRole('button', { name: 'Heatmap' }).click()
  await page.waitForURL(() => url().searchParams.get('layout') === 'heatmap')
  const heat = main.locator('.rk-heat table')
  await heat.locator('tbody tr').nth(4).waitFor()
  await fitted('.rk-table-panel', 'heatmap', true)
  // The fitted rows are cut from server pages of 50 or 100.
  await sent(ranks.fake.requests, 'heatmap', (x) => x.pageSize === 50 || x.pageSize === 100)
  await page.goto(base + '?view=keywords&layout=heatmap&size=50')
  await heat.locator('tbody tr').nth(49).waitFor()
  assert.ok((await heat.locator('thead th.rk-heat-day').count()) >= 5, 'one column per period')
  assert.ok((await heat.locator('td.heat-top3').count()) > 0)
  assert.ok((await heat.locator('td.heat-none').count()) > 0, 'unmeasured cells are hatched')
  assert.ok((await heat.locator('td.switched').count()) > 0, 'a changed ranking page is marked')
  assert.match(
    (await heat.locator('td.switched').first().getAttribute('title')) ?? '',
    /\/[a-z]+\/[a-z0-9/]*\/ · Seite gewechselt$/,
  )
  await views('keywords-heatmap')
  await layout.getByRole('button', { name: 'Streuung' }).click()
  await page.waitForURL(() => url().searchParams.get('layout') === 'streuung')
  const cloud = main.locator('svg[aria-label="Position und Suchvolumen der Keywords"]')
  await cloud.locator('circle').nth(10).waitFor()
  await main.getByText(/dargestellt · \d+ ohne Suchvolumen/).waitFor()
  // Over 240 keywords fold into cells with their count, hover names the strongest.
  assert.ok((await cloud.locator('.rk-dot-count').count()) > 0, 'cells carry their count')
  const cell = cloud
    .locator('.rk-dot')
    .filter({ has: page.locator('.rk-dot-count') })
    .first()
  await cell.locator('circle').hover()
  const tip = main.locator('.rk-scatter-tip')
  await tip.getByText(/Keywords · /).waitFor()
  assert.ok((await tip.locator('span').count()) >= 2, 'top keywords of the cell')
  await views('keywords-scatter', [1480, 375])

  // Pages tab: one dense table, competing own pages as chips with a modal.
  await areas.getByRole('button', { name: 'Seiten' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'seiten')
  const groupsTable = main.locator('table').first()
  await groupsTable.locator('tbody tr').nth(2).waitFor()
  await fitted('.rk-table-panel', 'pages', true)
  assert.equal(await groupsTable.locator('a.url-link').first().getAttribute('target'), '_blank')
  for (const column of ['Bestes Keyword', 'Kannibalisiert mit'])
    await groupsTable.getByRole('columnheader', { name: column }).waitFor()
  await groupsTable.getByRole('columnheader', { name: 'Nach Positionen sortieren' }).waitFor()
  // Average position and distribution share one column, every row is one line high.
  assert.equal(await groupsTable.getByRole('columnheader', { name: /Verteilung|Ø Pos/ }).count(), 0)
  const spreadTitle = (await groupsTable.locator('.rk-spread').first().getAttribute('title')) ?? ''
  assert.match(spreadTitle, /^Ø Position \S+ · .*: \d+/)
  const rowHeights = await groupsTable
    .locator('tbody tr')
    .evaluateAll((rows) => rows.map((r) => Math.round(r.getBoundingClientRect().height)))
  assert.equal(new Set(rowHeights).size, 1, 'row heights ' + rowHeights.join(','))
  assert.equal(await main.locator('table').count(), 1, 'no second block below')
  assert.equal(await main.getByRole('heading', { name: 'Kannibalisierung' }).count(), 0)
  // Competing pages and the conflict filter come from the server.
  await groupsTable.locator('.rk-chip').first().waitFor()
  const conflictChip = main.getByRole('button', { name: /^Mit Konflikt \d+$/ })
  await conflictChip.click()
  await page.waitForURL(() => url().searchParams.get('conflict') === '1')
  await sent(ranks.fake.requests, 'groups', (x) => x.conflicted === true)
  const chip = groupsTable.locator('.rk-chip').first()
  await chip.waitFor()
  assert.ok((await groupsTable.locator('tbody tr').count()) > 0)
  await chip.click()
  await dialog.locator('.rk-pair-key').waitFor()
  await sent(ranks.fake.requests, 'cannibalization', (x) => x.pageSize === 100)
  await dialog.locator('tbody tr').first().waitFor()
  assert.ok((await dialog.locator('.rk-cband svg rect').count()) >= 2, 'page band per keyword')
  await shot(page, 'pages-conflict-light', false)
  await page.keyboard.press('Escape')
  await main.locator('.rk-pages-head').getByRole('button', { name: 'Alle' }).click()
  await page.waitForURL(() => !url().searchParams.has('conflict'))
  await views('pages')
  await main
    .getByRole('group', { name: 'Gruppieren nach' })
    .getByRole('button', { name: 'Verzeichnisse' })
    .click()
  await page.waitForURL(() => url().searchParams.get('group') === 'verzeichnisse')
  await sent(ranks.fake.requests, 'groups', (x) => x.by === 'directory')
  await main.locator('code.rk-path').first().waitFor()
  await shot(page, 'pages-directories-light')

  // Competitors tab (W1) without a followed competitor: discovered domains
  // fill both places as one-click suggestions.
  const firstFixed = ranks.fake.fixed
  ranks.fake.fixed = []
  await areas.getByRole('button', { name: 'Wettbewerber' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'wettbewerber')
  await main.getByRole('heading', { name: 'Vor und hinter uns' }).waitFor()
  // Suggestions follow the open suggestions of the competitor pool.
  await main.locator('.rk-ahead-list li.suggested').nth(4).waitFor()
  assert.equal(
    await main.locator('.rk-ahead-list li.suggested').count(),
    5,
    'five suggestions with their bars',
  )
  const cardHeights = await main
    .locator('.rk-cards > .panel')
    .evaluateAll((list) => list.map((e) => Math.round(e.getBoundingClientRect().height)))
  assert.equal(new Set(cardHeights).size, 1, 'three cards of one height: ' + cardHeights.join())
  const suggest = main.locator('.rk-suggest')
  await suggest.getByRole('button', { name: 'rosenhof.example als Wettbewerber verfolgen' }).waitFor()
  await verifyLayout(page, 'rivals empty')
  await shot(page, 'rivals-empty-light')
  await theme(page, true)
  await shot(page, 'rivals-empty-dark')
  await theme(page, false)
  await suggest.getByRole('button', { name: 'rosenhof.example als Wettbewerber verfolgen' }).click()
  await suggest.waitFor({ state: 'detached' })
  assert.equal(ranks.fake.fixed.at(-1)?.host, 'rosenhof.example')
  assert.equal(firstFixed[0]?.host, 'rosenhof.example')

  // Competitors tab (W1): all in the history, ahead/behind, discovered, matrix.
  await main.locator('.rk-ahead-list').getByText('rosenhof.example').waitFor()
  await main.getByRole('heading', { name: 'Wettbewerber-Pool' }).waitFor()
  await main.locator('.cp-pool').getByText('rosenhof.example').waitFor()
  const matrix = main.locator('.rk-vs-table table')
  await matrix.locator('tbody tr').nth(4).waitFor()
  // Positions as chips in their class colour, the gap as chip and scale.
  assert.ok((await matrix.locator('td.rk-vs-pos .rk-pos').count()) > 0, 'position chips')
  assert.equal(
    await matrix.locator('td.rk-vs-pos.own').count(),
    await matrix.locator('tbody tr').count(),
    'own column',
  )
  assert.ok((await matrix.locator('.rk-gap-chip.up, .rk-gap-chip.down').count()) > 0, 'gap chips')
  assert.ok((await matrix.locator('svg.rk-dumbbell').count()) > 0, 'gap scale')
  assert.equal(await main.locator('.rk-matrix .rk-heat-legend').count(), 0, 'no legend needed')
  await matrix.getByRole('columnheader', { name: 'Suchvolumen' }).waitFor()
  // Rows of one screen, the largest deficit first, by volume from the head,
  // a preferred group by tag.
  await fitted('.rk-matrix', 'matrix', false)
  await sent(ranks.fake.requests, 'competitors/heatmap', (x) => x.gap === 'behind')
  const firstGap = matrix.locator('tbody tr').first().locator('.rk-gap-chip')
  assert.match((await firstGap.getAttribute('class')) ?? '', /down/, 'largest deficit first')
  await matrix.getByRole('button', { name: /Suchvolumen/ }).click()
  await page.waitForURL(() => url().searchParams.get('by') === 'volume')
  await sent(
    ranks.fake.requests,
    'competitors/heatmap',
    (x) => x.sort === 'volume' && x.desc === true && x.gap === undefined,
  )
  await matrix.getByRole('button', { name: /Abstand/ }).click()
  await page.waitForURL(() => !url().searchParams.has('by'))
  await main.locator('.rk-matrix').getByRole('button', { name: 'Filter', exact: true }).click()
  await dialog.getByRole('group', { name: 'Listen' }).getByText('Kern').click()
  await dialog.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL(() => url().searchParams.get('tag') === 'Kern')
  await sent(ranks.fake.requests, 'competitors/heatmap', (x) => x.lists?.join() === 'Kern')
  await main.locator('.rk-matrix .table-tags').getByRole('button', { name: 'Alle entfernen' }).click()
  await page.waitForURL(() => !url().searchParams.has('tag'))
  const relationChips = main.locator('.rk-matrix .table-quick')
  await relationChips.getByRole('button', { name: /^Nur Wettbewerber \d+$/ }).click()
  await page.waitForURL(() => url().searchParams.get('relation') === 'onlyThem')
  await sent(ranks.fake.requests, 'competitors/heatmap', (x) => x.relation === 'onlyThem')
  await relationChips.getByRole('button', { name: 'Alle' }).click()
  await page.waitForURL(() => !url().searchParams.has('relation'))
  await views('rivals')
  // Suggestions of the shared competitor pool join with one click.
  const pool = main.locator('.cp-pool')
  await pool.getByRole('button', { name: /^Vorschläge \d+$/ }).click()
  await pool.getByRole('button', { name: 'pflanzenwelt.example in den Pool aufnehmen' }).click()
  await main.locator('.rk-ahead-list').getByText('pflanzenwelt.example').waitFor()
  assert.equal(ranks.fake.fixed.at(-1)?.host, 'pflanzenwelt.example')
  await pool.getByRole('button', { name: 'Wettbewerber hinzufügen' }).click()
  await dialog.getByRole('textbox', { name: 'Domain' }).fill('www.Neu.example')
  await dialog.getByRole('button', { name: 'Hinzufügen' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(ranks.fake.fixed.at(-1)?.host, 'neu.example')

  // Search results tab (F1, lean): features, who appears, changes, feature columns.
  await areas.getByRole('button', { name: 'Suchergebnisse' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'suchergebnisse')
  await main.getByRole('heading', { name: 'SERP-Merkmale' }).waitFor()
  await main.getByRole('heading', { name: 'Wer in den Merkmalen erscheint' }).waitFor()
  await main.getByRole('heading', { name: 'SERP-Änderungen' }).waitFor()
  const serpTable = main.locator('.rk-serp-table table')
  await serpTable.locator('tbody tr').nth(4).waitFor()
  await fitted('.rk-serp-table', 'serp', false)
  for (const column of [
    'Keyword',
    'Suchvolumen',
    'Position',
    'Wir erscheinen in',
    'Merkmale',
    'Änderung',
    'Letzte Messung',
  ])
    await serpTable.getByRole('columnheader', { name: column, exact: true }).waitFor()
  // Features as chips with their names, the own ones highlighted.
  await serpTable.locator('.rk-feature-chip.own').getByText('KI-Übersicht').first().waitFor()
  // Changes name their feature, green when new, red when gone.
  const changeChip = main.locator('.rk-serp-changes .rk-feature-chip.added').first()
  assert.match((await changeChip.textContent()) ?? '', /^\+\S/)
  assert.equal(await main.locator('.rk-serp-changes .rk-change-mark').count(), 0)
  await page.goto(base + '?view=suchergebnisse&size=50')
  await serpTable.locator('tbody tr').nth(49).waitFor()
  assert.ok((await serpTable.locator('.rk-feature-chip.added').count()) > 0, 'new features')
  const otherChip = serpTable.locator('.rk-feature-chip:not(.own):not(.added):not(.removed)').first()
  assert.match((await otherChip.innerText()).trim(), /^\p{L}/u, 'feature chips carry a name')
  await page.goto(base + '?view=suchergebnisse')
  await serpTable.locator('tbody tr').nth(4).waitFor()
  await main.locator('.rk-owners').getByText('wiki.example').waitFor()
  await views('serp')
  await main
    .locator('.table-quick')
    .getByRole('button', { name: /^KI-Übersicht/ })
    .click()
  await page.waitForURL(() => url().searchParams.get('feature') === 'ai_overview')
  await sent(ranks.fake.requests, 'serp/keywords', (x) => x.type === 'ai_overview')
  // Measurements from before element types were stored: one calm state with
  // the next measurement and its price, no "not stored" per row, no empty columns.
  ranks.fake.bare = true
  await page.goto(base + '?view=suchergebnisse')
  await main.getByText('Merkmale ab der nächsten Messung').waitFor()
  await main.getByRole('button', { name: /^Neu messen\s*37,20\s€$/ }).waitFor()
  await serpTable.locator('tbody tr').nth(4).waitFor()
  assert.equal(await main.getByText('nicht gespeichert').count(), 0)
  assert.equal(await main.locator('.rk-cards').count(), 0)
  assert.deepEqual(await serpTable.getByRole('columnheader').allInnerTexts(), [
    'Keyword',
    'Suchvolumen',
    'Position',
    'Letzte Messung',
  ])
  await views('serp-later', [1480, 1100])
  await main.getByRole('button', { name: /^Neu messen/ }).click()
  await dialog.getByText('1.240 Keywords jetzt messen').waitFor()
  await page.keyboard.press('Escape')
  ranks.fake.bare = false

  // Measurements: the history button of the head opens the runs in a dialog, the tab is
  // gone and its former address opens the overview with the dialog.
  terms.fake.orders = [
    terms.order(randomUUID(), 50, 'partial', 40),
    terms.order(randomUUID(), 100, 'completed', 100),
  ]
  await page.goto(base + '?view=messungen')
  await dialog.getByRole('heading', { name: 'Messungen', exact: true }).waitFor()
  await page.waitForURL(() => !url().searchParams.has('view'))
  assert.equal(await areas.getByRole('button', { name: 'Messungen' }).count(), 0)
  await main.locator('.rk-history svg').first().waitFor()
  const runs = dialog.locator('.rk-runs-list table')
  await runs.getByText('teilweise').waitFor()
  assert.equal(await runs.locator('tbody tr').count(), 2)
  for (const column of ['Gestartet', 'Umfang', 'Ergebnis', 'Kosten'])
    await runs.getByRole('columnheader', { name: column, exact: true }).waitFor()
  await runs.getByText('40 / 50').waitFor()
  // The incomplete run is open: its keywords, the missing ones first with the reason.
  const runKeywords = dialog.locator('.rk-run-keywords')
  await runKeywords
    .locator('header')
    .getByText(/^Messung vom /)
    .waitFor()
  await runKeywords.locator('tbody tr').nth(11).waitFor()
  assert.equal(await runKeywords.locator('tbody tr').count(), 12)
  const firstRun = runKeywords.locator('tbody tr').first()
  await firstRun.getByText('fehlt').waitFor()
  await firstRun.getByText('kein vollständiges Ergebnis geliefert').waitFor()
  await runKeywords.getByText('>100').first().waitFor()
  assert.equal(await dialog.locator('details').count(), 0)
  await shot(page, 'runs-light', false)
  await runKeywords.getByRole('button', { name: '10 nachmessen' }).click()
  await dialog.getByText('10 Keywords nachmessen').waitFor()
  await sent(ranks.fake.requests, 'measure/retry', (b) => b.orderId === terms.fake.orders[0]!.id)
  await page.keyboard.press('Escape')
  await dialog.getByText('10 Keywords nachmessen').waitFor({ state: 'detached' })
  // Another run shows its own keywords in the same place.
  await runs.locator('tbody tr').nth(1).getByRole('button').click()
  await sent(ranks.fake.requests, 'orders/' + terms.fake.orders[1]!.id + '/keywords', () => true)
  assert.equal(await runKeywords.getByRole('button', { name: /nachmessen/ }).count(), 0)
  await noOverflow(page, 'runs dialog')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  // Schedule and measurements are two buttons of the head, each with its name.
  // The history button carries a dot while the newest measurement is incomplete.
  const clock = main.getByRole('button', { name: 'Messungen · letzte Messung unvollständig' })
  assert.equal(await clock.locator('.rk-runs-dot.amber').count(), 1)
  const schedule = main.locator('.page-head .auto-ctl')
  assert.equal(await schedule.count(), 1)
  assert.ok(await schedule.getAttribute('title'), 'schedule tooltip')
  assert.equal(await dialog.locator('.auto-ctl').count(), 0)
  await shot(page, 'runs-clock-light', false)
  await clock.click()
  // All jobs: filtered to this website's ranking measurements.
  await dialog.getByRole('button', { name: 'In Alle Aufträge öffnen' }).click()
  await page.waitForURL(() => url().pathname.endsWith('/jobs'))
  assert.equal(url().searchParams.get('service'), 'tracking')
  terms.fake.orders = []
  await page.goto(base)
  await main.locator('.rk-history svg').first().waitFor()
  assert.equal(await main.locator('.rk-runs-dot').count(), 0)
  await areas.getByRole('button', { name: 'Keywords' }).click()
  await page.waitForURL(() => url().searchParams.get('view') === 'keywords')

  // Keyboard: the period choice and the table pages work without a pointer.
  await periodSelect.focus()
  await periodSelect.selectOption('6m')
  await page.waitForURL(() => url().searchParams.get('range') === '6m')
  await pages.getByRole('button', { name: 'Seite 2', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.waitForURL(() => url().searchParams.get('page') === '2')
  await table.locator('button.rk-phrase').first().focus()
  await page.keyboard.press('Enter')
  await dialog.waitFor()
  await page.keyboard.press('Escape')

  // Layout at three widths, light and dark. Narrow heads fold the period into a select.
  // Six areas: the period keeps its segments only in very wide windows and
  // unfolds again when the window grows back.
  for (const width of [1480, 1100, 375, 1920]) {
    await page.setViewportSize({ width, height: 900 })
    await table.locator('tbody tr').first().waitFor()
    await page.waitForTimeout(150)
    await verifyLayout(page, 'rankings ' + width)
    const folded = await main.locator('.period-picker select').count()
    if (width === 1920) assert.equal(folded, 0, 'wide head shows the segments')
    if (width === 375) assert.equal(folded, 1, 'narrow head folds the period')
    await shot(page, 'rankings-' + width + '-light')
    await theme(page, true)
    await shot(page, 'rankings-' + width + '-dark')
    await theme(page, false)
  }
  await page.setViewportSize({ width: 1480, height: 960 })
  await accessibility(page)

  // Overview at every width, and with a single measurement: one column, no hole.
  await areas.getByRole('button', { name: 'Überblick' }).click()
  await page.waitForURL(() => !url().searchParams.has('view'))
  await dist.locator('rect.rk-dist-bar').first().waitFor()
  await views('overview', [1480, 1100, 375])
  for (const width of [1480, 1240, 1100]) {
    await page.setViewportSize({ width, height: 1000 })
    await main.locator('.rk-top-keywords tbody tr').nth(7).waitFor()
    await page.waitForTimeout(150)
    await contained('overview cards ' + width)
  }
  ranks.fake.points = 1
  await page.goto(base)
  await dist.locator('rect.rk-dist-bar').first().waitFor()
  assert.equal(await dist.locator('path.rk-flow').count(), 0)
  const bars = await dist
    .locator('rect.rk-dist-bar')
    .evaluateAll((list) => new Set(list.map((e) => e.getAttribute('x'))).size)
  assert.equal(bars, 1, 'one column')
  await verifyLayout(page, 'overview one measurement')
  await shot(page, 'overview-one-light')
  await theme(page, true)
  await shot(page, 'overview-one-dark')
  await theme(page, false)
  ranks.fake.points = undefined
  assert.deepEqual(ranks.fake.rejected, [], 'every request passes its request schema')
  p.clean()
})

await test('rankings: 10,000 keywords, measuring states and empty states', async () => {
  const { p: opened, ranks, terms, base } = await open()
  await using p = opened
  const { page, dialog } = p
  const main = page.getByRole('main')
  const table = main.locator('.rk-table table')
  await page.setViewportSize({ width: 1480, height: 960 })

  // 10,000 keywords: the browser holds one page, sorting and paging stay quick.
  ranks.fake.total = 10000
  await page.goto(base + '?view=keywords&size=50')
  await main.getByText('1 bis 50 von 10.000').waitFor()
  assert.equal(await table.locator('tbody tr').count(), 50)
  await main.getByRole('button', { name: /Messen\s*300,00 €/ }).click()
  await dialog.getByText('10.000 Keywords jetzt messen').waitFor()
  await dialog.getByText(/100 Aufträge zu höchstens 100 Keywords/).waitFor()
  await dialog.getByRole('button', { name: 'Für 300,00 € messen' }).waitFor()
  const all = await sent(ranks.fake.requests, 'measure/quotes', (b) => !!b.selection?.query)
  assert.equal(all.selection?.query?.filter?.device, 'desktop')
  await page.keyboard.press('Escape')
  let started = Date.now()
  await table
    .locator('thead')
    .getByRole('button', { name: /Keyword/ })
    .click()
  await page.waitForURL((u) => u.searchParams.get('by') === 'phrase')
  await page.waitForFunction(() => !document.querySelector('.rk-table')?.closest('[aria-busy=true]'))
  const sortMs = Date.now() - started
  started = Date.now()
  const pages = main.getByRole('navigation', { name: 'Seiten der Tabelle' })
  await pages.getByRole('button', { name: 'Seite 200', exact: true }).click()
  await main.getByText('9.951 bis 10.000 von 10.000').waitFor()
  const pageMs = Date.now() - started
  console.log('10k sort ms', sortMs, 'page ms', pageMs)
  assert.ok(pageMs < 2500, 'page change took ' + pageMs)
  assert.equal(await page.locator('.rk-table tbody tr').count(), 50)
  await shot(page, 'rankings-10000-light')

  // 67 keywords: every area at the usual width, light and dark.
  ranks.fake.total = 67
  for (const view of ['', 'keywords', 'seiten', 'wettbewerber', 'suchergebnisse']) {
    await page.goto(base + (view ? '?view=' + view : ''))
    await main.locator('table tbody tr, .rk-history svg').first().waitFor()
    await page.waitForTimeout(300)
    await verifyLayout(page, '67 ' + (view || 'overview'))
    await shot(page, 'k67-' + (view || 'overview') + '-light')
    await theme(page, true)
    await shot(page, 'k67-' + (view || 'overview') + '-dark')
    await theme(page, false)
  }

  // Measuring: line at the head and the counter in the button.
  ranks.fake.total = 1240
  terms.fake.orders = [terms.order(randomUUID(), 50, 'running', 20)]
  await page.goto(base)
  await main.getByRole('progressbar', { name: /Messung läuft · 20 von 50/ }).waitFor()
  await main.getByRole('button', { name: /Messung läuft · 20 von 50/ }).waitFor()
  await shot(page, 'state-running-light', false)

  // Partial failure: "N nachmessen" quotes exactly the missing keywords of that order.
  terms.fake.orders = [terms.order(randomUUID(), 50, 'partial', 40)]
  await page.goto(base)
  await main.getByRole('button', { name: '10 nachmessen' }).click()
  await dialog.getByText('10 Keywords nachmessen').waitFor()
  await dialog.getByRole('button', { name: 'Für 0,30 € messen' }).waitFor()
  await sent(ranks.fake.requests, 'measure/retry', (b) => b.orderId === terms.fake.orders[0]!.id)
  await shot(page, 'state-partial-light', false)
  await theme(page, true)
  await shot(page, 'state-partial-dark', false)
  await theme(page, false)
  await page.keyboard.press('Escape')

  // Own provider access: the balance pays nothing, every price shows the provider
  // cost in euro as an estimate, the quiet threshold counts that cost.
  terms.fake.operator = true
  terms.fake.orders = [terms.order(randomUUID(), 50, 'completed', 50)]
  await page.goto(base)
  // 50 keywords cost 0.10 USD = 9 cents, so 1,240 cost about 2.24 €.
  await main.getByRole('button', { name: /Messen\s*ca\. 2,24\s€/ }).click()
  await dialog.getByText('Anbieterkosten, eigener Zugang').waitFor()
  await dialog.getByRole('button', { name: /^Für ca\. 2,24\s€ messen$/ }).waitFor()
  assert.equal(await dialog.getByText(/0,00\s€/).count(), 0)
  await shot(page, 'operator-measure-light', false)
  await page.keyboard.press('Escape')
  await main.locator('.page-actions').getByRole('button', { name: 'Keywords', exact: true }).click()
  await dialog.getByRole('button', { name: 'Top 100', exact: true }).waitFor()
  await dialog.getByRole('textbox', { name: /Keywords, eines je Zeile/ }).fill('rosen a\nrosen b')
  await dialog.getByRole('button', { name: /^Top 100\s*ca\. 0,01\s€$/ }).waitFor()
  await dialog.getByRole('button', { name: /^Top 10\s*ca\. 0,01\s€$/ }).click()
  await dialog
    .getByText(/Top 10$/)
    .first()
    .waitFor()
  await page.keyboard.press('Escape')
  await main.getByRole('button', { name: 'Messungen', exact: true }).click()
  await dialog
    .locator('.rk-runs-list table')
    .getByText(/^0,09\s€$/)
    .waitFor()
  await shot(page, 'operator-runs-light', false)
  await page.keyboard.press('Escape')
  terms.fake.operator = false

  // Market data not set up: positions stay, measuring points to the setup.
  terms.fake.orders = []
  terms.fake.enabled = false
  await page.goto(base)
  await main.getByText('Marktdaten sind nicht eingerichtet').waitFor()
  await main.getByRole('button', { name: 'Marktdaten einrichten' }).waitFor()
  assert.equal(await main.getByText(/DataForSEO/i).count(), 0)
  await verifyLayout(page, 'no market data')
  await shot(page, 'state-market-light')
  await theme(page, true)
  await shot(page, 'state-market-dark')
  await theme(page, false)

  // Empty: one way in, no period or device controls without keywords.
  terms.fake.enabled = true
  ranks.fake.total = 0
  await page.goto(base)
  await main.getByText('Noch kein Keyword wird beobachtet').waitFor()
  assert.equal(await main.locator('.period-picker').count(), 0)
  await verifyLayout(page, 'empty')
  await main.getByRole('button', { name: 'Keywords hinzufügen' }).click()
  await dialog.getByRole('heading', { name: 'Keywords hinzufügen' }).waitFor()
  await page.keyboard.press('Escape')
  await shot(page, 'state-empty-light')
  await theme(page, true)
  await shot(page, 'state-empty-dark')
  await theme(page, false)
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'empty 375')
  await accessibility(page)
  p.clean()
})
