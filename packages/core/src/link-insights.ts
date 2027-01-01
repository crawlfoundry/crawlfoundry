import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { domainKey, pageKey } from '@crawlfoundry/contracts/backlinks'
import type { CompareGap } from '@crawlfoundry/contracts/domain-insights'
import { searchGapRows } from '@crawlfoundry/contracts/link-gaps'
import {
  LinkChangeQuery,
  LinkChanges,
  LinkImportRemoval,
  LinkImportRemoved,
  LinkImports,
  LinkMarkChange,
  LinkMarkQuery,
  LinkMarks,
  LinkMarksChanged,
  LinkOverview,
  LinkOverviewQuery,
  markLimit,
  UnlinkedPageQuery,
  UnlinkedPages,
} from '@crawlfoundry/contracts/link-insights'
import { inside } from '@crawlfoundry/contracts/domain-insights'
import { cut, sortBy } from '@crawlfoundry/contracts/market-insights'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { dashboardStart, type SearchResult } from '@crawlfoundry/contracts/monitoring'
import {
  backlinks,
  marketAccess,
  marketMarks,
  sources,
  trash,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { backlinkService } from './backlinks.ts'
import { authorityOf, newest, shift, singleLinks, sort, today } from './backlinks-analysis.ts'
import { listPair } from './list-pairs.ts'
import { across } from './market-access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { release, type Reading } from './saved-lists.ts'
export { linkDataService } from './supplier-links.ts'

// The backlink views as short answers, the marks on linking domains and the saved Search
// Console link reports (docs/backlinks.md). Nothing here buys.

const readPages = 10
type Entry = z.output<typeof LinkChanges>['rows'][number]
type Stand = { day: string; whole: boolean; entries: Map<string, Omit<Entry, 'state'>> }
type SavedLink = ReturnType<typeof sort>['links'][number]['links'][number]

const links = async (tx: Tx, s: Reading, domain: string, to: string, selections = false) =>
  sort(
    await release(tx, s, [
      ...(await backlinks.linkDocuments(tx, s, [domain], to, 1, { depth: readPages })),
      ...(selections ? await backlinks.linkSelections(tx, s, domain, to) : []),
    ]),
    domain,
  )
// The strongest saved link of each of these domains, also of one that is gone.
async function examples(
  tx: Tx,
  s: Reading,
  domain: string,
  days: readonly string[],
  hosts: Set<string>,
) {
  const found = new Map<string, SavedLink>()
  for (const day of days) {
    const rows = singleLinks(await links(tx, s, domain, day, true), day).links.map(({ link }) => link)
    for (const link of sortBy(rows, (row) => row.domainRank ?? null, true)) {
      const host = domainKey(link.from)
      if (host && hosts.has(host) && !found.has(host)) found.set(host, link)
    }
  }
  return found
}
// The newest saved list of linking domains or links up to a day.
async function stand(tx: Tx, s: Reading, domain: string, of: 'domains' | 'links', to: string) {
  const saved = await links(tx, s, domain, to)
  if (of === 'domains') {
    const list = newest(saved.reports.referrers, to)
    return (
      list && {
        day: list.date,
        whole: !list.partial,
        entries: new Map(
          list.report.rows.map((row) => [
            row.domain,
            {
              domain: row.domain,
              from: null,
              to: null,
              anchor: null,
              follow: null,
              links: row.links,
              authority: authorityOf(row.rank),
              first: row.first ?? null,
            },
          ]),
        ),
      }
    )
  }
  const list = newest(saved.links, to)
  return (
    list && {
      day: list.date,
      whole: !list.partial,
      entries: new Map(
        list.links.flatMap((link) => {
          const host = domainKey(link.from)
          return host
            ? [
                [
                  link.from + '\n' + link.to,
                  {
                    domain: host,
                    from: link.from,
                    to: link.to,
                    anchor: link.anchor,
                    follow: link.follow,
                    links: null,
                    authority: authorityOf(link.domainRank),
                    first: link.first,
                  },
                ] as const,
              ]
            : []
        }),
      ),
    }
  )
}
const gapOf = (earlier: Stand | undefined, later: Stand | undefined): CompareGap | null =>
  !earlier || !later
    ? 'no_earlier'
    : !later.whole
      ? 'later_partial'
      : !earlier.whole
        ? 'earlier_partial'
        : null
const described = (list: Stand | undefined) =>
  list ? { day: list.day, rows: list.entries.size, whole: list.whole } : null

const PageLoss = z.object({
  before: z.string().nullable(),
  after: z.string(),
  domains: z.array(z.object({ domain: z.string(), authority: z.number().nullable() })),
})
// Who linked to a page before a day and no longer does by the first saved lists from then on.
// Null: the lists cannot tell. Only a complete list proves that a link is missing, or the list
// names it itself as gone.
export const lostLinks = (db: Database, actor: Principal, id: WorkspaceId, url: string, day: string) =>
  across(actor, 'backlinks', (reader) =>
    moduleQuery('backlinks', db, reader, id, PageLoss.nullable(), async (tx, s) => {
      const domain = marketDomain(s.domain)
      const days = await backlinks.linkDays(tx, s, domain)
      const having = (module: string) =>
        days.filter(({ modules }) => modules.includes(module)).map(({ date }) => date)
      const first = (module: string) => having(module).findLast((date) => date >= day)
      const read = async (date: string | undefined) => date && (await links(tx, s, domain, date))
      const [linksDay, hostsDay] = [first('links'), first('referrers')]
      const [early, late, named] = [
        await read(having('links').find((date) => date < day)),
        await read(linksDay),
        await read(hostsDay),
      ]
      const before = early ? early.links[0] : undefined
      const after = late ? late.links[0] : undefined
      const hosts = named ? named.reports.referrers[0] : undefined
      const here = (list: SavedLink[] = []) => list.filter((link) => pageKey(link.to) === pageKey(url))
      const key = (link: SavedLink) => link.from + '\n' + link.to
      const standing = new Set(after?.links.map(key))
      const linking = new Set(hosts?.report.rows.map((row) => domainKey(row.domain)))
      const missing = (link: SavedLink) =>
        !standing.has(key(link)) &&
        ((!!after && !after.partial) ||
          (!!hosts && !hosts.partial && !linking.has(domainKey(link.from))))
      const since = before?.date ?? shift(day, -28)
      const lost = [
        ...here(before?.links).filter(missing),
        ...here(after?.gone).filter((link) => link.lost && link.lost >= since),
      ]
      const found = new Map<string, number | null>()
      for (const link of sortBy(lost, (row) => row.domainRank ?? null, true)) {
        const host = domainKey(link.from)
        if (host && !found.has(host)) found.set(host, authorityOf(link.domainRank))
      }
      const seen = after?.date ?? hosts?.date
      const whole = before && !before.partial && ((after && !after.partial) || (hosts && !hosts.partial))
      if (!seen || !(found.size || whole)) return null
      return {
        ...{ before: before?.date ?? null, after: seen },
        domains: [...found].map(([domain, authority]) => ({ domain, authority })),
      }
    }),
  )

const SearchHistory = z.object({
  search: z.object({
    fetchedAt: z.number().nullish(),
    history: z.object({
      previousAccount: z.literal(true).optional(),
      key: z.string(),
      saved: z.array(z.object({ span: z.number() })),
    }),
  }),
})
type SearchPages = { pages: readonly SearchResult[]; period: { from: string; to: string } }
type ClickedPages = SearchPages | 'searchConsole' | 'searchPeriod'
const covers = (period: { from: string; to: string }, span: number) =>
  Date.parse(period.from) === dashboardStart(Date.parse(period.to), span)
const measured = ({
  period,
  availableFrom,
}: {
  period: { from: string; to: string }
  availableFrom?: string | undefined
}) =>
  availableFrom && availableFrom > period.from && availableFrom <= period.to
    ? { from: availableFrom, to: period.to }
    : period
// Pages with clicks of the saved Search Console report whose days match, as the page in the
// browser picks it: the newest report, else a saved period. Never a new request.
async function searchPages(
  tx: Tx,
  s: Scope,
  span: z.output<typeof UnlinkedPageQuery>['span'],
): Promise<ClickedPages> {
  if (!(await backlinks.sourceConnected(tx, s, 'googleSearch'))) return 'searchConsole'
  const source = await sources.status(tx, s, 'googleSearch')
  if (
    source?.provider !== 'gsc' ||
    source.restored ||
    !source.fetchedAt ||
    source.fetchedAt < source.createdAt ||
    source.snapshot?.kind !== 'search'
  )
    return 'searchConsole'
  const { current, groups } = source.snapshot
  if (covers(current.period, span))
    return groups.page ? { pages: groups.page, period: measured(current) } : 'searchPeriod'
  const found = SearchHistory.safeParse(await sources.indicators(tx, s)).data?.search
  if (
    !found ||
    found.history.previousAccount ||
    found.fetchedAt !== source.fetchedAt ||
    !found.history.saved.some((entry) => entry.span === span)
  )
    return 'searchPeriod'
  const saved = await sources.savedPeriod(tx, s, {
    feature: 'googleSearch',
    key: found.history.key,
    span,
    refresh: false,
  })
  const series = saved?.series
  return series?.kind === 'search' && series.breakdown?.groups.page
    ? { pages: series.breakdown.groups.page, period: measured(series.current) }
    : 'searchPeriod'
}

export function linkInsightService(db: Database, { file = false } = {}) {
  const read = <S extends z.ZodType>(
    actor: Principal,
    id: WorkspaceId,
    schema: S,
    load: (tx: Tx, s: Reading) => Promise<z.input<S> | undefined>,
  ) =>
    moduleQuery('backlinks', db, actor, WorkspaceId.parse(id), schema, (tx, s) =>
      load(tx, { ...s, file: file && actor.kind }),
    )
  return {
    async overview(actor: Principal, id: WorkspaceId, input: LinkOverviewQuery) {
      const { domain, span, at } = LinkOverviewQuery.parse(input)
      const wanted =
        domain ?? (await read(actor, id, z.string(), (_, s) => Promise.resolve(marketDomain(s.domain))))
      const view = await backlinkService(db).view(actor, id, { domain: wanted, span, ...(at && { at }) })
      const strongest = sortBy(
        view.map.map(({ domain, authority, links, first, state, broken }) => ({
          ...{ domain, authority, links, first, state, broken },
        })),
        (row) => row.authority,
        true,
      )
      return LinkOverview.strip().parse({
        ...view,
        strongest: strongest.filter((row) => row.state !== 'lost').slice(0, 10),
        recent: sortBy(
          strongest.filter((row) => row.state === 'new'),
          (row) => row.first,
          true,
        ).slice(0, 10),
        lost: strongest.filter((row) => row.state === 'lost').slice(0, 10),
      })
    },
    // Domains or links that came or went between the newest lists of two days.
    changes(actor: Principal, id: WorkspaceId, input: LinkChangeQuery, asOf = today()) {
      const query = LinkChangeQuery.parse(input)
      return read(actor, id, LinkChanges, async (tx, s) => {
        const domain = query.domain ?? marketDomain(s.domain)
        const upTo = (to: string) => stand(tx, s, domain, query.of, to)
        const { later, earlier } = await listPair(upTo, query, asOf)
        const unknown = gapOf(earlier, later)
        const only = (list: Stand, other: Stand, state: Entry['state']) =>
          [...list.entries].flatMap(([key, entry]) =>
            other.entries.has(key) ||
            !inside(entry.authority, query.authority) ||
            (query.domains && !query.domains.includes(entry.domain))
              ? []
              : [{ state, ...entry }],
          )
        const rows: Entry[] =
          unknown || !earlier || !later
            ? []
            : [...only(later, earlier, 'new'), ...only(earlier, later, 'lost')]
        const number = (state: Entry['state']) => rows.filter((row) => row.state === state).length
        const page = cut(
          sortBy(
            rows.filter((row) => !query.state || row.state === query.state),
            (row) => row.authority,
            true,
          ),
          query,
        )
        // A list of domains names no pages. The saved links know one for most of them.
        const known =
          query.of === 'domains' && later && earlier && page.rows.length
            ? await examples(
                ...([tx, s, domain, [later.day, earlier.day]] as const),
                new Set(page.rows.map((row) => row.domain)),
              )
            : undefined
        return {
          workspaceId: s.site,
          domain,
          of: query.of,
          earlier: described(earlier),
          later: described(later),
          unknown,
          counts: unknown ? null : { new: number('new'), lost: number('lost') },
          ...page,
          rows: page.rows.map((row) => {
            const link = known?.get(row.domain)
            return link
              ? { ...row, from: link.from, to: link.to, anchor: link.anchor, follow: link.follow }
              : row
          }),
        }
      })
    },
    // Pages of the website that get clicks from Google without a link from another domain.
    async unlinkedPages(actor: Principal, id: WorkspaceId, input: UnlinkedPageQuery) {
      const query = UnlinkedPageQuery.parse(input)
      // A program reads the clicks with its right to the Search Console.
      const clicked =
        actor.kind === 'session'
          ? undefined
          : await across(actor, 'search_console', (reader) =>
              moduleQuery('googleSearch', db, reader, id, z.custom<ClickedPages>(), (tx, s) =>
                searchPages(tx, s, query.span),
              ),
            )
      return read(actor, id, UnlinkedPages, async (tx, s) => {
        const domain = marketDomain(s.domain)
        const list = newest((await links(tx, s, domain, today())).links, today())
        const search = clicked ?? (await searchPages(tx, s, query.span))
        const known = typeof search === 'string' ? undefined : search
        const text = query.search?.toLowerCase()
        const rows =
          known && list
            ? searchGapRows(known.pages, [list], domain)
                .filter(
                  (row) =>
                    row.clicks >= query.minClicks && (!text || row.page.toLowerCase().includes(text)),
                )
                .map(({ page, clicks, impressions }) => ({ page, clicks, impressions }))
            : []
        return {
          workspaceId: s.site,
          period: known?.period ?? null,
          linkDay: list?.date ?? null,
          partial: !!list?.partial,
          missing: [
            ...(search === 'no_right'
              ? (['searchRight'] as const)
              : typeof search === 'string'
                ? [search]
                : []),
            ...(list ? [] : (['links'] as const)),
          ],
          ...cut(
            sortBy(
              rows,
              (row) => row[query.sort],
              (query.direction ?? (query.sort === 'page' ? 'asc' : 'desc')) === 'desc',
            ),
            query,
          ),
        }
      })
    },
    marks(actor: Principal, id: WorkspaceId, input: LinkMarkQuery) {
      const query = LinkMarkQuery.parse(input)
      return read(actor, id, LinkMarks, async (tx, s) => ({
        workspaceId: s.site,
        ...cut(
          (await marketMarks.linkMarks(tx, s)).filter((row) => !query.flag || row.flag === query.flag),
          query,
        ),
      }))
    },
    // Marks linking domains as important or ignored, with a note. The marks count in the link
    // profile and in the link gaps.
    mark(actor: Principal, id: WorkspaceId, input: LinkMarkChange) {
      const { domains, ...change } = LinkMarkChange.parse(input)
      const names = [...new Set(domains.map((domain) => domain.toLowerCase()))]
      return moduleCommand('backlinks', db, actor, WorkspaceId.parse(id), async (tx, s) => {
        if (!(await marketMarks.markLinks(tx, s, names, change, markLimit)))
          throw new Fault('limit_reached')
        return LinkMarksChanged.parse({ workspaceId: s.site, changed: names.length })
      })
    },
    imports(actor: Principal, id: WorkspaceId) {
      return read(actor, id, LinkImports, async (tx, s) => ({
        workspaceId: s.site,
        canManage: await marketAccess.manages(tx, s),
        imports: (await backlinks.searchImportList(tx, s)).map(({ created_at: importedAt, ...row }) => ({
          ...row,
          importedAt,
        })),
      }))
    },
    // Puts one import into the trash. Restore it before importing the same day again.
    removeImport(actor: Principal, id: WorkspaceId, input: LinkImportRemoval) {
      const { day } = LinkImportRemoval.parse(input)
      return moduleCommand('backlinks', db, actor, WorkspaceId.parse(id), async (tx, s) => {
        if (!(await marketAccess.manages(tx, s))) throw new Fault('forbidden')
        const gone = await trash.put(tx, s, 'backlinks.import', day)
        if ('error' in gone) throw new Fault(gone.error)
        return LinkImportRemoved.parse({ workspaceId: s.site, day })
      })
    },
  }
}
