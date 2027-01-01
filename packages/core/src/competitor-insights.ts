import { optional } from './content.ts'
import { recommendations } from './action-evidence.ts'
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
  type GapRow,
  type GapUnavailable,
  type IntentCounts,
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
import type { Ranked } from '@crawlfoundry/contracts/domain-view'
import { Market } from '@crawlfoundry/contracts/keywords'
import { cut, listLimit, sortBy } from '@crawlfoundry/contracts/market-insights'
import { marketDomain, marketNames } from '@crawlfoundry/contracts/market-domain'
import {
  competitors,
  domainProfile,
  evidence,
  marketAccess,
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
  return [...new Set(names.map(marketDomain))].filter(
    (name) => name !== own && !name.endsWith('.' + own),
  )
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

function countIntents(rows: GapRow[]) {
  const counts: z.infer<typeof IntentCounts> = {
    informational: 0,
    navigational: 0,
    commercial: 0,
    transactional: 0,
    unknown: 0,
  }
  for (const row of rows) counts[row.intent ?? 'unknown']++
  return counts
}

type Selected = Pick<z.output<typeof KeywordGaps>, 'compared' | 'missing' | 'rows'> & {
  unavailable?: z.infer<typeof GapUnavailable>
}
// A gap report already compares both sides. A shared ranking needs both lists.
function comparable(found: Selected, kind: KeywordGapFilter['kind'], own: string) {
  if (kind === 'exclusive') return false
  if (kind === 'missing') return found.compared.length > 0
  return found.compared.length > 1 && found.compared.some((list) => list.domain === own)
}

// A read transaction pins the lists while the comparison walks their pages.
async function exclusive(
  tx: Tx,
  s: Reading,
  key: string,
  rivals: string[],
  matches: (row: GapRow) => boolean,
): Promise<Selected> {
  const own = marketDomain(s.domain)
  const to = today()
  const candidates = new Map<string, GapRow>()
  const compared: Selected['compared'] = []
  const missing: string[] = []
  for (const domain of [own, ...rivals]) {
    let offset = 0
    let list: string | undefined
    let whole = true
    for (;;) {
      const keys = domain === own ? undefined : [...candidates.keys()]
      const batch = await domainProfile.rankBatch(tx, s, domain, key, to, offset, keys)
      if (!batch || (list && batch.list !== list)) {
        missing.push(domain)
        break
      }
      await release(
        tx,
        s,
        batch.ids.map((id) => ({ id })),
      )
      list = batch.list
      whole &&= batch.whole
      for (const hit of batch.rows) {
        const row: GapRow = {
          ...hit,
          ...(hit.volume !== null && { volumeDay: batch.day }),
          rivals: [],
          traffic: null,
        }
        const phrase = hit.phrase.toLowerCase()
        if (matches(row)) candidates.set(phrase, row)
        else candidates.delete(phrase)
      }
      for (const phrase of batch.matches) candidates.delete(phrase)
      offset += batch.ids.length
      if (offset >= batch.parts) {
        compared.push({ domain, day: batch.day, whole })
        break
      }
    }
  }
  if (missing.length) return { compared, missing, rows: [], unavailable: 'missing_list' }
  if (compared.some((list) => list.domain !== own && !list.whole))
    return { compared, missing, rows: [], unavailable: 'partial_list' }
  const rows = [...candidates.values()].sort(
    (a, b) => (b.volume ?? 0) - (a.volume ?? 0) || a.phrase.localeCompare(b.phrase),
  )
  return { compared, missing, rows }
}

// The keyword gaps a filter selects, and the saved lists they come from.
async function selected(
  tx: Tx,
  s: Reading,
  market: Market,
  filter: KeywordGapFilter,
): Promise<Selected> {
  const rivals = await rivalsOf(tx, s, filter.rivals)
  if (!rivals.length) return { compared: [], missing: [], rows: [], unavailable: 'no_rivals' }
  const own = marketDomain(s.domain)
  const foreign = (host: string) => host !== own && !host.endsWith('.' + own)
  const matches = gapMatches(filter, await marketMarks.hiddenGaps(tx, s))
  if (filter.kind === 'exclusive') return exclusive(tx, s, marketKey(market), rivals, matches)
  if (filter.kind === 'missing') {
    const bodies = await gapBodies(tx, s, 'domainReport', market)
    const gaps = readGaps(bodies, 'gap')
    const [current] = await stands(tx, s, own, marketKey(market), today(), 1)
    const ranked = new Set(current?.rows.map((row) => row.phrase.toLowerCase()))
    for (const gap of gaps.values()) {
      const newer = current && gap.date < current.day
      const rows = gap.report.rows.filter(
        (row) =>
          (!row.url || foreign(new URL(row.url).hostname)) &&
          (!newer || !ranked.has(row.phrase.toLowerCase())),
      )
      gap.report = { ...gap.report, rows }
    }
    const partial = new Set(
      bodies.flatMap(({ report, partial }) => (partial && 'rival' in report ? [report.rival] : [])),
    )
    const coverage = sides(gaps, rivals, (rival) => partial.has(rival))
    return {
      ...coverage,
      ...(coverage.missing.length && { unavailable: 'missing_list' as const }),
      rows: keywordGapRows(gaps, rivals).map(missingGap).filter(matches),
    }
  }
  const lists = new Map<string, Awaited<ReturnType<typeof stands>>[number]>()
  for (const domain of [own, ...rivals]) {
    const [list] = await stands(tx, s, domain, marketKey(market), today(), 1)
    if (list) lists.set(domain, list)
  }
  // Pages outside the read limit and unusable hits cannot prove absence.
  const compared = [...lists].map(([domain, { day, whole, rows, stored }]) => ({
    domain,
    day,
    whole: whole && rows.length >= stored,
  }))
  const missing = [own, ...rivals].filter((domain) => !lists.has(domain))
  const unavailable = missing.length ? 'missing_list' : undefined
  const shared = new Map(
    rivals.flatMap((name) => {
      const list = lists.get(name)
      return list ? [[name, list.rows.filter((r: Ranked) => foreign(r.host))] as const] : []
    }),
  )
  return {
    compared,
    missing,
    ...(unavailable && { unavailable }),
    // The volume of a shared keyword stands in the own list.
    rows: sharedGaps(lists.get(own)?.rows ?? [], shared, filter.kind)
      .filter(matches)
      .map((row) => (row.volume === null ? row : { ...row, volumeDay: lists.get(own)?.day })),
  }
}
function orderedGaps(rows: GapRow[], { sort, direction }: z.output<typeof KeywordGapQuery>) {
  const rising = sort === 'phrase' || sort === 'position'
  return sort
    ? sortBy(
        rows,
        (row) => {
          if (sort === 'rivals') return row.rivals.length
          if (sort !== 'position') return row[sort]
          return row.rivals.length ? Math.min(...row.rivals.map(({ position }) => position)) : row.own
        },
        (direction ?? (rising ? 'asc' : 'desc')) === 'desc',
      )
    : rows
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
          const done = await competitors.change(tx, s, host, state, source, undefined, poolLimit)
          if (done === 'limit') throw new Fault('limit_reached')
          if (done === 'conflict') throw new Fault('conflict', { reason: 'changed_since' })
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
      const query = KeywordGapQuery.parse(input)
      return read(actor, id, KeywordGaps, async (tx, s) => {
        const market = await marketOf(tx, s, query.market)
        const { rows, compared, missing, unavailable } = await selected(tx, s, market, query)
        const sorted = orderedGaps(rows, query)
        return {
          workspaceId: s.site,
          domain: marketDomain(s.domain),
          market: marketKey(market),
          compared,
          missing,
          unavailable: unavailable ?? null,
          intentCounts: unavailable ? null : countIntents(rows),
          ...cut(sorted, query),
        }
      })
    },
    async keywordGapFile(actor: Principal, id: WorkspaceId, input: KeywordGapQuery) {
      if (!file) throw new Fault('forbidden')
      const query = KeywordGapQuery.parse(input)
      const documents = new Set<string>()
      const result = z.object({ rows: z.custom<GapRow[]>(), missing: KeywordGaps.shape.missing })
      const { rows, missing } = await read(actor, id, result, async (tx, s) => {
        documents.clear()
        const market = await marketOf(tx, s, query.market)
        const found = await selected(tx, { ...s, documents }, market, query)
        if (found.unavailable) {
          const own = marketDomain(s.domain)
          const names = [own, ...found.missing].flatMap(marketNames)
          const part = query.kind === 'missing' ? 'gap' : 'ranked'
          if (
            actor.kind !== 'session' &&
            (await marketAccess.withheld(tx, s, names)).some((row) => row.module === part)
          )
            throw new Fault('not_shared')
          if (found.unavailable !== 'missing_list' || !comparable(found, query.kind, own))
            throw new Fault('conflict', { reason: found.unavailable })
        }
        return { rows: orderedGaps(found.rows, query), missing: found.missing }
      })
      // Recheck the documents for every file page without repeating the comparison.
      const pages = async function* () {
        const ids = [...documents].map((id) => ({ id }))
        for (let i = 0; i < rows.length; i += listLimit) {
          yield await read(actor, id, KeywordGaps.shape.rows, async (tx, s) => {
            await release(tx, s, ids)
            return rows.slice(i, i + listLimit)
          })
        }
      }
      return { pages: pages(), missing }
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
      if (action.do === 'save' && !matched)
        return moduleCommand('keywords', db, actor, id, (_tx, s) =>
          Promise.resolve(GapChanged.parse({ workspaceId: s.site, matched, changed: 0, known: 0 })),
        )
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
          const wanted = new Set(phrases.map((phrase) => phrase.toLowerCase()))
          const approved = await optional(tx, s, 'agents', async (inner) => {
            const suggestions = await recommendations(
              inner,
              s,
              (finding) =>
                selection.kind === 'phrases' &&
                actor.kind === 'session' &&
                finding.source === 'gap' &&
                wanted.has(finding.keyword.toLowerCase()),
            )
            const existing = (await evidence.dataWork(inner, s)).packages
            const known = new Set(
              existing.flatMap(({ before }) => {
                if (before.state !== 'retained' || before.snapshot.source !== 'gap') return []
                const { rival, keyword } = before.snapshot
                const word = keyword.toLowerCase()
                return rivals.includes(rival) && wanted.has(word) ? [word] : []
              }),
            )
            return { suggestions, known }
          })
          if (!approved) throw new Fault('forbidden')
          const selected = approved.value.suggestions.flatMap(({ finding, ref }) =>
            finding.source === 'gap' &&
            rivals.includes(finding.rival) &&
            wanted.has(finding.keyword.toLowerCase())
              ? [ref]
              : [],
          )
          const { created, known } = await marketMarks.gapTasks(
            tx,
            s,
            marketKey(market),
            rivals,
            selected,
          )
          return GapChanged.parse({
            workspaceId: s.site,
            matched,
            changed: created,
            known: known + approved.value.known.size,
          })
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
