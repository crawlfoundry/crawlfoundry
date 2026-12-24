import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Keyword, KeywordId, type FeatureState } from '@crawlfoundry/contracts/keywords'
import {
  AddCompetitor,
  CompetitorQuery,
  CompetitorTimeline,
  CompetitorTimelineQuery,
  MeasurePrice,
  MeasurePriceRequest,
  MeasureQuotes,
  MeasureRequest,
  RankFlag,
  RemoveView,
  RetryRequest,
  SaveView,
  SavedViews,
  ViewArea,
  ExportQuery,
  FixedCompetitors,
  HistoryQuery,
  KeywordHistory,
  KeywordTableQuery,
  RankingCompetitors,
  RankingMovers,
  RankingQuery,
  RankingRow,
  RankingSummary,
  RankingTable,
  RankingTimeline,
  RemoveCompetitor,
  competitorHost,
  weightedByVolume,
  competitorLimit,
  exportLimit,
  type RankState,
  type StatusCounts,
} from '@crawlfoundry/contracts/rankings'
import {
  keywordOrders,
  keywords,
  modules,
  rankings,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { decimal, units } from './amount.ts'
import { trackingChunks } from './automation.ts'
import { price, purchaseKey, rateScope } from './keyword-quote.ts'
import { clickRates, depthQueries, pageTwo, serpTypes, traffic } from './rankings-depth.ts'
import { Fault, resolveScope } from './access.ts'
import { csvCell } from './audit-export.ts'
import { keywordOrderService, type KeywordPolicy } from './keyword-orders.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { rankDepths, type RankDepth, type RateCard } from '@crawlfoundry/contracts/keyword-orders'

// Rankings read model of one website (docs/rankings-read.md). All sums,
// pages and filters are computed in the database. Provider measurements are
// visible only with the active data profile, as on the keyword pages.

// weighted: the decision of the request (weightedByVolume), the same for every day.
function state(raw: rankings.RawState, weighted: boolean): RankState {
  const groups = {
    pos1: raw.pos1,
    pos2_3: raw.pos2_3,
    pos4_10: raw.pos4_10,
    pos11_20: raw.pos11_20,
    pos21_30: raw.pos21_30,
    pos31_40: raw.pos31_40,
    pos41_50: raw.pos41_50,
    pos51_100: raw.pos51_100,
  }
  const top3 = groups.pos1 + groups.pos2_3
  const top10 = top3 + groups.pos4_10
  const top20 = top10 + groups.pos11_20
  const top50 = top20 + groups.pos21_30 + groups.pos31_40 + groups.pos41_50
  return {
    measured: raw.measured,
    ranked: raw.ranked,
    notFound: raw.notFound,
    beyond: raw.beyond,
    // Share of the clicks the website would get at position 1 everywhere.
    visibility: raw.measured
      ? Math.round((raw.ctr / (raw.measured * clickRates[0]! * 100)) * 10000) / 100
      : 0,
    visibilityVolume:
      weighted && raw.volumeSum
        ? Math.round((raw.volumeCtr / (raw.volumeSum * clickRates[0]! * 100)) * 10000) / 100
        : null,
    volumeKnown: raw.volumeKnown,
    averagePosition: raw.ranked ? Math.round((raw.positionSum / raw.ranked) * 10) / 10 : null,
    groups,
    top3,
    top10,
    top20,
    top50,
    top100: top50 + groups.pos51_100,
    nearTop10: groups.pos11_20,
    // volumeCtr holds volume x click rate in hundredths of a percent.
    estimatedClicks: raw.volumeKnown ? Math.round(raw.volumeCtr / 1000) / 10 : null,
    demand:
      raw.demand && raw.volumeKnown
        ? { ...raw.demand, unknownVolume: raw.measured - raw.volumeKnown }
        : null,
  }
}

function counts(raw: Record<string, number> | null): StatusCounts {
  const value = raw ?? {}
  return {
    up: value.up ?? 0,
    down: value.down ?? 0,
    unchanged: value.unchanged ?? 0,
    new: value.new ?? 0,
    lost: value.lost ?? 0,
    first: value.first ?? 0,
    unknown: value.unknown ?? 0,
  }
}

const states = new Set<string | null>(['absent', 'own', 'other', 'present'])
const feature = (value: string | null) =>
  (states.has(value) ? value : 'unknown') as z.output<typeof FeatureState>

type Extras = {
  sparklines?: Awaited<ReturnType<typeof rankings.sparklines>>
  volumes?: Map<string, number>
  search?: Map<string, rankings.SearchConsoleRow>
  phrases?: Map<string, string>
  prices?: Map<string, { minor: number; currency: string }>
}
function row(raw: rankings.RawRow, extra: Extras): z.input<typeof RankingRow> {
  const normalized = extra.phrases?.get(raw.id)
  return {
    id: raw.id,
    version: raw.version,
    phrase: raw.phrase,
    market: raw.market,
    language: raw.language,
    device: raw.device,
    location: raw.location || null,
    topic: raw.topic,
    lists: raw.lists.slice(0, 20),
    tracked: raw.tracked,
    measuredAt: raw.observed_at,
    position: raw.pos,
    depth: raw.depth,
    measurement: raw.measurement,
    ...(raw.doubt ? { doubt: raw.doubt } : {}),
    url: raw.url,
    targetPage: raw.target_page,
    targetMismatch: raw.flags.includes('targetMismatch'),
    baseline:
      raw.bat === null || raw.bdepth === null
        ? null
        : { measuredAt: raw.bat, position: raw.bpos, depth: raw.bdepth, url: raw.burl },
    status: raw.status,
    change: raw.change,
    flags: RankFlag.array().parse(raw.flags),
    features: { ai: feature(raw.ai), snippet: feature(raw.snippet), local: feature(raw.local) },
    volume: raw.volume ?? extra.volumes?.get(raw.id) ?? null,
    cpc: extra.prices?.get(raw.id) ?? null,
    traffic: traffic(
      raw.volume ?? extra.volumes?.get(raw.id) ?? null,
      raw.pos,
      raw.observed_at !== null,
    ),
    serp: serpTypes(raw.serp),
    searchConsole: (normalized && extra.search?.get(normalized)) || null,
    sparkline: extra.sparklines?.get(raw.id) ?? [],
  } as z.input<typeof RankingRow>
}

// Volume, Search Console and sparkline points for one page of rows.
async function enrich(tx: Tx, s: Scope, period: RankingQuery['period'], raws: rankings.RawRow[]) {
  const ids = raws.map((r) => r.id)
  const sparklines = await rankings.sparklines(tx, s, period, ids)
  const { volumes, prices } = await rankings.marketMetrics(tx, s, ids)
  const phrases = await rankings.phrases(tx, s, ids)
  const search = await rankings.searchConsole(tx, s, [...new Set(phrases.values())])
  return raws.map((raw) => row(raw, { sparklines, volumes, phrases, search, prices }))
}

function previousPeriod(period: RankingQuery['period']) {
  const w = rankings.span(period)
  return { from: rankings.isoDay(w.previousFrom), to: rankings.isoDay(w.previousTo) }
}

const share = (ctr: number, sample: number) =>
  sample ? Math.round((ctr / (sample * clickRates[0]! * 100)) * 10000) / 100 : 0
const average = (sum: number, n: number) => (n ? Math.round((sum / n) * 10) / 10 : null)

const view = (row: Awaited<ReturnType<typeof rankings.views>>[number]) => ({
  id: row.id,
  area: row.area as ViewArea,
  name: row.name,
  state: row.state,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  version: row.version,
})
// Unique name or the per-person limit (saved_view_name, saved_view_limit).
function sqlState(error: unknown) {
  const code = (error as { code?: unknown; cause?: { code?: unknown } } | null)?.code
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause?.code
  return String(code ?? cause)
}

export type Rankings = ReturnType<typeof rankingService>
export function rankingService(base: Database, policy?: RateCard | KeywordPolicy) {
  const orders = keywordOrderService(base, policy)
  const db = orders.db
  // Own saved views are personal settings: readers of the website may write
  // them. Row security binds every row to the signed-in person.
  const personal = <T>(actor: Principal, id: WorkspaceId, run: (tx: Tx, s: Scope) => Promise<T>) => {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return db.write(actor, async (tx) => {
      const s = await resolveScope(tx, WorkspaceId.parse(id), 'read')
      await modules.ensure(tx, s, 'keywords')
      return run(tx, s)
    })
  }
  async function quoteAll(actor: Principal, site: WorkspaceId, rows: Keyword[], depth: RankDepth) {
    const quotes = []
    for (const chunk of trackingChunks(site, rows))
      quotes.push(
        await orders.quote(actor, site, {
          kind: 'tracking',
          depth,
          fresh: true,
          targets: chunk.map((k) => ({ id: k.id, version: k.version })),
        }),
      )
    const own = quotes.filter((quote) => quote.channel === 'selfhost' && quote.externalUsd !== null)
    const budgets = own.map((quote) => quote.availability?.budget?.maximumCents)
    return MeasureQuotes.parse({
      workspaceId: site,
      keywords: rows.length,
      maximumCents: quotes.reduce((sum, quote) => sum + quote.maximumCents, 0),
      operatorCost: own.length
        ? {
            usd: decimal(own.reduce((sum, quote) => sum + units(quote.externalUsd!), 0n)),
            cents: budgets.every((c) => c !== undefined) ? budgets.reduce((s, c) => s + c, 0) : null,
          }
        : null,
      quotes,
    })
  }
  const query = <S extends z.ZodType>(
    actor: Principal,
    id: WorkspaceId,
    schema: S,
    load: (tx: Tx, s: Scope) => Promise<z.input<S> | undefined>,
  ) => moduleQuery('keywords', db, actor, WorkspaceId.parse(id), schema, load)
  const fixedCompetitors = (actor: Principal, id: WorkspaceId) =>
    query(actor, id, FixedCompetitors, async (tx, s) => ({
      workspaceId: s.site,
      items: (await rankings.fixedCompetitors(tx, s)).map((f) => ({
        host: f.host,
        label: f.label,
        createdAt: f.created_at,
      })),
      canManage: s.writable,
    }))

  return {
    ...depthQueries(query),

    summary(actor: Principal, id: WorkspaceId, input: RankingQuery) {
      const q = RankingQuery.parse(input)
      return query(actor, id, RankingSummary, async (tx, s) => {
        const raw = await rankings.summary(tx, s, q.period, q.filter)
        const weighted = weightedByVolume(raw.current.measured, raw.current.volumeKnown)
        return {
          workspaceId: s.site,
          period: q.period,
          previousPeriod: previousPeriod(q.period),
          keywords: raw.keywords,
          current: state(raw.current, weighted),
          previous: state(raw.previous, weighted),
          comparable: raw.comparable,
          sinceLast: counts(raw.since_last),
          basis: { visibility: 'ctr' as const, clickRates, pageTwo },
          lastMeasuredAt: raw.last_at,
        }
      })
    },

    timeline(actor: Principal, id: WorkspaceId, input: RankingQuery) {
      const q = RankingQuery.parse(input)
      return query(actor, id, RankingTimeline, async (tx, s) => {
        const result = await rankings.timeline(tx, s, q.period, q.filter)
        // The last point is the state on the last day, as in the summary.
        const last = result.points.at(-1)
        const weighted = last ? weightedByVolume(last.measured, last.volumeKnown) : false
        return {
          workspaceId: s.site,
          period: q.period,
          source: result.source,
          points: result.points.map(({ day, never, ...raw }) => {
            const value = state(raw, weighted)
            return {
              day,
              never,
              measured: value.measured,
              ranked: value.ranked,
              notFound: value.notFound,
              beyond: value.beyond,
              visibility: value.visibility,
              visibilityVolume: value.visibilityVolume,
              volumeKnown: value.volumeKnown,
              averagePosition: value.averagePosition,
              groups: value.groups,
              nearTop10: value.nearTop10,
              estimatedClicks: value.estimatedClicks,
            }
          }),
        }
      })
    },

    table(actor: Principal, id: WorkspaceId, input: z.input<typeof KeywordTableQuery>) {
      const q = KeywordTableQuery.parse(input)
      return query(actor, id, RankingTable, async (tx, s) => {
        const page = await rankings.table(tx, s, q)
        return {
          workspaceId: s.site,
          period: q.period,
          baseline: q.baseline,
          page: q.page,
          pageSize: q.pageSize,
          total: page.total,
          flaggedCount: page.flagged,
          items: await enrich(tx, s, q.period, page.rows),
          facets: page.facets as z.input<typeof RankingTable>['facets'],
        }
      })
    },

    movers(actor: Principal, id: WorkspaceId, input: RankingQuery) {
      const q = RankingQuery.parse(input)
      return query(actor, id, RankingMovers, async (tx, s) => {
        const [previous, start] = [
          await rankings.movers(tx, s, { ...q, baseline: 'previous' }),
          await rankings.movers(tx, s, { ...q, baseline: 'start' }),
        ]
        const rows = await enrich(tx, s, q.period, [...previous.rows, ...start.rows])
        const split = (from: number, to: number) => {
          const list = rows.slice(from, to)
          return {
            up: list.filter((r) => r.status === 'up'),
            down: list.filter((r) => r.status === 'down'),
            new: list.filter((r) => r.status === 'new'),
            lost: list.filter((r) => r.status === 'lost'),
          }
        }
        return {
          workspaceId: s.site,
          period: q.period,
          sinceLast: counts(previous.counts),
          sinceStart: counts(start.counts),
          lists: {
            previous: split(0, previous.rows.length),
            start: split(previous.rows.length, rows.length),
          },
        }
      })
    },

    history(actor: Principal, id: WorkspaceId, keyword: KeywordId, input: HistoryQuery) {
      const q = HistoryQuery.parse(input)
      const term = KeywordId.parse(keyword)
      return query(actor, id, KeywordHistory, async (tx, s) => {
        const found = await rankings.keyword(tx, s, term)
        if (!found) throw new Fault('not_found')
        const data = await rankings.history(tx, s, term, q.period)
        const points = data.points.map((p) => ({
          top10: p.top10.map(({ cut, ...hit }) => ({
            ...hit,
            position: Math.min(hit.position, 100),
            ...(cut && { cut: true as const }),
          })),
          day: rankings.isoDay(p.day),
          measuredAt: p.observed_at,
          position: p.pos,
          depth: p.depth,
          url: p.url,
          features: { ai: feature(p.ai), snippet: feature(p.snippet), local: feature(p.local) },
          results: p.results,
        }))
        const urlChanges = []
        let before: string | null | undefined
        for (const point of points) {
          if (point.position === null) continue
          if (before !== undefined && before !== point.url)
            urlChanges.push({ day: point.day, from: before, to: point.url })
          before = point.url
        }
        const urls = new Map<string, { days: number; first: string; last: string; best: number }>()
        for (const hit of data.own) {
          const day = rankings.isoDay(hit.day)
          const known = urls.get(hit.url)
          if (!known) urls.set(hit.url, { days: 1, first: day, last: day, best: hit.pos })
          else {
            known.days++
            if (day < known.first) known.first = day
            if (day > known.last) known.last = day
            known.best = Math.min(known.best, hit.pos)
          }
        }
        const fixed = new Set(data.fixed)
        return {
          workspaceId: s.site,
          // Validated against the contract when the query returns.
          keyword: found as z.input<typeof KeywordHistory>['keyword'],
          period: q.period,
          points,
          competitors: [...data.fixed, ...data.leaders].map((host) => ({
            host,
            fixed: fixed.has(host),
            points: data.series
              .filter((p) => p.host === host)
              .sort((a, b) => a.day - b.day)
              .map((p) => ({ day: rankings.isoDay(p.day), position: Math.min(p.pos, 100) })),
          })),
          urlChanges,
          urls: [...urls]
            .map(([url, v]) => ({ url, ...v, best: Math.min(v.best, 100) }))
            .sort((a, b) => b.days - a.days || a.url.localeCompare(b.url))
            .slice(0, 100),
        }
      })
    },

    competitors(actor: Principal, id: WorkspaceId, input: z.input<typeof CompetitorQuery>) {
      const q = CompetitorQuery.parse(input)
      return query(actor, id, RankingCompetitors, async (tx, s) => {
        const labels = new Map((await rankings.fixedCompetitors(tx, s)).map((f) => [f.host, f.label]))
        // The state on the last day of the period: the newest result list of
        // every keyword. Host sums hold result lists only, so counts scale to
        // all measured keywords.
        const sums = rankings.hostSums(q.filter)
          ? await rankings.competitorSums(tx, s, q.period, q.filter, q.limit)
          : undefined
        const data = sums
          ? { sample: sums.keywords, own: sums.own, top: sums.top, fixed: sums.fixed }
          : await rankings.competitors(tx, s, q.period, q.filter, q.limit)
        const listed = sums ? sums.listed : data.sample
        const cover = sums ?? (data as Awaited<ReturnType<typeof rankings.competitors>>)
        const weighted = weightedByVolume(cover.measured, cover.known)
        // Weighted: clicks by volume over the volume of the measured keywords, like the tile.
        const visible = (stat: { ctr: number; vctr: number }) =>
          weighted ? share(stat.vctr, cover.vsum) : share(stat.ctr, listed)
        const round = (value: number) =>
          sums ? (sums.listed ? Math.round((value * sums.keywords) / sums.listed) : 0) : value
        const item = (stat: (typeof data.top)[number], fixed: boolean) => ({
          host: stat.host,
          label: labels.get(stat.host) ?? null,
          fixed,
          keywords: round(stat.keywords),
          shared: round(stat.shared),
          top3: round(stat.top3),
          top10: round(stat.top10),
          averagePosition: average(stat.position_sum, stat.keywords),
          visibility: visible(stat),
        })
        const fixedHosts = new Set(data.fixed.map((f) => f.host))
        return {
          workspaceId: s.site,
          period: q.period,
          sample: data.sample,
          weighted,
          own: {
            host: rankings.ownHost(s.domain),
            keywords: round(data.own.keywords),
            top3: round(data.own.top3),
            top10: round(data.own.top10),
            averagePosition: average(data.own.position_sum, data.own.keywords),
            visibility: visible(data.own),
          },
          items: [
            ...data.fixed.map((f) => item(f, true)),
            ...data.top.filter((t) => !fixedHosts.has(t.host)).map((t) => item(t, false)),
          ],
          canManage: s.writable,
        }
      })
    },

    // Daily values of the own website, the fixed competitors and the
    // strongest other hosts over the period.
    competitorTimeline(
      actor: Principal,
      id: WorkspaceId,
      input: z.input<typeof CompetitorTimelineQuery>,
    ) {
      const q = CompetitorTimelineQuery.parse(input)
      return query(actor, id, CompetitorTimeline, async (tx, s) => {
        const own = rankings.ownHost(s.domain)
        const fixed = await rankings.fixedCompetitors(tx, s)
        const leaders = q.limit
          ? rankings.hostSums(q.filter)
            ? (await rankings.competitorSums(tx, s, q.period, q.filter, q.limit)).top
            : (await rankings.competitors(tx, s, q.period, q.filter, q.limit)).top
          : []
        const hosts = [
          ...fixed.map((f) => f.host),
          ...leaders.map((l) => l.host).filter((h) => !fixed.some((f) => f.host === h)),
        ]
        const days = await rankings.competitorDays(tx, s, q.period, q.filter, [own, ...hosts])
        const sample = new Map(days.sample.map((d) => [d.day, d]))
        // The state on the last day decides, as in the summary.
        const end = days.sample.at(-1)
        const weighted = end ? weightedByVolume(end.measured, end.known) : false
        const series = (host: string) =>
          days.hosts
            .filter((d) => d.host === host)
            .sort((a, b) => a.day - b.day)
            .map((d) => ({
              day: rankings.isoDay(d.day),
              sample: sample.get(d.day)?.listed ?? 0,
              keywords: d.keywords,
              top10: d.top10,
              averagePosition: average(d.position_sum, d.keywords),
              visibility: Math.min(
                100,
                weighted
                  ? share(d.vctr, sample.get(d.day)?.vsum ?? 0)
                  : share(d.ctr, sample.get(d.day)?.listed ?? 0),
              ),
            }))
        const labels = new Map(fixed.map((f) => [f.host, f.label]))
        return {
          workspaceId: s.site,
          period: q.period,
          source: days.source,
          weighted,
          own: { host: own, points: series(own) },
          items: hosts.map((host) => ({
            host,
            label: labels.get(host) ?? null,
            fixed: labels.has(host),
            points: series(host),
          })),
          pendingDays: days.source === 'hostSums' ? await rankings.pendingDays(tx, s, q.period) : 0,
        }
      })
    },

    // Binding quotes for measuring a selection now, one per order of at most
    // 100 keywords (the split of scheduled runs). Each quote is confirmed with
    // the keyword order confirmation.
    async measureQuotes(actor: Principal, id: WorkspaceId, input: z.input<typeof MeasureRequest>) {
      const q = MeasureRequest.parse(input)
      const site = WorkspaceId.parse(id)
      const rows = await query(actor, site, z.array(Keyword), async (tx, s) => {
        const ids =
          'ids' in q.selection ? q.selection.ids : await rankings.selection(tx, s, q.selection.query)
        return ids.length
          ? await keywords.selected(
              tx,
              s,
              ids.map((v) => KeywordId.parse(v)),
            )
          : []
      })
      return quoteAll(actor, site, rows, q.depth)
    },

    // A free price preview from the tariff, split like the orders of a
    // measurement. Needs the right to order, like a quote.
    async measurePrice(actor: Principal, id: WorkspaceId, input: z.input<typeof MeasurePriceRequest>) {
      const q = MeasurePriceRequest.parse(input)
      return query(actor, WorkspaceId.parse(id), MeasurePrice, async (tx, s) => {
        if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
        const card = orders.current(s)
        if (!card) throw new Fault('unavailable')
        let sizes: { units: number; rechecks: number }[]
        if (q.count !== undefined) {
          sizes = Array.from({ length: Math.ceil(q.count / 100) }, (_, i) => ({
            units: Math.min(100, q.count! - i * 100),
            rechecks: 0,
          }))
        } else {
          const selection = q.selection!
          const ids =
            'ids' in selection ? selection.ids : await rankings.selection(tx, s, selection.query)
          const rows = ids.length
            ? (
                await keywords.selected(
                  tx,
                  s,
                  ids.map((v) => KeywordId.parse(v)),
                )
              ).filter((k) => k.tracked)
            : []
          const known = await keywordOrders.vulnerable(
            tx,
            s.site,
            rows.map((k) => k.id),
            rateScope(card),
            card.channel,
            q.depth,
          )
          const searches = (chunk: Keyword[]) =>
            new Set(chunk.map((k) => purchaseKey(s.site, 'tracking', k))).size
          sizes = trackingChunks(s.site, rows).map((chunk) => ({
            units: searches(chunk),
            rechecks: searches(chunk.filter((k) => known.has(k.id))),
          }))
        }
        const at = (depth: RankDepth) => {
          const prices = sizes.map((n) => price(card, 'tracking', depth, n.units, true, n.rechecks))
          return {
            prices,
            maximumCents: prices.reduce((sum, p) => sum + p.maximumCents, 0),
            operatorCents:
              card.channel === 'selfhost' ? prices.reduce((sum, p) => sum + p.exposureCents, 0) : null,
          }
        }
        const { prices, maximumCents, operatorCents } = at(q.depth)
        return {
          workspaceId: s.site,
          keywords: sizes.reduce((sum, n) => sum + n.units, 0),
          orders: prices.length,
          depth: q.depth,
          channel: card.channel,
          simulated: card.simulated,
          maximumCents,
          operatorCost:
            operatorCents !== null
              ? {
                  usd: decimal(prices.reduce((sum, p) => sum + units(p.externalUsd ?? '0'), 0n)),
                  cents: operatorCents,
                }
              : null,
          rechecks: sizes.reduce((sum, n) => sum + n.rechecks, 0),
          ...(q.count !== undefined && {
            steps: rankDepths.map((depth) => {
              const step = at(depth)
              return { depth, maximumCents: step.maximumCents, operatorCents: step.operatorCents }
            }),
          }),
          validUntil: card.validUntil,
        }
      })
    },

    // A fresh binding quote for the keywords a finished order did not deliver.
    async retryQuotes(actor: Principal, id: WorkspaceId, input: z.input<typeof RetryRequest>) {
      const q = RetryRequest.parse(input)
      const site = WorkspaceId.parse(id)
      const found = await moduleCommand('keywords', db, actor, site, async (tx, s) => {
        const missing = await rankings.orderMissing(tx, s, q.orderId)
        if (!missing) throw new Fault('not_found')
        return {
          depth: missing.depth,
          rows: missing.ids.length
            ? await keywords.selected(
                tx,
                s,
                missing.ids.map((v) => KeywordId.parse(v)),
              )
            : [],
        }
      })
      return quoteAll(actor, site, found.rows, found.depth)
    },

    views(actor: Principal, id: WorkspaceId, area: ViewArea) {
      const key = ViewArea.parse(area)
      return query(actor, id, SavedViews, async (tx, s) => ({
        workspaceId: s.site,
        area: key,
        items: (await rankings.views(tx, s, key)).map(view),
      }))
    },

    async saveView(actor: Principal, id: WorkspaceId, input: z.input<typeof SaveView>) {
      const change = SaveView.parse(input)
      if (actor.kind !== 'session') throw new Fault('forbidden')
      if (Buffer.byteLength(JSON.stringify(change.state)) > 16384) throw new Fault('invalid_request')
      if ((change.id === undefined) !== (change.version === undefined))
        throw new Fault('invalid_request')
      const outcome = await personal(actor, id, (tx, s) =>
        rankings.saveView(tx, s, change).catch((error: unknown) => {
          // The name is taken (23505) or the person has 50 views of the area (CF409).
          const state = sqlState(error)
          if (state === '23505') throw new Fault('duplicate')
          if (state === 'CF409') throw new Fault('limit_reached')
          throw error
        }),
      )
      if (outcome !== 'ok') throw new Fault(outcome)
      return this.views(actor, id, change.area)
    },

    async removeView(actor: Principal, id: WorkspaceId, input: z.input<typeof RemoveView>) {
      const change = RemoveView.parse(input)
      if (actor.kind !== 'session') throw new Fault('forbidden')
      const removed = await personal(actor, id, (tx, s) =>
        rankings.removeView(tx, s, change.area, change.id),
      )
      if (!removed) throw new Fault('not_found')
      return this.views(actor, id, change.area)
    },

    fixedCompetitors,

    async addCompetitor(actor: Principal, id: WorkspaceId, input: z.input<typeof AddCompetitor>) {
      const change = AddCompetitor.parse(input)
      const host = competitorHost(change.domain)
      await moduleCommand('keywords', db, actor, WorkspaceId.parse(id), async (tx, s) => {
        if (host === rankings.ownHost(s.domain)) throw new Fault('invalid_request')
        if ((await rankings.addCompetitor(tx, s, host, change.label, competitorLimit)) === 'limit')
          throw new Fault('limit_reached')
      })
      return fixedCompetitors(actor, id)
    },

    async removeCompetitor(actor: Principal, id: WorkspaceId, input: RemoveCompetitor) {
      const host = competitorHost(RemoveCompetitor.parse(input).domain)
      await moduleCommand('keywords', db, actor, WorkspaceId.parse(id), async (tx, s) => {
        if (!(await rankings.removeCompetitor(tx, s, host))) throw new Fault('not_found')
      })
      return fixedCompetitors(actor, id)
    },

    // The filtered table as CSV, at most exportLimit rows.
    async exportCsv(actor: Principal, id: WorkspaceId, input: z.input<typeof ExportQuery>) {
      const q = ExportQuery.parse(input)
      const page = await query(
        actor,
        id,
        z.object({ rows: z.array(RankingRow), total: z.int() }),
        async (tx, s) => {
          const found = await rankings.table(tx, s, { ...q, page: 1, pageSize: exportLimit })
          if (
            found.rows.length &&
            !(await keywords.rankingExportAllowed(
              tx,
              s,
              found.rows.map((row) => row.id),
            ))
          )
            throw new Fault('forbidden')
          const items = []
          // Enrich in slices so that the Search Console lookup stays bounded.
          for (let at = 0; at < found.rows.length; at += 1000)
            items.push(...(await enrich(tx, s, q.period, found.rows.slice(at, at + 1000))))
          return { rows: items, total: found.total }
        },
      )
      const head = [
        'keyword',
        'market',
        'language',
        'device',
        'location',
        'position',
        'checked_to',
        'previous_position',
        'change',
        'status',
        'url',
        'target_page',
        'volume',
        'search_console_position',
        'ai_overview',
        'featured_snippet',
        'local_pack',
        'measured_at',
        'unconfirmed_loss_at',
      ]
      const lines = [head.join(',') + '\r\n']
      for (const r of page.rows)
        lines.push(
          [
            r.phrase,
            r.market,
            r.language,
            r.device,
            r.location,
            r.position,
            r.depth,
            r.baseline?.position ?? null,
            r.change,
            r.status,
            r.url,
            r.targetPage,
            r.volume,
            r.searchConsole ? Math.round(r.searchConsole.position * 10) / 10 : null,
            r.features.ai,
            r.features.snippet,
            r.features.local,
            r.measuredAt === null ? null : new Date(r.measuredAt).toISOString(),
            r.doubt && r.doubt.state !== 'shallow' ? new Date(r.doubt.observedAt).toISOString() : null,
          ]
            .map(csvCell)
            .join(',') + '\r\n',
        )
      return { text: lines.join(''), total: page.total, truncated: page.total > page.rows.length }
    },
  }
}
