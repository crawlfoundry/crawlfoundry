import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DomainData, DomainDataQuery, DomainPart } from '@crawlfoundry/contracts/data-suppliers'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { profileBodies, readFigures } from '@crawlfoundry/contracts/competitor-figures'
import {
  DomainChangeQuery,
  DomainChances,
  DomainChanceQuery,
  DomainChanges,
  DomainHistoryAnswer,
  DomainHistoryQuery,
  DomainKeywordCourse,
  DomainKeywordCourseQuery,
  DomainKeywordQuery,
  DomainKeywords,
  DomainKeywordSave,
  DomainList,
  DomainListQuery,
  DomainMarket,
  DomainOverviewAnswer,
  DomainPageQuery,
  DomainPages,
  DomainPeriodQuery,
  DomainQuery,
  DomainRankings,
  domainChances,
  keywordChanges,
  keywordMatches,
  keywordRow,
  onPath,
  type CompareGap,
  type DomainKeywordFilter,
} from '@crawlfoundry/contracts/domain-insights'
import { marketKey } from '@crawlfoundry/contracts/domain-profile'
import {
  fieldOf,
  rivalCandidates,
  standing,
  type FieldEntry,
} from '@crawlfoundry/contracts/domain-field'
import {
  authorityGap,
  bands,
  regularBlocks,
  blocks,
  brandSplit,
  buckets,
  concentration,
  domainTraffic,
  dailyMoves,
  difficultyBounds,
  difficultyLabels,
  gapKeywords,
  historySeries,
  intentSplit,
  kpis,
  linkDayRows,
  linkHistoryRows,
  moduleDate,
  movements,
  pageList,
  pageMoves,
  paidKeywords,
  rankedRows,
  readDocs,
  serpCounts,
  suppliedMonths,
  trafficAtRisk,
  volumeBounds,
  volumeLabels,
  withinDays,
  withinMonths,
  withTrends,
  yearOverYear,
  zoneTotals,
  type Docs,
  type Ranked,
} from '@crawlfoundry/contracts/domain-view'
import { Market } from '@crawlfoundry/contracts/keywords'
import { cut, sortBy, type InsightPart } from '@crawlfoundry/contracts/market-insights'
import {
  DomainSnapshot,
  sameSnapshotScope,
  type SnapshotInfo,
} from '@crawlfoundry/contracts/market-snapshots'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { periodWindow } from '@crawlfoundry/contracts/monitoring'
import {
  agentContext,
  domainProfile,
  marketAccess,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { readComparison, readTrends } from './domain-profile.ts'
import { adoptKeywords } from './keyword-adoption.ts'
import { listPair } from './list-pairs.ts'
import { moduleQuery } from './modules.ts'
import { release, type Reading } from './saved-lists.ts'

// The views of a domain as short answers (docs/domain-profile.md). Everything comes from the
// saved lists of the customer and the calculations the overview in the browser uses too.
// Nothing here buys. Link figures appear only where the website has backlinks.

export const dayMs = 86400000
export const today = () => new Date().toISOString().slice(0, 10)
export const defaultPeriod = (): Window => ({
  from: periodWindow(90, Date.now()).current.from,
  to: today(),
})
export const daysOf = ({ from, to }: Window) =>
  Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / dayMs))
// The market of the website unless the caller names another one.
export async function marketOf(tx: Tx, s: Scope, wanted: Market | undefined): Promise<Market> {
  if (wanted) return wanted
  const { market, language } = await marketAccess.siteMarket(tx, s)
  return { market, language, device: 'desktop', engine: 'google', location: null }
}

