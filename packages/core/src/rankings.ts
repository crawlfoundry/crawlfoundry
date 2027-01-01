import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { entitySorts, marketKey } from '@crawlfoundry/contracts/domain-profile'
import {
  KeywordId,
  keywordIssue,
  normalize,
  type FeatureState,
  type Keyword,
} from '@crawlfoundry/contracts/keywords'
import { MarketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  AddCompetitor,
  googleUpdateCoverage,
  updatesIn,
  CompetitorQuery,
  CompetitorTimeline,
  CompetitorTimelineQuery,
  MeasurePrice,
  MeasurePriceRequest,
  MeasureQuotes,
  MeasureRequest,
  RankFlag,
  rankingPageLimit,
  RemoveView,
  RetryRequest,
  SuggestionQuery,
  suggestionsOf,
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
  RankingSuggestions,
  RankingSummary,
  RankingTable,
  RankingTimeline,
  RemoveCompetitor,
  competitorHost,
  TimelineQuery,
  lastOf,
  weightedByVolume,
  competitorLimit,
  exportLimit,
  type RankState,
  type StatusCounts,
} from '@crawlfoundry/contracts/rankings'
import {
  domainProfile,
  keywordOrders,
  keywords,
  modules,
  purchaseCover,
  rankings,
  serpLookups,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { decimal, units } from './amount.ts'
import { trackingChunks } from './automation.ts'
import { keywordBatches } from './keyword-order-batch.ts'
import { purchaseRoom } from './keyword-discovery-quote.ts'
import { orderable, price, purchaseKey, rateScope, sumLines } from './keyword-quote.ts'
import { clickRates, depthQueries, pageTwo, serpTypes, traffic } from './rankings-depth.ts'
import { diagnosisQuery } from './ranking-diagnosis.ts'
import { lossQueries } from './ranking-losses.ts'
import { Fault, requireAccess, resolveScope } from './access.ts'
import { trashService } from './trash.ts'
import { csvCell } from './audit-export.ts'
import { keywordOrderService, type KeywordPolicy } from './keyword-orders.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import {
  rankDepths,
  type KeywordQuote,
  type RankDepth,
  type RateCard,
} from '@crawlfoundry/contracts/keyword-orders'

// Rankings read model of one website (docs/rankings-read.md). All sums,
// pages and filters are computed in the database. Provider measurements are
// visible only with the active data profile, as on the keyword pages.

// A state as if no volume was known (rankings.volumesHeld).
const withoutVolume = (raw: rankings.RawState): rankings.RawState => ({
  ...raw,
  ...{ volumeKnown: 0, volumeSum: 0, volumeCtr: 0, demand: undefined },
})
export const topTen = (groups: Pick<rankings.RawState, 'pos1' | 'pos2_3' | 'pos4_10'>) =>
  groups.pos1 + groups.pos2_3 + groups.pos4_10

