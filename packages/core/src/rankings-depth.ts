import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { KeywordId, SerpType } from '@crawlfoundry/contracts/keywords'
import {
  CannibalQuery,
  exportLimit,
  CompetitorHeatmap,
  CompetitorHeatmapQuery,
  CompetitorOverlap,
  GroupQuery,
  HeatmapQuery,
  OrderKeywords,
  RankingCannibalization,
  RankingGroups,
  RankingHeatmap,
  RankingScatter,
  ScatterQuery,
  SerpKeywords,
  SerpKeywordsQuery,
  SerpOverview,
  SerpPage,
  SerpPageQuery,
  SerpQuery,
  OverlapQuery,
  type Owner,
} from '@crawlfoundry/contracts/rankings'
import { RankDepth } from '@crawlfoundry/contracts/keyword-orders'
import {
  agentContext,
  keywords,
  rankingDepth,
  rankings,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'

async function depths(tx: Tx, s: Scope, q: rankings.RowsInput, rows: { id: string }[]) {
  const ids = rows.map((row) => KeywordId.parse(row.id))
  const points = ids.length ? await rankingDepth.scatter(tx, s, { ...q, filter: { ids } }) : []
  return new Map(points.map(({ id, depth }) => [id, depth]))
}
// The source of each volume in a list, read once for all of its rows.
export async function volumesFrom(tx: Tx, s: Scope, rows: { id: string }[]) {
  const ids = rows.map(({ id }) => id)
  const { volumeSources } = await rankings.marketMetrics(tx, s, ids)
  return ({ id, volume }: { id: string; volume: number | null }) => {
    const volumeSource = volume === null ? undefined : volumeSources.get(id)
    return volumeSource && { volumeSource }
  }
}

// Data depth of the rankings read model (docs/rankings-read.md, "Data depth").

// Estimated click share of positions 1-10 in percent. Lower positions count
// as no click. data.rank_ctr stores the same values in hundredths of a percent.
export const clickRates = [27.6, 15.8, 11, 8.4, 6.3, 4.9, 3.9, 3.3, 2.7, 2.4]
export const pageTwo = 0

// Element types from the bits of data.rank_serp_names(). Null: not stored.
export function serpTypes(bits: bigint | null | undefined): SerpType[] | null {
  if (bits === null || bits === undefined) return null
  return SerpType.options.filter((_, i) => (bits >> BigInt(i)) & 1n)
}
// Estimated clicks per month at a position: volume x click rate (positions 1-10).
export function traffic(volume: number | null, position: number | null, measured: boolean) {
  if (volume === null || !measured) return null
  const rate = position !== null && position <= 10 ? clickRates[position - 1]! : pageTwo
  return Math.round(volume * rate) / 100
}

type HeatClass = z.infer<typeof RankingHeatmap>['rows'][number]['cells'][number]
type HeatUrl = z.infer<typeof RankingHeatmap>['rows'][number]['urls'][number]
// A page address for comparisons, as data.rank_page: without scheme, "www." and closing slash.
export const pageKey = (url: string) =>
  url
    .replace(/^https?:\/\/(www\.)?/i, '')
    .replace(/\/$/, '')
    .toLowerCase()
// The path of an address with query, "/" for the start page.
export function pathOf(url: string) {
  const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^#]*)/i.exec(url)
  const path = match ? match[1]! : url
  return (path.startsWith('/') ? path : '/' + path).slice(0, 2048)
}
export function heatCell(position: number | null, depth: number | null): HeatClass {
  if (depth === null) return null
  const cls =
    position === null
      ? depth >= 100
        ? 'notFound'
        : 'beyond'
      : position <= 3
        ? 'top3'
        : position <= 10
          ? 'top10'
          : position <= 20
            ? 'top20'
            : position <= 50
              ? 'top50'
              : 'top100'
  return { position, depth, class: cls }
}

// Equal groups of measurement days, at most `columns`.
export function heatColumns(days: number[], columns: number) {
  if (days.length <= columns) return days.map((d) => [d, d] as const)
  return Array.from({ length: columns }, (_, i) => {
    const from = Math.floor((i * days.length) / columns)
    const to = Math.floor(((i + 1) * days.length) / columns) - 1
    return [days[from]!, days[to]!] as const
  })
}

// Which URL ranked when: the period in at most 30 equal slices, each with
// the newest measurement inside it, equal neighbours merged. Slices without a
// measurement are left out.
export function urlBand(
  days: (readonly [number, string | null, boolean?])[],
  period: { from: number; to: number },
) {
  const length = period.to - period.from + 1
  const slices = Math.min(30, length)
  const slice = (day: number) =>
    Math.min(slices - 1, Math.floor(((day - period.from) * slices) / length))
  const newest = new Map<number, { url: string | null; cut: boolean }>()
  for (const [day, url, cut = false] of [...days].sort((a, b) => a[0] - b[0]))
    newest.set(slice(day), { url, cut })
  const band: { from: number; to: number; url: string | null; cut?: true }[] = []
  for (const [i, { url, cut }] of [...newest].sort((a, b) => a[0] - b[0])) {
    const from = period.from + Math.ceil((i * length) / slices)
    const to = period.from + Math.ceil(((i + 1) * length) / slices) - 1
    const last = band.at(-1)
    if (
      last &&
      !!last.cut === cut &&
      (last.url === url || (last.url && url && pageKey(last.url) === pageKey(url)))
    )
      last.to = to
    else band.push({ from, to, url, ...(cut && { cut }) })
  }
  return band
}

// Up to 2000 single points. Above that, cells of position class and volume
// (five steps per power of ten) with the mean position and volume.
export const scatterLimit = 2000
function positionBucket(position: number | null) {
  if (position === null) return 101
  return position <= 20 ? position : 20 + Math.ceil((position - 20) / 10)
}

const share = (part: number, whole: number) => (whole ? Math.round((part / whole) * 10000) / 100 : 0)

function elementChanges(day: number, now: bigint, before: bigint) {
  return SerpType.options.flatMap((type, i) => {
    const bit = 1n << BigInt(i)
    if (!((now ^ before) & bit)) return []
    return [
      { day: rankings.isoDay(day), type, change: now & bit ? ('added' as const) : ('removed' as const) },
    ]
  })
}

type Overview = Awaited<ReturnType<typeof rankingDepth.serpOverview>>
// Elements of the result pages with their share. The rankings page and reports show the same ones.
export function serpFeatures(data: Overview) {
  const counts = new Map(data.types)
  type Feature = z.input<typeof SerpOverview>['features'][number]
  const features = SerpType.options.flatMap((type, i): Feature[] => {
    const legacy = rankingDepth.legacy.find(([, name]) => name === type)
    if (legacy) {
      const f = data.legacy[legacy[0]]!
      if (!f.keywords) return []
      return [
        {
          type,
          keywords: f.keywords,
          share: share(f.keywords, f.known),
          owners: { own: f.own, competitor: f.competitor, other: f.other, unknown: f.unknown },
          hosts: data.hosts
            .filter(([feature]) => feature === legacy[0])
            .map(([, host, keywords, owner]) => ({ host, keywords, owner })),
        },
      ]
    }
    const keywords = counts.get(i) ?? 0
    return keywords
      ? [{ type, keywords, share: share(keywords, data.analyzed), owners: null, hosts: null }]
      : []
  })
  return features.sort((a, b) => b.keywords - a.keywords)
}

export type Query = <S extends z.ZodType>(
  actor: Principal,
  id: WorkspaceId,
  schema: S,
  load: (tx: Tx, s: Scope) => Promise<z.input<S> | undefined>,
) => Promise<z.output<S>>

export async function requireIntent(
  tx: Tx,
  s: Scope,
  actor: Principal,
  q: rankings.RowsInput['filter'],
) {
  if (
    q.intent &&
    actor.kind !== 'session' &&
    (await agentContext.withheldKeywordData(tx, s)).includes('metrics')
  )
    throw new Fault('not_shared')
}

const GridFile = CompetitorHeatmap.extend({
  pageSize: z.int().max(exportLimit),
  rows: z.array(CompetitorHeatmap.shape.rows.element).max(exportLimit),
})

export function depthQueries(query: Query) {
  async function grid(tx: Tx, s: Scope, actor: Principal, q: CompetitorHeatmapQuery, file = false) {
    await requireIntent(tx, s, actor, q.filter)
    const data = await rankingDepth.competitorGrid(tx, s, file ? { ...q, pageSize: exportLimit } : q)
    if (file && data.total > exportLimit) throw new Fault('limit_reached')
    if (
      file &&
      data.rows.length &&
      !(await keywords.rankingExportAllowed(
        tx,
        s,
        data.rows.map((r) => r.id),
      ))
    )
      throw new Fault('forbidden')
    const from = await volumesFrom(tx, s, data.rows)
    return {
      workspaceId: s.site,
      period: q.period,
      hosts: data.hosts,
      relations: {
        ahead: data.relations.ahead ?? 0,
        behind: data.relations.behind ?? 0,
        onlyThem: data.relations.onlyThem ?? 0,
        onlyUs: data.relations.onlyUs ?? 0,
      },
      page: q.page,
      pageSize: file ? exportLimit : q.pageSize,
      total: data.total,
      rows: data.rows.map((r) => ({
        id: KeywordId.parse(r.id),
        phrase: r.phrase,
        volume: r.volume,
        ...from({ id: r.id, volume: r.volume }),
        relation: r.relation,
        gap: r.gap,
        own: r.measured && (!r.unclear || r.pos !== null) ? heatCell(r.pos, r.depth) : null,
        // Without a stored result list nothing is known about the competitors.
        cells: data.hosts.map((host) =>
          r.measured && r.results && (!r.unclear || r.hosts[host] !== undefined)
            ? heatCell(r.hosts[host] ?? null, r.depth)
            : null,
        ),
      })),
    }
  }
  return {
    heatmap(actor: Principal, id: WorkspaceId, input: z.input<typeof HeatmapQuery>) {
      const q = HeatmapQuery.parse(input)
      return query(actor, id, RankingHeatmap, async (tx, s) => {
        const days = await rankingDepth.measuredDays(tx, s, q.period)
        const columns = heatColumns(days, q.columns)
        const data = await rankingDepth.heatmap(tx, s, q)
        // The newest point of each keyword and day (points arrive in time order),
        // then the newest day of each column. A URL change against the earlier
        // ranking URL marks its column, also inside a condensed column.
        const winners = new Map<string, Map<number, (typeof data.points)[number]>>()
        for (const point of data.points) {
          const days = winners.get(point[0]) ?? new Map<number, (typeof data.points)[number]>()
          days.set(point[1], point)
          winners.set(point[0], days)
        }
        const before = new Map(data.before)
        const cells = new Map<string, HeatClass[]>()
        const urls = new Map<string, HeatUrl[]>()
        for (const [keyword, days] of winners) {
          const list: HeatClass[] = columns.map(() => null)
          const links: HeatUrl[] = columns.map(() => null)
          let previous = before.get(keyword) ?? null
          for (const [, day, position, depth, url] of [...days.values()].sort((x, y) => x[1] - y[1])) {
            const column = columns.findIndex(([from, to]) => day >= from && day <= to)
            const changed = !!url && !!previous && pageKey(url) !== pageKey(previous)
            if (url) previous = url
            if (column < 0) continue
            list[column] = heatCell(position, depth)
            links[column] = { url, changed: changed || (links[column]?.changed ?? false) }
          }
          cells.set(keyword, list)
          urls.set(keyword, links)
        }
        return {
          workspaceId: s.site,
          period: q.period,
          columns: columns.map(([from, to]) => ({
            from: rankings.isoDay(from),
            to: rankings.isoDay(to),
          })),
          page: q.page,
          pageSize: q.pageSize,
          total: data.total,
          rows: data.rows.map((r) => ({
            id: KeywordId.parse(r.id),
            phrase: r.phrase,
            device: r.device as 'desktop' | 'mobile',
            location: r.location || null,
            cells: cells.get(r.id) ?? columns.map(() => null),
            urls: urls.get(r.id) ?? columns.map(() => null),
          })),
        }
      })
    },

    scatter(actor: Principal, id: WorkspaceId, input: z.input<typeof ScatterQuery>) {
      type Row = { id: string; phrase: string; pos: number | null; volume: number | null }
      const top = (r: Row) => ({
        id: KeywordId.parse(r.id),
        phrase: r.phrase,
        position: r.pos,
        volume: r.volume ?? 0,
      })
      // Most volume first, then the better position, then the phrase.
      const byVolume = (x: Row, y: Row) =>
        (y.volume ?? 0) - (x.volume ?? 0) ||
        (x.pos ?? 101) - (y.pos ?? 101) ||
        x.phrase.localeCompare(y.phrase)
      const q = ScatterQuery.parse(input)
      return query(actor, id, RankingScatter, async (tx, s) => {
        const rows = await rankingDepth.scatter(tx, s, q)
        const plotted = rows.filter((r) => r.volume !== null)
        const base = { workspaceId: s.site, period: q.period, plotted: plotted.length }
        const withoutVolume = rows.length - plotted.length
        if (plotted.length <= scatterLimit)
          return {
            ...base,
            withoutVolume,
            aggregated: false,
            points: plotted.map((r) => ({
              position: r.pos,
              volume: r.volume!,
              keywords: 1,
              keyword: { id: KeywordId.parse(r.id), phrase: r.phrase },
              top: [top(r)],
            })),
          }
        const cells = new Map<
          string,
          {
            position: number
            ranked: number
            volume: number
            keywords: number
            top: (typeof plotted)[number][]
          }
        >()
        for (const r of plotted) {
          const key = `${positionBucket(r.pos)}:${r.volume ? Math.round(Math.log10(r.volume) * 5) : -1}`
          const cell = cells.get(key) ?? { position: 0, ranked: 0, volume: 0, keywords: 0, top: [] }
          cell.keywords += 1
          cell.top.push(r)
          cell.top.sort(byVolume)
          cell.top.length = Math.min(cell.top.length, 3)
          cell.volume += r.volume!
          if (r.pos !== null) {
            cell.position += r.pos
            cell.ranked += 1
          }
          cells.set(key, cell)
        }
        return {
          ...base,
          withoutVolume,
          aggregated: true,
          points: [...cells.values()].map((c) => ({
            position: c.ranked ? Math.round(c.position / c.ranked) : null,
            volume: Math.round(c.volume / c.keywords),
            keywords: c.keywords,
            keyword: null,
            top: c.top.map(top),
          })),
        }
      })
    },

    groups(actor: Principal, id: WorkspaceId, input: z.input<typeof GroupQuery>) {
      const q = GroupQuery.parse(input)
      return query(actor, id, RankingGroups, async (tx, s) => {
        const data = await rankingDepth.groups(tx, s, q)
        return {
          workspaceId: s.site,
          period: q.period,
          by: q.by,
          page: q.page,
          pageSize: q.pageSize,
          total: data.total,
          withConflict: data.with_conflict,
          items: data.items.map((g) => ({
            name: g.name,
            keywords: g.keywords,
            pages: g.pages,
            averagePosition: g.average_position,
            change: g.change,
            volume: g.known ? g.volume : null,
            traffic: g.known ? Math.round(g.vctr / 1000) / 10 : null,
            distribution: {
              top3: g.top3,
              top10: g.top10,
              top20: g.top20,
              top100: g.top100,
              notFound: g.not_found,
              beyond: g.beyond,
            },
            best:
              g.best_phrase !== null && g.best_position !== null
                ? { phrase: g.best_phrase, position: g.best_position }
                : null,
            conflicts: g.conflicts,
            rivals:
              q.by === 'page'
                ? {
                    total: g.rival_total ?? 0,
                    items: (g.rivals ?? []).map(([url, keywords]) => ({
                      url,
                      path: pathOf(url),
                      keywords,
                    })),
                  }
                : null,
          })),
        }
      })
    },

    cannibalization(actor: Principal, id: WorkspaceId, input: z.input<typeof CannibalQuery>) {
      const q = CannibalQuery.parse(input)
      return query(actor, id, RankingCannibalization, async (tx, s) => {
        const data = await rankingDepth.cannibalization(tx, s, q)
        const measured = await depths(tx, s, q, data.items)
        return {
          workspaceId: s.site,
          period: q.period,
          measured: data.measured,
          keywords: data.keywords,
          pages: data.pages,
          share: share(data.keywords, data.measured),
          switches: data.switches,
          page: q.page,
          pageSize: q.pageSize,
          total: data.keywords,
          items: data.items.map((k) => ({
            id: KeywordId.parse(k.id),
            phrase: k.phrase,
            position: k.pos,
            depth: measured.get(k.id)!,
            urls: k.urls,
            switches: k.switches.map((w) => ({ day: rankings.isoDay(w.day), from: w.from, to: w.to })),
            band: urlBand(
              data.band
                .filter(([keyword]) => keyword === k.id)
                .map(([, day, url, cut]) => [day, url, cut] as const),
              rankings.span(q.period),
            ).map((b) => ({
              from: rankings.isoDay(b.from),
              to: rankings.isoDay(b.to),
              url: b.url,
              ...(b.cut && { cut: b.cut }),
            })),
          })),
        }
      })
    },

    overlap(actor: Principal, id: WorkspaceId, input: z.input<typeof OverlapQuery>) {
      const q = OverlapQuery.parse(input)
      return query(actor, id, CompetitorOverlap, async (tx, s) => {
        const data = await rankingDepth.overlap(tx, s, q)
        return {
          workspaceId: s.site,
          period: q.period,
          sample: data.sample,
          page: q.page,
          pageSize: q.pageSize,
          total: data.total,
          items: data.items.map((h) => ({
            host: h.host,
            fixed: h.fixed,
            shared: h.shared,
            ahead: h.ahead,
            behind: h.behind,
            only: h.only,
            top3: h.top3,
            top10: h.top10,
            averagePosition: h.average_position,
            aiCitations: h.ai,
            snippets: h.snippet,
          })),
        }
      })
    },

    competitorHeatmap(actor: Principal, id: WorkspaceId, input: z.input<typeof CompetitorHeatmapQuery>) {
      const q = CompetitorHeatmapQuery.parse(input)
      return query(actor, id, CompetitorHeatmap, (tx, s) => grid(tx, s, actor, q))
    },
    competitorFile(actor: Principal, id: WorkspaceId, input: z.input<typeof CompetitorHeatmapQuery>) {
      const q = CompetitorHeatmapQuery.parse({ ...input, page: 1 })
      return query(actor, id, GridFile, (tx, s) => grid(tx, s, actor, q, true))
    },

    serp(actor: Principal, id: WorkspaceId, input: z.input<typeof SerpQuery>) {
      const q = SerpQuery.parse(input)
      return query(actor, id, SerpOverview, async (tx, s) => {
        const data = await rankingDepth.serpOverview(tx, s, q)
        return {
          workspaceId: s.site,
          period: q.period,
          analyzed: data.analyzed,
          unknown: data.unknown,
          ownAiCitations: data.own_ai,
          ownSnippets: data.own_snippets,
          keywords: data.keywords,
          changed: data.changed,
          changes: data.changes,
          added: data.added,
          latest: data.latest
            .flatMap(([id, phrase, day, now, before]) =>
              elementChanges(day, now, before).map((event) => ({ id, phrase, ...event })),
            )
            .slice(0, 8),
          features: serpFeatures(data),
        }
      })
    },

    serpKeywords(actor: Principal, id: WorkspaceId, input: z.input<typeof SerpKeywordsQuery>) {
      const q = SerpKeywordsQuery.parse(input)
      return query(actor, id, SerpKeywords, async (tx, s) => {
        const bit = q.type === undefined ? undefined : SerpType.options.indexOf(q.type)
        const data = await rankingDepth.serpKeywords(tx, s, { ...q, bit })
        const measured = await depths(tx, s, q, data.rows)
        const from = await volumesFrom(tx, s, data.rows)
        const changes = new Map<string, { day: string; type: SerpType; change: 'added' | 'removed' }[]>()
        const span = new Map<string, { start: bigint; end: bigint }>()
        for (const [keyword, day, now, before] of data.changes) {
          const list = changes.get(keyword) ?? []
          if (list.length < 50) list.push(...elementChanges(day, now, before).slice(0, 50 - list.length))
          changes.set(keyword, list)
          // Changes arrive newest first: the first sets the end, the last the start.
          const net = span.get(keyword)
          span.set(keyword, { start: before, end: net?.end ?? now })
        }
        const delta = (id: string) => {
          const net = span.get(id)
          if (!net) return { added: [], removed: [] }
          return {
            added: serpTypes(net.end & ~net.start) ?? [],
            removed: serpTypes(net.start & ~net.end) ?? [],
          }
        }
        return {
          workspaceId: s.site,
          period: q.period,
          page: q.page,
          pageSize: q.pageSize,
          total: data.total,
          items: data.rows.map((r) => ({
            id: KeywordId.parse(r.id),
            phrase: r.phrase,
            position: r.pos,
            depth: measured.get(r.id)!,
            measuredAt: r.measuredAt,
            types: serpTypes(r.serp),
            volume: r.volume,
            ...from(r),
            ...delta(r.id),
            owners: r.owners
              .filter((o) => o.shows)
              .map((o) => ({
                feature: o.feature as 'ai' | 'snippet' | 'local',
                owner: o.owner as Owner,
                hosts: o.hosts.slice(0, 20),
              })),
            changes: changes.get(r.id) ?? [],
          })),
        }
      })
    },

    serpPage(actor: Principal, id: WorkspaceId, keyword: KeywordId, input: SerpPageQuery = {}) {
      const { day } = SerpPageQuery.parse(input)
      return query(actor, id, SerpPage, async (tx, s) => {
        const until = day === undefined ? undefined : Date.parse(day) / 86400000
        const data = await rankingDepth.serpPage(tx, s, keyword, until)
        if (!data) return undefined
        const own = rankings.ownHost(s.domain)
        const owner = (host: string | null): Owner => {
          if (!host) return 'unknown'
          const name = host.replace(/^www\./, '')
          if (name === own || name.endsWith('.' + own)) return 'own'
          return data.fixed.some((root) => name === root || name.endsWith('.' + root))
            ? 'competitor'
            : 'other'
        }
        const items = z
          .array(SerpPage.shape.items.element.omit({ owner: true }))
          .safeParse(data.items ?? [])
        const results = (data.results ?? []).map(({ absolute, organic, title, url }) => ({
          ...{ type: 'organic', absolute, organic, title, url, text: null },
          host: new URL(url).hostname.replace(/^www\./, ''),
        }))
        const page = items.data?.length ? items.data : results
        const detail: SerpPage['detail'] = items.data?.length ? 'page' : page.length ? 'results' : 'none'
        return {
          workspaceId: s.site,
          keywordId: keyword,
          measuredAt: data.observed_at,
          source: data.source,
          position: data.pos,
          depth: data.depth,
          types: serpTypes(data.serp),
          detail,
          items: page.map((item) => ({ ...item, owner: owner(item.host) })),
        }
      })
    },

    orderKeywords(actor: Principal, id: WorkspaceId, order: string) {
      const orderId = z.uuid().toLowerCase().parse(order)
      return query(actor, id, OrderKeywords, async (tx, s) => {
        const data = await rankingDepth.orderKeywords(tx, s, orderId)
        if (!data) return undefined
        return {
          workspaceId: s.site,
          orderId,
          depth: RankDepth.safeParse(data.depth).data ?? null,
          items: data.items.slice(0, 100).map((k) => ({ ...k, id: KeywordId.parse(k.id) })),
        }
      })
    },
  }
}