export function savedDomain(rows: Parameters<typeof readDocs>[0], domain: string, market: Market) {
  const docs = readDocs(rows, domain, market)
  const ranked = rankedRows(docs.ranked)
  return { docs, ranked, pages: pageList(docs, ranked) }
}
const kinds = ['domainReport', 'domainSnapshot', 'linkReport']
async function view(tx: Tx, s: Reading, query: { domain: string; market?: Market | undefined }) {
  const market = await marketOf(tx, s, query.market)
  const rows = await release(
    tx,
    s,
    await domainProfile.documents(tx, s, [query.domain], kinds, today(), 1),
  )
  return {
    market,
    ...savedDomain(rows, query.domain, market),
    head: { workspaceId: s.site, domain: query.domain, market: marketKey(market) },
  }
}
// The newest day of each wanted part, and the parts that nobody fetched yet.
function covered(docs: Docs, wanted: readonly InsightPart[]) {
  const newest = (part: InsightPart) =>
    (part === 'gaps'
      ? [...docs.gaps.values()].map((doc) => doc.date)
      : blocks[part].flatMap((module) => moduleDate(docs, module) ?? [])
    )
      .sort()
      .at(-1)
  const parts = wanted.flatMap((part) => {
    const day = newest(part)
    return day ? [{ part, day }] : []
  })
  return { parts, missing: wanted.filter((part) => !parts.some((saved) => saved.part === part)) }
}
const intentsOf = (rows: Ranked[]) =>
  intentSplit(rows)
    .rows.filter((row) => row.keywords > 0)
    .map(({ intent, keywords, share }) => ({ intent, keywords, share }))
const rivalsOf = (docs: Docs, domain: string) =>
  rivalCandidates(docs, domain).map((row) => ({
    domain: row.domain,
    shared: row.intersections ?? null,
    averagePosition: row.averagePosition ?? null,
    keywords: row.full?.organic?.keywords ?? null,
    traffic: row.full?.organic?.traffic ?? null,
  }))
const histogram = (values: (number | null)[], bounds: readonly number[], labels: readonly string[]) => {
  const counts = buckets(
    values.filter((value) => value !== null),
    bounds,
  )
  return labels.map((label, i) => ({ label, keywords: counts[i] ?? 0 }))
}
const authority = (rank: number | undefined) => (rank === undefined ? null : Math.round(rank / 10))

// One saved list of ranking keywords with all the pages that were read of it.
type Stand = {
  day: string
  scope: SnapshotInfo
  rows: Ranked[]
  total: number | null
  whole: boolean
  remaining: number
}
export async function stands(tx: Tx, s: Reading, domain: string, key: string, to: string, per: number) {
  const lists = new Map<string, Stand & { stored: number }>()
  const saved = await domainProfile.documents(tx, s, [domain], ['domainSnapshot'], to, per, {
    depth: 10,
  })
  for (const row of await release(tx, s, saved)) {
    const body = DomainSnapshot.safeParse(row.body).data
    if (!body || marketKey(body.market) !== key) continue
    if (body.delivery === 'purchase' && body.source === 'Paid keywords') continue
    const held: Stand & { stored: number } = lists.get(row.list) ?? {
      day: row.day,
      scope: body,
      remaining: row.parts,
      rows: [],
      total: row.total,
      stored: row.stored,
      whole: row.whole && (row.total === null || row.stored >= row.total),
    }
    if (!sameSnapshotScope(held.scope, body)) held.whole = false
    held.remaining--
    held.rows.push(...rankedRows(body))
    lists.set(row.list, held)
  }
  for (const list of lists.values())
    list.whole &&= list.remaining === 0 && list.rows.length >= list.stored
  return [...lists.values()].sort((a, b) => b.day.localeCompare(a.day))
}
const described = (stand: Stand | undefined) =>
  stand ? { day: stand.day, rows: stand.rows.length, total: stand.total, whole: stand.whole } : null
const unproven = (earlier: Stand | undefined, later: Stand | undefined): CompareGap | null =>
  !earlier || !later
    ? 'no_earlier'
    : !later.whole
      ? 'later_partial'
      : !earlier.whole
        ? 'earlier_partial'
        : null