// weighted: the decision of the request (weightedByVolume), the same for every day.
export function rankState(raw: rankings.RawState, weighted: boolean): RankState {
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
  const top10 = topTen(groups)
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

// Stored positions stay in the table. Period totals only include observations in the window.
async function measuredSelection(tx: Tx, s: Scope, q: RankingQuery) {
  const ids: KeywordId[] = []
  const start = Date.parse(q.period.from)
  const sorted = { ...q, baseline: 'start', sort: 'measured' } as const
  const oldest = await rankings.table(tx, s, { ...sorted, desc: false, page: 1, pageSize: 1 })
  const first = oldest.rows[0]?.observed_at
  if (first == null || first >= start) return { total: oldest.total, filter: q.filter }
  for (let page = 1; ; page++) {
    const { rows, total } = await rankings.table(tx, s, {
      ...sorted,
      desc: true,
      page,
      pageSize: rankingPageLimit,
    })
    for (const row of rows) {
      if (row.observed_at === null || row.observed_at < start) return { total, filter: { ids } }
      ids.push(KeywordId.parse(row.id))
    }
    if (ids.length >= total || !rows.length) return { total, filter: q.filter }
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
  market?: Awaited<ReturnType<typeof rankings.marketMetrics>>
  search?: Map<string, rankings.SearchConsoleRow>
  phrases?: Map<string, string>
}
function row(raw: rankings.RawRow, extra: Extras): z.input<typeof RankingRow> {
  const { volumes, volumeSources, prices, priceSources } = extra.market ?? {}
  const volumeSource = volumeSources?.get(raw.id)
  const cpcSource = priceSources?.get(raw.id)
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
    absolute: raw.absolute ?? null,
    above: raw.above ?? null,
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
    volume: volumes?.get(raw.id) ?? raw.volume,
    ...(volumeSource && { volumeSource }),
    cpc: prices?.get(raw.id) ?? null,
    ...(cpcSource && { cpcSource }),
    traffic: traffic(volumes?.get(raw.id) ?? raw.volume, raw.pos, raw.observed_at !== null),
    serp: serpTypes(raw.serp),
    searchConsole: (normalized && extra.search?.get(normalized)) || null,
    sparkline: extra.sparklines?.get(raw.id) ?? [],
  } as z.input<typeof RankingRow>
}

// Volume, Search Console and sparkline points for one page of rows.
async function enrich(tx: Tx, s: Scope, period: RankingQuery['period'], raws: rankings.RawRow[]) {
  const ids = raws.map((r) => r.id)
  const sparklines = await rankings.sparklines(tx, s, period, ids)
  const market = await rankings.marketMetrics(tx, s, ids)
  const phrases = await rankings.phrases(tx, s, ids)
  const search = await rankings.searchConsole(tx, s, [...new Set(phrases.values())])
  return raws.map((raw) => row(raw, { sparklines, market, phrases, search }))
}

// What a purchase of that many cents would meet now: the money limits of the person and, where
// the balance pays, the balance. A preview only, the admission checks both again.
async function coverOf(tx: Tx, s: Scope, card: RateCard, cents: number) {
  const { budget, limit: cap, blocked: full } = await purchaseRoom(tx, s, cents)
  const wallet = card.channel !== 'selfhost' && !card.connectTest
  const covered = !wallet || (await purchaseCover(tx, s, cents)).coveredCents >= cents
  // Null for people without billing access.
  const balance = card.connectTest ? null : await serpLookups.spendable(tx, s)
  const rests = [wallet ? balance : null, budget.remainingCents].filter((rest) => rest !== null)
  return {
    availableCents: balance === null || !rests.length ? null : Math.min(...rests),
    limit: cap,
    blocked: full ? ('limit' as const) : covered ? null : ('balance' as const),
  }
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

export { trackKeywords } from './ranking-track.ts'
export type Rankings = ReturnType<typeof rankingService>
export function rankingService(base: Database, policy?: RateCard | KeywordPolicy) {
  const orders = keywordOrderService(base, policy)
  const db = orders.db
  // Own saved views are personal settings: readers of the website may write
  // them. Row security binds every row to the signed-in person, or to the one behind a connection.
  const personal = <T>(actor: Principal, id: WorkspaceId, run: (tx: Tx, s: Scope) => Promise<T>) => {
    if (actor.kind !== 'session') requireAccess(actor)
    return db.write(actor, async (tx) => {
      const s = await resolveScope(tx, WorkspaceId.parse(id), 'read')
      await modules.ensure(tx, s, 'keywords')
      return run(tx, s)
    })
  }
  const batches = keywordBatches(orders)
  // As many quotes as one person may hold open (30), in batches of ten.
  async function quoteAll(actor: Principal, site: WorkspaceId, ids: string[], depth: RankDepth) {
    const quotes: KeywordQuote[] = []
    let rest = ids.map((id) => KeywordId.parse(id))
    let [pending, unsuited] = [0, 0]
    for (let batch = 0; batch < 3 && rest.length; batch++) {
      const part = await batches
        .quote(actor, site, {
          ...{ kind: 'tracking', depth, fresh: true },
          selection: { kind: 'ids', ids: rest },
        })
        .catch((error: unknown) => {
          // What fits stays usable.
          if (quotes.length && error instanceof Fault && error.code === 'limit_reached') return
          throw error
        })
      if (!part) break
      quotes.push(...part.quotes)
      const quoted = new Set(part.quotes.flatMap((quote) => quote.items.map((item) => item.id)))
      rest = rest.filter((id) => !quoted.has(id))
      pending = part.pending + part.reused
      unsuited = part.unsuited
      if (!part.left) break
    }
    const left = rest.length - pending - unsuited
    const own = quotes.filter((quote) => quote.channel === 'selfhost' && quote.externalUsd !== null)
    const budgets = own.map((quote) => quote.availability?.budget?.maximumCents)
    return MeasureQuotes.parse({
      workspaceId: site,
      keywords: quotes.reduce((sum, quote) => sum + quote.items.length, 0),
      maximumCents: quotes.reduce((sum, quote) => sum + quote.maximumCents, 0),
      operatorCost: own.length
        ? {
            usd: decimal(own.reduce((sum, quote) => sum + units(quote.externalUsd!), 0n)),
            cents: budgets.every((c) => c !== undefined) ? budgets.reduce((s, c) => s + c, 0) : null,
          }
        : null,
      ...{ pending, unsuited, left, quotes },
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
    diagnosis: diagnosisQuery(db, query),
    ...lossQueries(db, query, enrich),

    // Whether this reader gets no figure that counts with a search volume.
    volumesHeld(actor: Principal, id: WorkspaceId) {
      return query(actor, id, z.boolean(), (tx, s) => rankings.volumesHeld(tx, s))
    },

    summary(actor: Principal, id: WorkspaceId, input: RankingQuery, inPeriod = false) {
      const q = RankingQuery.parse(input)
      return query(actor, id, RankingSummary, async (tx, s) => {
        const selection = inPeriod ? await measuredSelection(tx, s, q) : null
        const filter = selection?.filter ?? q.filter
        const raw = await rankings.summary(tx, s, q.period, filter)
        const held = await rankings.volumesHeld(tx, s)
        const weighted = !held && weightedByVolume(raw.current.measured, raw.current.volumeKnown)
        const state = (value: rankings.RawState) =>
          rankState(held ? withoutVolume(value) : value, weighted)
        const before = previousPeriod(q.period)
        const ends = raw.previous.measured
          ? { day: before.to, before: raw.previous, now: raw.compared }
          : raw.current.measured
            ? await rankings.sinceFirst(tx, s, q.period, filter)
            : null
        return {
          workspaceId: s.site,
          period: q.period,
          previousPeriod: before,
          keywords: selection?.total ?? raw.keywords,
          current: state(raw.current),
          previous: state(raw.previous),
          comparable: raw.comparable,
          comparison: ends && {
            day: ends.day,
            keywords: ends.before.measured,
            before: state(ends.before),
            now: state(ends.now),
          },
          sinceLast: counts(raw.since_last),
          comparedAt: raw.compared_at,
          sinceStart: counts(raw.since_start),
          ...(inPeriod && { firstRanked: raw.first_ranked }),
          basis: { visibility: 'ctr' as const, clickRates, pageTwo },
          lastMeasuredAt: raw.last_at,
        }
      })
    },

    timeline(actor: Principal, id: WorkspaceId, input: TimelineQuery) {
      const q = TimelineQuery.parse(input)
      return query(actor, id, RankingTimeline, async (tx, s) => {
        const result = await rankings.timeline(tx, s, q.period, q.filter)
        // The last point is the state on the last day, as in the summary.
        const held = await rankings.volumesHeld(tx, s)
        const reference =
          !held && q.weightAt && q.weightAt !== q.period.to
            ? await rankings.timeline(tx, s, { from: q.weightAt, to: q.weightAt }, q.filter)
            : result
        const last = reference.points.at(-1)
        const weighted = last && !held ? weightedByVolume(last.measured, last.volumeKnown) : false
        const days = q.measured ? result.points.filter(({ carried }) => !carried) : result.points
        return {
          workspaceId: s.site,
          period: q.period,
          ...{ googleUpdates: updatesIn(q.period), googleUpdateCoverage },
          source: result.source,
          points: lastOf(days, q.interval).map(({ day, never, ...raw }) => {
            const value = rankState(held ? withoutVolume(raw) : raw, weighted)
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

    // One keyword as a row of the table.
    async keyword(
      actor: Principal,
      id: WorkspaceId,
      keyword: KeywordId,
      input: Pick<z.input<typeof KeywordTableQuery>, 'period' | 'baseline'>,
    ) {
      const table = await this.table(actor, id, { ...input, filter: { ids: [keyword] } })
      const [found] = table.items
      if (!found) throw new Fault('not_found')
      return found
    },

    movers(actor: Principal, id: WorkspaceId, input: RankingQuery, inPeriod = false) {
      const q = RankingQuery.parse(input)
      return query(actor, id, RankingMovers, async (tx, s) => {
        if (inPeriod) q.filter = (await measuredSelection(tx, s, q)).filter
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
          ...(p.source !== 'provider' && { readingId: `${term}:${p.observed_at}` }),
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
          ...{ googleUpdates: updatesIn(q.period), googleUpdateCoverage },
          points: lastOf(points, q.interval),
          competitors: [...data.fixed, ...data.leaders].map((host) => ({
            host,
            fixed: fixed.has(host),
            points: lastOf(
              data.series
                .filter((p) => p.host === host)
                .sort((a, b) => a.day - b.day)
                .map((p) => ({ day: rankings.isoDay(p.day), position: Math.min(p.pos, 100) })),
              q.interval,
            ),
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
        const held = await rankings.volumesHeld(tx, s)
        const weighted = !held && weightedByVolume(cover.measured, cover.known)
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
          pendingDays: sums?.pending ?? 0,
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
        const held = await rankings.volumesHeld(tx, s)
        const weighted = end && !held ? weightedByVolume(end.measured, end.known) : false
        const series = (host: string) =>
          lastOf(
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
              })),
            q.interval,
          )
        const labels = new Map(fixed.map((f) => [f.host, f.label]))
        return {
          workspaceId: s.site,
          period: q.period,
          ...{ googleUpdates: updatesIn(q.period), googleUpdateCoverage },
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

    // Keywords from the saved domain profile that the website could observe.
    suggestions(actor: Principal, id: WorkspaceId, input: z.input<typeof SuggestionQuery>) {
      const { markets, limit } = SuggestionQuery.parse(input)
      return query(actor, id, RankingSuggestions, async (tx, s) => {
        const domain = MarketDomain.parse(s.domain)
        const { rows } = await domainProfile.entityPage(tx, s, {
          ...{ domain, kind: 'keyword', scope: null, search: null, state: 'current', field: null },
          market: marketKey({ ...markets[0]!, device: 'desktop', location: null }),
          ...{ path: entitySorts.keyword.traffic, descending: true, size: limit, skip: 0 },
        })
        const found = suggestionsOf(rows)
        const tracked: Set<string>[] = []
        for (const market of found.length ? markets : [])
          tracked.push(
            new Set(
              (
                await keywords.existing(
                  tx,
                  s,
                  market,
                  found.map((f) => f.phrase),
                )
              )
                .filter((k) => k.tracked)
                .map((k) => normalize(k.phrase)),
            ),
          )
        const items = found.map((f) => ({ ...f, tracked: tracked.every((set) => set.has(f.key)) }))
        return {
          workspaceId: s.site,
          domain,
          asOf: rows.reduce((day, row) => (row.last_seen > day ? row.last_seen : day), '') || null,
          items: [...items.filter((i) => !i.tracked), ...items.filter((i) => i.tracked)],
        }
      })
    },

    // Binding quotes for measuring a selection now, one per order of at most 100
    // keywords. confirmMeasurement accepts all of them at once.
    async measureQuotes(actor: Principal, id: WorkspaceId, input: z.input<typeof MeasureRequest>) {
      const q = MeasureRequest.parse(input)
      const site = WorkspaceId.parse(id)
      const { selection } = q
      const ids =
        'ids' in selection
          ? selection.ids
          : await query(actor, site, z.array(z.string()), (tx, s) =>
              rankings.selection(tx, s, selection.query),
            )
      return quoteAll(actor, site, ids, q.depth)
    },

    confirmMeasurement: batches.admit,

    // A free price preview from the tariff, split like the orders of a
    // measurement. Needs the right to order, like a quote.
    async measurePrice(actor: Principal, id: WorkspaceId, input: z.input<typeof MeasurePriceRequest>) {
      const q = MeasurePriceRequest.parse(input)
      return query(actor, WorkspaceId.parse(id), MeasurePrice, async (tx, s) => {
        if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
        const card = orders.current(s)
        if (!card) throw new Fault('not_configured')
        let sizes: { units: number; rechecks: number }[]
        let unsuited = 0
        if (q.count !== undefined) {
          if (q.candidates) {
            const found = await keywords.bulkSelect(tx, s, q.candidates)
            if (found.status === 'limit_reached') throw new Fault('limit_reached')
            const selection = q.candidates
            if (selection.kind === 'ids' && found.rows.length !== selection.ids.length)
              throw new Fault('not_found')
            if (
              found.rows.length !== q.count ||
              (selection.kind === 'filter' && (selection.expectedCount ?? q.count) !== q.count)
            )
              throw new Fault('conflict')
            unsuited = found.rows.filter((row) => keywordIssue(row.phrase, 'tracking')).length
          }
          const count = q.count - unsuited
          sizes = Array.from({ length: Math.ceil(count / 100) }, (_, i) => ({
            units: Math.min(100, count - i * 100),
            rechecks: 0,
          }))
        } else {
          const selection = q.selection!
          const ids =
            'ids' in selection ? selection.ids : await rankings.selection(tx, s, selection.query)
          const saved = ids.length
            ? await keywords.selected(
                tx,
                s,
                ids.map((v) => KeywordId.parse(v)),
              )
            : []
          const rows = saved.filter((k) => orderable('tracking', q.depth, k))
          unsuited = saved.filter((k) => keywordIssue(k.phrase, 'tracking')).length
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
          ...(unsuited > 0 && { unsuited }),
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
          // Only a signed-in person reads limits and balance here, programs use rankings.preview.
          ...(q.count !== undefined &&
            prices.length > 0 &&
            actor.kind === 'session' && {
              offer: {
                lines: sumLines(prices.map((p) => p.lines ?? [])),
                eurPerUsd: card.channel === 'selfhost' ? card.eurPerUsd : null,
                ...(await coverOf(tx, s, card, operatorCents ?? maximumCents)),
              },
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
        return missing
      })
      return quoteAll(actor, site, found.ids, found.depth)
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
      const { area, id: item } = RemoveView.parse(input)
      const writable = await personal(actor, id, async (tx, s) => {
        if (!(await rankings.views(tx, s, area)).some((v) => v.id === item)) throw new Fault('not_found')
        // Readers have no trash, their own view goes at once.
        if (!s.writable) await rankings.removeView(tx, s, area, item)
        return s.writable
      })
      if (writable) await trashService(db).put(actor, id, { kind: 'rankings.view', items: [item] })
      return this.views(actor, id, area)
    },

    fixedCompetitors,

    async addCompetitor(actor: Principal, id: WorkspaceId, input: z.input<typeof AddCompetitor>) {
      const change = AddCompetitor.parse(input)
      const host = competitorHost(change.domain)
      await moduleCommand('keywords', db, actor, WorkspaceId.parse(id), async (tx, s) => {
        const own = rankings.ownHost(s.domain)
        if (host === own || host.endsWith('.' + own)) throw new Fault('invalid_request')
        const done = await rankings.addCompetitor(tx, s, host, change.label, competitorLimit)
        if (done === 'limit') throw new Fault('limit_reached')
        if (done === 'conflict') throw new Fault('conflict', { reason: 'changed_since' })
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

    // A thousand rows of the filtered table for a file (ranking-exports.ts).
    exportPage(actor: Principal, id: WorkspaceId, input: ExportQuery, page: number) {
      const shape = z.object({ rows: z.array(RankingRow), more: z.boolean() })
      return query(actor, id, shape, async (tx, s) => {
        const found = await rankings.table(tx, s, { ...input, page, pageSize: 1000 })
        const ids = found.rows.map((row) => row.id)
        if (ids.length && !(await keywords.rankingExportAllowed(tx, s, ids)))
          throw new Fault('forbidden')
        const rows = await enrich(tx, s, input.period, found.rows)
        return { rows, more: page * 1000 < found.total }
      })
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
