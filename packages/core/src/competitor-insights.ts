import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  authorityOf,
  bandsOf,
  keywordGapRows,
  linkGapRows,
  linkRow,
  marketRow,
  monthSeries,
  profileBodies,
  readFigures,
  readGaps,
} from '@crawlfoundry/contracts/competitor-figures'
import {
  CompetitorHistory,
  CompetitorHistoryQuery,
  CompetitorMarket,
  CompetitorMarketQuery,
  GapChanged,
  gapMatches,
  KeywordGapChange,
  KeywordGapFilter,
  KeywordGapQuery,
  KeywordGaps,
  LinkGapAnswer,
  LinkGapQuery,
  missingGap,
  PoolBulk,
  PoolBulkResult,
  sharedGaps,
} from '@crawlfoundry/contracts/competitor-insights'
import { platformHosts, poolHost, poolLimit } from '@crawlfoundry/contracts/competitors'
import { inside } from '@crawlfoundry/contracts/domain-insights'
import { marketKey } from '@crawlfoundry/contracts/domain-profile'
import { Market } from '@crawlfoundry/contracts/keywords'
import { cut, sortBy } from '@crawlfoundry/contracts/market-insights'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  competitors,
  domainProfile,
  marketMarks,
  rankings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { poolEntry } from './competitors.ts'
import { defaultPeriod, marketOf, stands, today } from './domain-insights.ts'
import { Fault } from './fault.ts'
import { adoptKeywords } from './keyword-adoption.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { release, type Reading } from './saved-lists.ts'

// The competitor views as short answers and the decisions about their rows
// (docs/competitors.md). They read what the pages in the browser read, with the same
// calculations. Nothing here buys.

const hiddenLimit = 20000
const pool = async (tx: Tx, s: Scope) =>
  (await competitors.list(tx, s, 'confirmed', 1, poolLimit, platformHosts)).items
// The chosen competitors, else the confirmed ones. Never the own website.
async function rivalsOf(tx: Tx, s: Scope, wanted: readonly string[] | undefined) {
  const own = marketDomain(s.domain)
  const names = wanted ?? (await pool(tx, s)).map((row) => row.host)
  return [...new Set(names.map(marketDomain))].filter((name) => name !== own)
}
async function gapBodies(tx: Tx, s: Reading, kind: 'domainReport' | 'linkReport', market: Market) {
  const own = marketDomain(s.domain)
  const saved = await domainProfile.documents(tx, s, [own], [kind], today(), 1)
  return profileBodies(await release(tx, s, saved), own, market)
}
const sides = (
  gaps: ReadonlyMap<string, { date: string }>,
  rivals: readonly string[],
  partial: (rival: string) => boolean,
) => ({
  compared: rivals.flatMap((domain) => {
    const gap = gaps.get(domain)
    return gap ? [{ domain, day: gap.date, whole: !partial(domain) }] : []
  }),
  missing: rivals.filter((domain) => !gaps.has(domain)),
})

// The keyword gaps a filter selects, and the saved lists they come from.
async function selected(tx: Tx, s: Reading, market: Market, filter: KeywordGapFilter) {
  const rivals = await rivalsOf(tx, s, filter.rivals)
  if (!rivals.length) return { compared: [], missing: [], rows: [] }
  const matches = gapMatches(filter, await marketMarks.hiddenGaps(tx, s))
  if (filter.kind === 'missing') {
    const bodies = await gapBodies(tx, s, 'domainReport', market)
    const gaps = readGaps(bodies, 'gap')
    const [own] = await stands(tx, s, marketDomain(s.domain), marketKey(market), today(), 1)
    if (own) {
      const ranked = new Set(own.rows.map((row) => row.phrase.toLowerCase()))
      for (const gap of gaps.values()) {
        if (gap.date >= own.day) continue
        const rows = gap.report.rows.filter((row) => !ranked.has(row.phrase.toLowerCase()))
        gap.report = { ...gap.report, rows }
      }
    }
    const partial = new Set(
      bodies.flatMap(({ report, partial }) => (partial && 'rival' in report ? [report.rival] : [])),
    )
    return {
      ...sides(gaps, rivals, (rival) => partial.has(rival)),
      rows: keywordGapRows(gaps, rivals).map(missingGap).filter(matches),
    }
  }
  const own = marketDomain(s.domain)
  const lists = new Map<string, Awaited<ReturnType<typeof stands>>[number]>()
  for (const domain of [own, ...rivals]) {
    const [list] = await stands(tx, s, domain, marketKey(market), today(), 1)
    if (list) lists.set(domain, list)
  }
  const shared = new Map(
    rivals.flatMap((name) => (lists.has(name) ? [[name, lists.get(name)!.rows]] : [])),
  )
  return {
    compared: [...lists].map(([domain, { day, whole }]) => ({ domain, day, whole })),
    missing: [own, ...rivals].filter((domain) => !lists.has(domain)),
    // The volume of a shared keyword stands in the own list.
    rows: sharedGaps(lists.get(own)?.rows ?? [], shared, filter.kind)
      .filter(matches)
      .map((row) => (row.volume === null ? row : { ...row, volumeDay: lists.get(own)?.day })),
  }
}
const Selection = z.strictObject({ market: Market, phrases: z.array(z.string()) })
const monthDay = (month: string) => month + '-01'