type Found = Ranked & { rival?: string | undefined }
const sortKeys = {
  phrase: (row: Ranked) => row.phrase,
  position: (row: Ranked) => row.position,
  volume: (row: Ranked) => row.volume,
  traffic: (row: Ranked) => row.traffic,
  difficulty: (row: Ranked) => row.difficulty,
  change: (row: Ranked) => row.change?.by ?? null,
}
// The keywords a filter selects, and the lists they come from.
async function selected(
  tx: Tx,
  s: Reading,
  domain: string,
  market: Market,
  filter: DomainKeywordFilter,
) {
  const matches = keywordMatches(filter, domain)
  if (filter.kind !== 'organic') {
    const { docs } = await view(tx, s, { domain, market })
    const gaps = gapKeywords(docs, filter.rival ? [filter.rival] : [...docs.gaps.keys()])
    const rows: Found[] = filter.kind === 'paid' ? paidKeywords(docs, domain) : gaps.best
    const days = filter.kind === 'paid' ? [docs.paid?.date] : [...docs.gaps.values()].map((d) => d.date)
    return {
      rows: rows.filter(matches),
      day:
        days
          .filter((day) => day !== undefined)
          .sort()
          .at(-1) ?? null,
      stand: null,
      earlier: null,
      unknown: null,
    }
  }
  const [latest, ...older] = await stands(tx, s, domain, marketKey(market), today(), 24)
  const before =
    latest && older.find((list) => list.day < latest.day && sameSnapshotScope(list.scope, latest.scope))
  const unknown = unproven(before, latest)
  const now = new Set(latest?.rows.map((row) => row.phrase.toLowerCase()))
  const rows: Found[] =
    filter.state !== 'lost'
      ? (latest?.rows ?? [])
      : unknown || !before
        ? []
        : before.rows.filter((row) => !now.has(row.phrase.toLowerCase()))
  return {
    rows: rows.filter(matches),
    day: latest?.day ?? null,
    stand: described(latest),
    earlier: described(before),
    unknown,
  }
}

const Selection = z.strictObject({ market: Market, phrases: z.array(z.string()) })

