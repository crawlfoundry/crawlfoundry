import { randomUUID } from 'node:crypto'
import type { Route } from 'playwright'
import { problemBody } from '@crawlfoundry/contracts/errors'
import { batchOrders, rankDepths, type KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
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
  RankingSuggestions,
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
import {
  type Body,
  cents,
  day,
  days,
  domain,
  empty,
  eurPerUsd,
  inRange,
  iso,
  now,
  rivals,
  row,
  serpChanges,
  serpOf,
  state,
  usdEach,
  volumeOf,
  words,
} from './ranking-rows.ts'

// The rankings read model for one workspace, kept in memory for one test.
export function rankings(
  workspaceId: string,
  release: string,
  quote: (ids: string[], depth: 10 | 100) => ReturnType<typeof KeywordQuote.parse>,
  operator: () => boolean,
) {
  const fake = {
    total: 1240,
    // Only this device has keywords.
    only: undefined as 'desktop' | 'mobile' | undefined,
    // Another price than the usual one per keyword.
    maximumCents: undefined as number | undefined,
    // Cents left in the balance of the organization.
    balance: 100000,
    beforePrice: undefined as (() => Promise<void>) | undefined,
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
    const inBand = ({ position, depth }: RankingRow) => {
      if (!band) return true
      if (band === 'unranked') return position === null && depth !== null
      if (band === 'notFound') return position === null && depth === 100
      if (band === 'beyond') return position === null && depth !== null && depth < 100
      return position !== null && position <= limit
    }
    return rows(device).filter(
      (r) =>
        (!filter.ids || filter.ids.includes(r.id)) &&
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
        inBand(r),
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
  function quotes(ids: string[], depth: 10 | 100 = 100) {
    const parts: string[][] = []
    // As the server: at most 30 orders, the rest is left for the next purchase.
    const most = ids.slice(0, batchOrders * 300)
    for (let i = 0; i < most.length; i += 100) parts.push(most.slice(i, i + 100))
    const list = parts.map((part) => quote(part, depth))
    return MeasureQuotes.parse({
      workspaceId,
      keywords: most.length,
      left: ids.length - most.length,
      maximumCents: list.reduce((n, q) => n + q.maximumCents, 0),
      operatorCost:
        list[0]?.externalUsd != null
          ? {
              usd: sumUsd(list.map((q) => q.externalUsd!)),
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
  function requestData(route: Route) {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^.*\/rankings\//, '')
    const body = (request.postDataJSON() ?? {}) as Body
    fake.requests.push({ path, body })
    const json = (data: unknown) =>
      route.fulfill({ headers: { 'X-Crawl-Release': release }, json: data })
    const period = body.period!
    const n = fake.only && body.filter?.device !== fake.only ? 0 : fake.total
    const method = request.method()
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
    return { path, body, json, period, n, method, paged, heat }
  }
  type Input = ReturnType<typeof requestData>
  function handle(route: Route) {
    const input = requestData(route)
    const { path, method, body, json, period, n } = input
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
      const checked = schema.safeParse(route.request().postDataJSON())
      if (!checked.success) {
        fake.rejected.push(path + ': ' + checked.error.message)
        return route.fulfill({ status: 400, json: problemBody('invalid_request', randomUUID()) })
      }
    }
    return charts(input) ?? results(input) ?? overview(input) ?? orders(input, route)
  }
  function charts({ path, body, json, period, n, paged, heat }: Input) {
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
            depth: 100,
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
        return { ...volumeOf(r), relation, gap, own, cells }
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
    return undefined
  }
  function results({ path, body, json, period, paged }: Input) {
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
          keywords: select(body).length,
          changed: known.filter((r) => serpChanges(r).length).length,
          changes: known.flatMap(serpChanges).length,
          added: known.flatMap(serpChanges).length,
          latest: known
            .flatMap((r) =>
              serpChanges(r).map((type) => ({
                id: r.id,
                phrase: r.phrase,
                type,
                change: 'added',
                day: days(period).at(-2)!,
              })),
            )
            .slice(0, 8),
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
            ...volumeOf(r),
            position: r.position,
            depth: 100,
            measuredAt: r.measuredAt,
            types: r.serp === null ? null : serpOf(r),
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
    return undefined
  }
  async function orders({ path, body, json, period }: Input, route: Route) {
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
    if (path === 'suggestions')
      return json(
        RankingSuggestions.parse({
          workspaceId,
          domain: 'garten.example',
          asOf: '2026-12-01',
          items: Array.from({ length: 8 }, (_, i) => ({
            key: 'beet ' + i,
            phrase: 'beet ' + i,
            position: 3 + i,
            traffic: 80 - i,
            tracked: i === 7,
          })),
        }),
      )
    if (path === 'measure/price') {
      await fake.beforePrice?.()
      const selection = body.selection
      const keywords =
        body.count ??
        (selection?.ids ?? select({ ...selection?.query, period }).map((r) => r.id as string)).length
      const depth = body.depth ?? 100
      const each = (size: number) => (size === 10 ? 1 : cents)
      const direct = (size: number) =>
        Math.ceil(keywords * usdEach * (size === 10 ? 0.1 : 1) * eurPerUsd * 100 - 1e-6)
      const own = operator()
      return json(
        MeasurePrice.parse({
          workspaceId,
          keywords,
          orders: Math.ceil(keywords / 100),
          depth,
          channel: own ? 'selfhost' : 'cloud',
          simulated: false,
          maximumCents: own ? 0 : (fake.maximumCents ?? keywords * each(depth)),
          operatorCost: own
            ? {
                usd: (keywords * usdEach * (depth === 10 ? 0.1 : 1)).toFixed(4),
                cents: direct(depth),
              }
            : null,
          rechecks: 0,
          ...(body.count && {
            steps: rankDepths.map((size) => ({
              depth: size,
              maximumCents: own ? 0 : keywords * each(size),
              operatorCents: own ? direct(size) : null,
            })),
            offer: {
              lines: [
                {
                  id: 'measurement',
                  quantity: keywords,
                  unit: own ? String(usdEach * (depth === 10 ? 0.1 : 1)) : '0.0' + each(depth),
                  cents: own ? direct(depth) : keywords * each(depth),
                  externalUsd: own ? (keywords * usdEach * (depth === 10 ? 0.1 : 1)).toFixed(4) : null,
                },
              ],
              eurPerUsd: own ? String(eurPerUsd) : null,
              availableCents: own ? null : fake.balance,
              blocked: !own && keywords * each(depth) > fake.balance ? 'balance' : null,
            },
          }),
          validUntil: Date.now() + 600000,
        }),
      )
    }
    if (path === 'measure/quotes') {
      const selection = body.selection ?? {}
      const ids = selection.ids ?? select({ ...selection.query, period }).map((r) => r.id as string)
      return json(quotes(ids, body.depth === 10 ? 10 : 100))
    }
    if (path === 'measure/retry')
      return json(
        quotes(
          rows('desktop')
            .slice(0, 10)
            .map((r) => r.id),
        ),
      )
    if (path === 'export')
      return route.fulfill({
        headers: { 'X-Crawl-Release': release, 'content-type': 'text/csv' },
        body: 'keyword\n',
      })
    return route.fulfill({
      status: 404,
      json: problemBody('not_found', randomUUID()),
    })
  }
  function overview({ path, body, json, period, n }: Input) {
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
          comparison: n
            ? { day: previousPeriod.to, keywords: n, before: state(n, 0.05), now: state(n, 0.2) }
            : null,
          sinceLast: {
            ...empty,
            up: Math.round(n * 0.2),
            down: Math.round(n * 0.2),
            new: 70,
            lost: 110,
          },
          sinceStart: empty,
          comparedAt: null,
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
          pendingDays: 0,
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
              const rival = slot < 2 ? rivals[0]! : rivals[(slot + k) % rivals.length]!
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
    return undefined
  }
  return { fake, handle, rows }
}