export function competitorInsightService(db: Database, { file = false } = {}) {
  const read = <S extends z.ZodType>(
    actor: Principal,
    id: WorkspaceId,
    schema: S,
    load: (tx: Tx, s: Reading) => Promise<z.input<S> | undefined>,
  ) =>
    moduleQuery('keywords', db, actor, WorkspaceId.parse(id), schema, (tx, s) =>
      load(tx, { ...s, file: file && actor.kind }),
    )
  // The own website and the confirmed pool with their newest saved figures.
  const field = async (tx: Tx, s: Reading, wanted?: Market, domains?: readonly string[]) => {
    const market = await marketOf(tx, s, wanted)
    const own = marketDomain(s.domain)
    const labels = new Map((await pool(tx, s)).map((row) => [marketDomain(row.host), row.label]))
    const hosts = [...new Set(domains ?? [own, ...labels.keys()])].map((domain) => ({
      domain,
      label: labels.get(domain) ?? null,
      own: domain === own,
    }))
    const saved = await domainProfile.documents(
      tx,
      s,
      hosts.map((host) => host.domain),
      ['domainReport', 'linkReport'],
      today(),
      1,
    )
    await release(tx, s, saved)
    const figures = new Map(
      hosts.map((host) => [
        host.domain,
        readFigures(profileBodies(saved, host.domain, market), host.own),
      ]),
    )
    return { market, own, hosts, figures }
  }
  // The pool entries of these hosts. Unknown ones are left out.
  const entries = (actor: Principal, id: WorkspaceId, domains: readonly string[]) =>
    read(actor, id, PoolBulkResult, async (tx, s) => {
      const rows = []
      for (const host of domains.map(poolHost)) rows.push(await competitors.entry(tx, s, host))
      return { workspaceId: s.site, entries: rows.flatMap((row) => (row ? [poolEntry(row)] : [])) }
    })
  return {
    entries,
    // Confirms, suggests or hides several competitors, all of them or none.
    async change(actor: Principal, id: WorkspaceId, input: PoolBulk) {
      const { domains, state, source } = PoolBulk.parse(input)
      const hosts = domains.map(poolHost)
      await moduleCommand('keywords', db, actor, id, async (tx, s) => {
        const own = rankings.ownHost(s.domain)
        for (const host of hosts) {
          if (host === own || host.endsWith('.' + own)) throw new Fault('invalid_request')
          if ((await competitors.change(tx, s, host, state, source, undefined, poolLimit)) === 'limit')
            throw new Fault('limit_reached')
        }
      })
      return entries(actor, id, hosts)
    },
    market(actor: Principal, id: WorkspaceId, input: CompetitorMarketQuery) {
      const query = CompetitorMarketQuery.parse(input)
      return read(actor, id, CompetitorMarket, async (tx, s) => {
        const { market, own, hosts, figures } = await field(tx, s, query.market, query.domains)
        const period = query.period ?? defaultPeriod()
        return {
          workspaceId: s.site,
          market: marketKey(market),
          period,
          rows: hosts.map((host) => {
            const saved = figures.get(host.domain)
            const row = marketRow(figures, host.domain, own)
            const links = linkRow(saved)
            const months = [...monthSeries(saved, 'traffic')]
              .filter(([month]) => month >= period.from.slice(0, 7) && month <= period.to.slice(0, 7))
              .sort(([a], [b]) => a.localeCompare(b))
            const [first] = months
            const last = months.at(-1)
            return {
              ...host,
              day: row?.date ?? null,
              source: row?.source ?? null,
              traffic: row?.organic?.traffic ?? null,
              keywords: row?.organic?.keywords ?? null,
              paidTraffic: row?.paid?.traffic ?? null,
              valueUsd: row?.organic?.trafficValueUsd ?? null,
              bands: bandsOf(row) ?? null,
              change:
                first && last && first[0] < last[0] && first[1] > 0
                  ? {
                      from: monthDay(first[0]),
                      to: monthDay(last[0]),
                      traffic: last[1] / first[1] - 1,
                    }
                  : null,
              linkDay: links ? (saved?.links?.date ?? null) : null,
              authority: authorityOf(links?.rank)?.value ?? null,
              domains: links?.domains ?? null,
              links: links?.links ?? null,
            }
          }),
        }
      })
    },
    history(actor: Principal, id: WorkspaceId, input: CompetitorHistoryQuery) {
      const query = CompetitorHistoryQuery.parse(input)
      return read(actor, id, CompetitorHistory, async (tx, s) => {
        const { market, hosts, figures } = await field(tx, s, query.market)
        const period = query.period ?? defaultPeriod()
        const lines = hosts.map((host) => ({
          ...host,
          series: monthSeries(figures.get(host.domain), query.metric),
        }))
        const months = [...new Set(lines.flatMap(({ series }) => [...series.keys()]))]
          .filter((month) => month >= period.from.slice(0, 7) && month <= period.to.slice(0, 7))
          .sort()
        return {
          workspaceId: s.site,
          market: marketKey(market),
          period,
          metric: query.metric,
          months: months.map(monthDay),
          lines: lines.map(({ domain, own, series }) => ({
            domain,
            own,
            values: months.map((month) => series.get(month) ?? null),
          })),
        }
      })
    },
    keywordGaps(actor: Principal, id: WorkspaceId, input: KeywordGapQuery) {
      const { market: wanted, limit, cursor, sort, direction, ...filter } = KeywordGapQuery.parse(input)
      return read(actor, id, KeywordGaps, async (tx, s) => {
        const market = await marketOf(tx, s, wanted)
        const { rows, compared, missing } = await selected(tx, s, market, filter)
        const rising = sort === 'phrase' || sort === 'position'
        const sorted = sort
          ? sortBy(
              rows,
              (row) =>
                sort === 'rivals'
                  ? row.rivals.length
                  : sort === 'position'
                    ? Math.min(...row.rivals.map(({ position }) => position))
                    : row[sort],
              (direction ?? (rising ? 'asc' : 'desc')) === 'desc',
            )
          : rows
        return {
          workspaceId: s.site,
          domain: marketDomain(s.domain),
          market: marketKey(market),
          compared,
          missing,
          ...cut(sorted, { limit, cursor }),
        }
      })
    },
    // How many keywords every competitor ranks for and the website does not.
    gapRivals(actor: Principal, id: WorkspaceId) {
      const Counts = z.custom<{ measured: boolean; rows: { domain: string; keywords: number }[] }>()
      return read(actor, id, Counts, async (tx, s) => {
        const filter = KeywordGapFilter.parse({})
        const { rows, compared } = await selected(tx, s, await marketOf(tx, s, undefined), filter)
        const counts = new Map<string, number>()
        for (const { rivals } of rows)
          for (const { domain } of rivals) counts.set(domain, (counts.get(domain) ?? 0) + 1)
        const listed = [...counts]
          .map(([domain, keywords]) => ({ domain, keywords }))
          .toSorted((a, b) => b.keywords - a.keywords || a.domain.localeCompare(b.domain))
        return { measured: compared.length > 0, rows: listed }
      })
    },
    // Saves gaps as keywords, hides them, shows them again or makes tasks of them. Free.
    async changeKeywordGaps(actor: Principal, id: WorkspaceId, input: KeywordGapChange) {
      const { market: wanted, selection, action } = KeywordGapChange.parse(input)
      const { market, phrases } = await read(actor, id, Selection, async (tx, s) => {
        const market = await marketOf(tx, s, wanted)
        if (selection.kind === 'phrases') return { market, phrases: selection.phrases }
        const except = new Set(selection.except?.map((phrase) => phrase.toLowerCase()))
        const { rows } = await selected(tx, s, market, selection.filter)
        return {
          market,
          phrases: rows.map((row) => row.phrase).filter((phrase) => !except.has(phrase.toLowerCase())),
        }
      })
      const matched = new Set(phrases.map((phrase) => phrase.toLowerCase())).size
      if (action.do === 'save') {
        const { list, tags, tracked } = action
        const done = await adoptKeywords(db, actor, id, market, phrases, {
          ...{ list, tags, tracked },
          source: 'domains',
        })
        return GapChanged.parse({ workspaceId: id, matched, changed: done.saved, known: 0 })
      }
      return moduleCommand('keywords', db, actor, id, async (tx, s) => {
        if (action.do === 'task') {
          const rivals = await rivalsOf(
            tx,
            s,
            action.rivals ?? (selection.kind === 'filter' ? selection.filter.rivals : undefined),
          )
          const { created, known } = await marketMarks.gapTasks(
            tx,
            s,
            marketKey(market),
            rivals,
            phrases,
          )
          return GapChanged.parse({ workspaceId: s.site, matched, changed: created, known })
        }
        const changed =
          action.do === 'hide'
            ? await marketMarks.hideGaps(tx, s, phrases, hiddenLimit)
            : await marketMarks.showGaps(tx, s, phrases)
        if (changed === null) throw new Fault('limit_reached')
        return GapChanged.parse({ workspaceId: s.site, matched, changed, known: matched - changed })
      })
    },
    // Domains that link to competitors and not to the own website.
    linkGaps(actor: Principal, id: WorkspaceId, input: LinkGapQuery) {
      const query = LinkGapQuery.parse(input)
      return moduleQuery(
        'backlinks',
        db,
        actor,
        WorkspaceId.parse(id),
        LinkGapAnswer,
        async (tx, scope) => {
          const s = { ...scope, file: file && actor.kind }
          const rivals = await rivalsOf(tx, s, query.rivals)
          const bodies = await gapBodies(tx, s, 'linkReport', await marketOf(tx, s, undefined))
          const gaps = readGaps(bodies, 'linkGap')
          const partial = new Set(
            bodies.flatMap(({ report, partial }) =>
              partial && 'rival' in report ? [report.rival] : [],
            ),
          )
          const marks = new Map((await marketMarks.linkMarks(tx, s)).map((mark) => [mark.domain, mark]))
          const text = query.search?.toLowerCase()
          const rows = linkGapRows(gaps, rivals)
            .map((row) => ({
              domain: row.domain,
              rivals: row.rivals,
              links: row.links,
              authority: row.rank > 0 ? (authorityOf(row.rank)?.value ?? null) : null,
              spam: row.spam,
              first: row.first ?? null,
              flag: marks.get(row.domain)?.flag ?? null,
              note: marks.get(row.domain)?.note ?? null,
            }))
            .filter(
              (row) =>
                row.rivals.length >= query.minRivals &&
                (!text || row.domain.includes(text)) &&
                (!query.domains || query.domains.includes(row.domain)) &&
                inside(row.authority, query.authority) &&
                inside(row.spam, query.spam) &&
                (query.flag === undefined
                  ? row.flag !== 'ignored'
                  : row.flag === (query.flag === 'open' ? null : query.flag)),
            )
          const { sort } = query
          return {
            workspaceId: s.site,
            domain: marketDomain(s.domain),
            ...sides(gaps, rivals, (rival) => partial.has(rival)),
            ...cut(
              sort
                ? sortBy(
                    rows,
                    (row) => (sort === 'rivals' ? row.rivals.length : row[sort]),
                    (query.direction ?? (sort === 'domain' ? 'asc' : 'desc')) === 'desc',
                  )
                : rows,
              query,
            ),
          }
        },
      )
    },
  }
}