export function domainInsightService(db: Database, { file = false } = {}) {
  const read = <S extends z.ZodType>(
    actor: Principal,
    id: WorkspaceId,
    schema: S,
    load: (tx: Tx, s: Reading) => Promise<z.input<S> | undefined>,
  ) =>
    moduleQuery('keywords', db, actor, WorkspaceId.parse(id), schema, (tx, s) =>
      load(tx, { ...s, file: file && actor.kind }),
    )
  function suppliedData(actor: Principal, id: WorkspaceId, raw: unknown) {
    const query = DomainDataQuery.parse(raw)
    return read(actor, id, DomainData, async (tx, s) => {
      const rows = await domainProfile.supplied.readings(tx, s, query)
      const history = rows.get('history')
      const months = z.array(
        z.object({
          month: z.iso.date(),
          traffic: z.int().nonnegative(),
          keywords: z.int().nonnegative(),
        }),
      )
      return DomainData.parse({
        ...query,
        supplier: 'seranking',
        overview: rows.get('overview') ?? null,
        competitors: rows.get('competitors') ?? null,
        keywords: rows.get('keywords') ?? null,
        history: history ? { ...history, value: suppliedMonths(months.parse(history.value)) } : null,
        missing: Object.fromEntries(
          DomainPart.options.filter((part) => !rows.has(part)).map((part) => [part, 'unavailable']),
        ),
      })
    })
  }
  return {
    // For programs. withheld: parts that exist but stay in the app.
    async suppliedShared(actor: Principal, id: WorkspaceId, raw: unknown) {
      if (file) throw new Fault('forbidden')
      const query = DomainDataQuery.parse(raw)
      const data = await suppliedData(actor, id, query)
      const withheld = await read(actor, id, z.array(DomainPart), (tx, s) =>
        agentContext
          .withheldParts(tx, s, 'domainSnapshot', query)
          .then((parts) => z.array(DomainPart).parse(parts)),
      )
      return { data, withheld }
    },
    supplied(actor: Principal, id: WorkspaceId, raw: unknown) {
      if (actor.kind !== 'session' || file) throw new Fault('forbidden')
      return suppliedData(actor, id, raw)
    },
    // The own domain and every domain this website has lists of, the newest first.
    list(actor: Principal, id: WorkspaceId, input: DomainListQuery) {
      const query = DomainListQuery.parse(input)
      return read(actor, id, DomainList, async (tx, s) => {
        const own = marketDomain(s.domain)
        const domains = new Map<string, { day: string; markets: Set<string>; parts: Set<string> }>()
        for (const row of await domainProfile.observations(tx, s, null, 2000)) {
          if (row.erased || (query.search && !row.domain.includes(query.search.toLowerCase()))) continue
          const held = domains.get(row.domain) ?? { day: '', markets: new Set(), parts: new Set() }
          if (row.observed_day > held.day) held.day = row.observed_day
          if (row.market_key !== 'global') held.markets.add(row.market_key)
          held.parts.add(row.module)
          domains.set(row.domain, held)
        }
        const rows = [...domains]
          .map(([domain, { day, markets, parts }]) => ({
            domain,
            own: domain === own,
            day,
            markets: [...markets].sort().slice(0, 50),
            parts: [...parts].sort(),
          }))
          .sort((a, b) => b.day.localeCompare(a.day) || a.domain.localeCompare(b.domain))
        return { workspaceId: s.site, ...cut(rows, query) }
      })
    },
    overview(actor: Principal, id: WorkspaceId, input: DomainPeriodQuery) {
      const query = DomainPeriodQuery.parse(input)
      return read(actor, id, DomainOverviewAnswer, async (tx, s) => {
        const { docs, ranked, pages, market, head } = await view(tx, s, query)
        const period = query.period ?? defaultPeriod()
        const { trends } = await readTrends(tx, s, {
          domain: query.domain,
          market,
          ...period,
          figures: ['traffic', 'keywords', 'trafficValue', 'authority', 'domains', 'backlinks'],
        })
        const figures = withTrends(
          kpis(docs, daysOf(period), period.from),
          new Map(trends.map((trend) => [trend.figure, trend])),
        )
        return {
          ...head,
          period,
          ...covered(docs, [...regularBlocks, 'daily']),
          figures: figures.map(({ key, value, delta, series, grain, coarse }) => ({
            key,
            value,
            change: delta,
            from: series[0]?.day ?? null,
            to: series.at(-1)?.day ?? null,
            grain,
            coarse,
          })),
          bands: bands(docs, ranked, 'keywords') ?? null,
          movements: movements(docs, ranked) ?? null,
          intents: intentsOf(ranked),
          keywords: sortBy(ranked, sortKeys.traffic, true).slice(0, 10).map(keywordRow),
          pages: pages.slice(0, 10),
          rivals: rivalsOf(docs, query.domain).slice(0, 10),
        }
      })
    },
    opportunities(actor: Principal, id: WorkspaceId, input: DomainChanceQuery) {
      const query = DomainChanceQuery.parse(input)
      return read(actor, id, DomainChances, async (tx, s) => {
        const { docs, ranked, head } = await view(tx, s, query)
        const risk = trafficAtRisk(ranked)
        const brand = brandSplit(ranked)
        const { rows, ...page } = cut(domainChances(ranked, query.domain, query), query)
        return {
          ...head,
          ...covered(docs, ['rankings']),
          zones: zoneTotals(ranked),
          risk: {
            traffic: risk.total,
            lost: risk.lost,
            share: risk.share,
            keywords: risk.keywords,
            types: risk.byType.map(({ type, keywords, lost }) => ({ type, keywords, lost })),
          },
          brand: { keywords: brand.brand.keywords, share: brand.share },
          authorityGap: authorityGap(ranked)?.average ?? null,
          ...page,
          rows: rows.map((row) => ({ ...keywordRow(row), gain: row.gain, authorityGap: row.gap })),
        }
      })
    },
    rankings(actor: Principal, id: WorkspaceId, input: DomainQuery) {
      const query = DomainQuery.parse(input)
      return read(actor, id, DomainRankings, async (tx, s) => {
        const { docs, ranked, pages, head } = await view(tx, s, query)
        const spread = concentration(pages, domainTraffic(docs))
        return {
          ...head,
          ...covered(docs, ['figures', 'rankings', 'pages']),
          bands: {
            keywords: bands(docs, ranked, 'keywords') ?? null,
            volume: bands(docs, ranked, 'volume') ?? null,
            traffic: bands(docs, ranked, 'traffic') ?? null,
          },
          movements: movements(docs, ranked) ?? null,
          difficulty: histogram(
            ranked.map((row) => row.difficulty),
            difficultyBounds,
            difficultyLabels,
          ),
          volume: histogram(
            ranked.map((row) => row.volume),
            volumeBounds,
            volumeLabels,
          ),
          intents: intentsOf(ranked),
          serp: serpCounts(ranked),
          concentration: spread
            ? { top1: spread.share(1), top3: spread.share(3), top10: spread.share(10) }
            : null,
          pages: pageMoves(pages).slice(0, 10),
        }
      })
    },
    market(actor: Principal, id: WorkspaceId, input: DomainQuery) {
      const query = DomainQuery.parse(input)
      return read(actor, id, DomainMarket, async (tx, s) => {
        const { docs, market, head } = await view(tx, s, query)
        const { source, domains } = await readComparison(tx, s, {
          domain: query.domain,
          market,
          size: 7,
        })
        const compared = domains.map((row) => row.domain)
        const saved = await domainProfile.documents(
          tx,
          s,
          compared,
          ['domainReport', 'linkReport'],
          today(),
          1,
        )
        const field = fieldOf(
          query.domain,
          docs,
          compared,
          new Map(
            compared.map((host) => [host, readFigures(profileBodies(saved, host, market), false)]),
          ),
        )
        const place = (pick: (entry: FieldEntry) => number | null) => {
          const { own, median, rank, of } = standing(field, pick)
          return { own, median, rank, of }
        }
        return {
          ...head,
          ...covered(docs, ['figures', 'rivals', 'links', 'gaps']),
          source,
          field,
          standing: {
            keywords: place((entry) => entry.keywords),
            traffic: place((entry) => entry.traffic),
            authority: place((entry) => entry.authority),
            domains: place((entry) => entry.domains),
          },
          gaps: [...docs.gaps].map(([domain, doc]) => ({
            domain,
            keywords: doc.report.rows.length,
            day: doc.date,
          })),
          rivals: rivalsOf(docs, query.domain).slice(0, 50),
        }
      })
    },
    history(actor: Principal, id: WorkspaceId, input: DomainHistoryQuery) {
      const query = DomainHistoryQuery.parse(input)
      return read(actor, id, DomainHistoryAnswer, async (tx, s) => {
        const { docs, head } = await view(tx, s, query)
        const period = query.period ?? defaultPeriod()
        const moves = dailyMoves(docs, period)
        const links =
          query.interval === 'day'
            ? withinDays(linkDayRows(docs), period)
            : withinMonths(linkHistoryRows(docs), (row) => row.date, period)
        return {
          ...head,
          period,
          interval: query.interval,
          ...covered(docs, ['figures', 'links', 'daily']),
          search: historySeries(docs, period).map((point) => ({
            day: point.day,
            traffic: point.traffic,
            keywords: point.keywords,
            valueUsd: point.valueUsd,
            top3: point.top3,
            top10: point.top10,
            gained: point.gained,
            lost: point.lost,
            paidTraffic: point.paidTraffic,
            paidKeywords: point.paidKeywords,
          })),
          links: links.map((row) => ({
            day: row.date,
            domains: row.domains ?? null,
            links: row.links,
            authority: authority(row.rank),
          })),
          moves: moves.rows.length
            ? {
                unit: moves.byDomain ? ('domains' as const) : ('links' as const),
                gained: moves.gained,
                lost: moves.lost,
              }
            : null,
          yearOverYear: yearOverYear(docs).map(({ day, now, before }) => ({ month: day, now, before })),
        }
      })
    },
    keywords(actor: Principal, id: WorkspaceId, input: DomainKeywordQuery) {
      const {
        domain,
        market: wanted,
        limit,
        cursor,
        sort,
        direction,
        ...filter
      } = DomainKeywordQuery.parse(input)
      return read(actor, id, DomainKeywords, async (tx, s) => {
        const market = await marketOf(tx, s, wanted)
        const { rows, ...about } = await selected(tx, s, domain, market, filter)
        const descending =
          (direction ?? (sort === 'position' || sort === 'phrase' ? 'asc' : 'desc')) === 'desc'
        const page = cut(sortBy(rows, sortKeys[sort], descending), { limit, cursor })
        return {
          workspaceId: s.site,
          domain,
          market: marketKey(market),
          ...about,
          ...page,
          rows: page.rows.map((row) => ({
            ...keywordRow(row),
            ...(row.rival !== undefined && { rival: row.rival }),
          })),
        }
      })
    },
    // One keyword on every saved list of the period, the oldest first.
    keywordCourse(actor: Principal, id: WorkspaceId, input: DomainKeywordCourseQuery) {
      const query = DomainKeywordCourseQuery.parse(input)
      return read(actor, id, DomainKeywordCourse, async (tx, s) => {
        const market = marketKey(await marketOf(tx, s, query.market))
        const period = query.period ?? defaultPeriod()
        const wanted = query.phrase.toLowerCase()
        const lists = await stands(tx, s, query.domain, market, period.to, 24)
        return {
          workspaceId: s.site,
          domain: query.domain,
          market,
          phrase: query.phrase,
          period,
          points: lists
            .filter(({ day }) => day >= period.from)
            .slice(0, 24)
            .reverse()
            .map((list) => {
              const row = list.rows.find(({ phrase }) => phrase.toLowerCase() === wanted)
              return {
                day: list.day,
                position: row?.position ?? null,
                // An earlier list of more than three parts is only read in part.
                whole: list.whole && list.rows.length >= (list.total ?? 0),
                url: row?.url ?? null,
                traffic: row?.traffic ?? null,
              }
            }),
        }
      })
    },
    pages(actor: Principal, id: WorkspaceId, input: DomainPageQuery) {
      const query = DomainPageQuery.parse(input)
      return read(actor, id, DomainPages, async (tx, s) => {
        const { docs, pages, head } = await view(tx, s, query)
        const text = query.search?.toLowerCase()
        const rows = pages.filter(
          (row) =>
            onPath(row.url, query.path) &&
            (!text || row.url.toLowerCase().includes(text)) &&
            (!query.moved || (row[query.moved] ?? 0) > 0),
        )
        const descending = (query.direction ?? (query.sort === 'path' ? 'asc' : 'desc')) === 'desc'
        return {
          ...head,
          ...covered(docs, ['rankings', 'pages', 'links']),
          ...cut(
            sortBy(rows, (row) => row[query.sort], descending),
            query,
          ),
        }
      })
    },
    // What changed between the newest lists on two days.
    changes(actor: Principal, id: WorkspaceId, input: DomainChangeQuery) {
      const query = DomainChangeQuery.parse(input)
      return read(actor, id, DomainChanges, async (tx, s) => {
        const key = marketKey(await marketOf(tx, s, query.market))
        let scope: SnapshotInfo | undefined
        const upTo = async (to: string) => {
          const lists = await stands(tx, s, query.domain, key, to, scope ? 24 : 1)
          scope ??= lists[0]?.scope
          return lists.find((list) => scope && sameSnapshotScope(scope, list.scope))
        }
        const { later, earlier } = await listPair(upTo, query, today())
        const unknown = unproven(earlier, later)
        const rows = earlier && later ? keywordChanges(earlier.rows, later.rows, !unknown) : []
        const number = (state: string) => rows.filter((row) => row.state === state).length
        return {
          workspaceId: s.site,
          domain: query.domain,
          market: key,
          earlier: described(earlier),
          later: described(later),
          unknown,
          counts: {
            new: unknown ? null : number('new'),
            lost: unknown ? null : number('lost'),
            up: number('up'),
            down: number('down'),
          },
          ...cut(
            rows.filter((row) => !query.state || row.state === query.state),
            query,
          ),
        }
      })
    },
    // Takes keywords of the domain into the library, a list or the rankings. Free.
    async saveKeywords(actor: Principal, id: WorkspaceId, input: DomainKeywordSave) {
      const { domain, market: wanted, selection, ...target } = DomainKeywordSave.parse(input)
      const { market, phrases } = await read(actor, id, Selection, async (tx, s) => {
        const market = await marketOf(tx, s, wanted)
        if (selection.kind === 'phrases') return { market, phrases: selection.phrases }
        const { rows } = await selected(tx, s, domain, market, selection.filter)
        const except = new Set(selection.except?.map((phrase) => phrase.toLowerCase()))
        return {
          market,
          phrases: rows.map((row) => row.phrase).filter((phrase) => !except.has(phrase.toLowerCase())),
        }
      })
      return adoptKeywords(db, actor, id, market, phrases, { ...target, source: 'domains' })
    },
  }
}
