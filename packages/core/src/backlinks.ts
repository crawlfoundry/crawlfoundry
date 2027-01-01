import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  BacklinkCheckRemoval,
  BacklinkCheckRemoved,
  BacklinkChecks,
  BacklinkMerged,
  BacklinkMergedQuery,
  BacklinkModule,
  MarketFailure,
  BacklinkPackagePrice,
  BacklinkPrices,
  ReferrerPriceQuery,
  ReferrerPrices,
  SearchLinkImport,
  SearchLinkReceipt,
  domainKey,
  searchPageMap,
  type BacklinkOrigin,
  BacklinkQuery,
  BacklinkTable,
  BacklinkTableQuery,
  BacklinkView,
  type BacklinkPart,
  type BacklinkSource,
} from '@crawlfoundry/contracts/backlinks'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { TargetLinkReportDocument } from '@crawlfoundry/contracts/market-reports'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { targetKey, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import { windowEnding } from '@crawlfoundry/contracts/monitoring'
import { platformHosts } from '@crawlfoundry/contracts/competitors'
import {
  agentPurchases,
  backlinks,
  competitors,
  domainProfile,
  marketAccess,
  marketMarks,
  measuredReports,
  settings,
  trash,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { z } from 'zod'
import { digest, Fault } from './access.ts'
import { across } from './market-access.ts'
import { suggestRedirects } from './page-matches.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import {
  linkSource,
  mergeSources,
  mergedPage,
  overlapOf,
  searchSource,
  visitSource,
  type LinkEntry,
} from './backlinks-merge.ts'
import { previewMarket, storedMonths } from './market-orders.ts'
import type { StoredMonths } from './market-plan.ts'
import type { SupplierSource } from './providers/market-supplier.ts'
import {
  dayMs,
  today,
  authorityOf,
  sort,
  group,
  newest,
  before,
  monthLine,
  unmatchedPages,
  type Read,
  readView,
} from './backlinks-analysis.ts'
import { packageLists, packagePrices, referrerPrices } from './purchases/market.ts'
import { BacklinkPackageQuery, MarketDataOrder } from '@crawlfoundry/contracts/agent/market-data'
import { exactQuery } from './backlinks-paging.ts'
import { readTable, type FetchedLinks, type OtherSources } from './backlinks-table.ts'

export {
  thresholds,
  brandLabel,
  anchorKind,
  linkScore,
  pageKey,
  readView,
} from './backlinks-analysis.ts'
export { readTable, type FetchedLinks } from './backlinks-table.ts'

// Rivals compared besides the own website: the most visible confirmed ones of the pool.
// More lines make the comparison unreadable and each one costs a history.
const rivalLimit = 4
// Months of a rival's or the own history bought at once.
export const historyMonths = 24
// Days of a daily series: the longest period and the one before it.
export const seriesDays = 960
// Pages of a thousand rows a view reads of one list. More stays saved and leaves with an
// export, page by page.
const readPages = 10

// ---------------------------------------------------------------- service

async function marketOf(tx: Tx, s: Scope): Promise<Market> {
  const { market, language } = await marketAccess.siteMarket(tx, s)
  return { market, language, device: 'desktop', engine: 'google', location: null }
}

// The website itself as a target of link data.
const ownTarget = (s: Scope) => marketDomain(s.domain)

type Exact = 'table' | 'target' | 'referrer' | 'anchor' | 'to' | 'part' | 'rest'
async function load(
  tx: Tx,
  s: Scope,
  query: BacklinkQuery & Partial<Pick<BacklinkTableQuery, Exact>>,
  extra: readonly string[] = [],
) {
  const at = query.at && query.at < today() ? query.at : today()
  const { domain, referrer, anchor, to, table } = query
  // What comes after the parts needs the head of the long list only.
  const part = query.part ?? (query.rest && 1)
  // Domains of a target count the list of all links alone.
  const single = table === 'links' || (table === 'domains' && !query.target)
  // With a referring domain all of its links come, so they can be counted against the supplier's.
  const rows = exactQuery(query)
    ? await backlinks.matchingLinks(
        ...[tx, s, domain, at],
        referrer
          ? { referrer: domainKey(referrer) ?? referrer }
          : { anchor, to: to && new URL(to).href },
      )
    : [
        ...(await backlinks.linkDocuments(tx, s, [domain], at, 4, { depth: readPages, part })),
        ...(await backlinks.linkDocuments(tx, s, extra, at, 4)),
        ...(single && !part ? await backlinks.linkSelections(tx, s, domain, at) : []),
      ]
  const data = sort(rows, domain)
  // A part of the domains names their saved links as the view does.
  if (table === 'domains' && part) {
    const { links, lost, selected } = sort(
      [
        ...(await backlinks.linkDocuments(tx, s, [domain], at, 4, { depth: readPages })),
        ...(await backlinks.linkSelections(tx, s, domain, at)),
      ].filter(({ kind }) => kind === 'marketLinks'),
      domain,
    )
    Object.assign(data, { links, lost, selected })
  }
  const read: Read = {
    domain: query.domain,
    own: query.domain === ownTarget(s),
    at,
    window: windowEnding(Date.parse(at) - dayMs, query.span),
    data,
  }
  // A part of the links leaves out what a newer list knows better. That list comes after the parts.
  const apart =
    table === 'links' && part
      ? sort(await backlinks.linksBeside(tx, s, domain, at, !query.rest), domain)
      : undefined
  return { read, rows, apart }
}

export async function fetchedFor(
  tx: Tx,
  s: Scope,
  { domain, target }: { domain: string; target: MarketTarget },
  to: string,
): Promise<FetchedLinks[]> {
  const kind = 'targetLinkReport'
  const saved = await domainProfile.targetDocuments(tx, s, { domain, kind, key: targetKey(target), to })
  return saved.flatMap(({ id, body }) => {
    const list = TargetLinkReportDocument.safeParse(body).data
    if (!list || list.domain !== domain) return []
    const { date, partial, total, report } = list
    return [{ id, type: report.type, date, partial, total, rows: report.rows }]
  })
}

const ordered = (entries?: ReadonlyMap<string, unknown>) =>
  entries && [...entries].sort(([a], [b]) => a.localeCompare(b))

const linkMarksOf = async (tx: Tx, s: Scope) =>
  new Map((await marketMarks.linkMarks(tx, s)).map((mark) => [mark.domain, mark]))

async function rivalsOf(tx: Tx, s: Scope) {
  const pool = await competitors.confirmed(tx, s)
  return pool
    .toSorted(
      (a, b) => b.visibility - a.visibility || b.overlap - a.overlap || a.host.localeCompare(b.host),
    )
    .map((row) => row.host.replace(/^www\./u, ''))
    .filter(
      (host) =>
        !(platformHosts as readonly string[]).includes(host) &&
        !belongsTo(host, ownTarget(s)) &&
        !belongsTo(ownTarget(s), host),
    )
    .filter((host, i, list) => list.indexOf(host) === i)
    .slice(0, rivalLimit)
}

// ---------------------------------------------------------------- entry

const sourceOf: Record<string, BacklinkSource> = {
  linkTotals: 'profile',
  linkDays: 'profile',
  linkChanges: 'profile',
  linkHistory: 'profile',
  referrers: 'domains',
  links: 'links',
  lostLinks: 'links',
  bestLinks: 'links',
  sourceLinks: 'links',
  anchors: 'anchors',
  linkPages: 'anchors',
}
const sourceOrder: BacklinkSource[] = ['profile', 'domains', 'links', 'anchors', 'rivals']
const checkLimit = 100
const importLimit = 24

const EmptyImport = z.strictObject({ sites: z.tuple([]), links: z.tuple([]), pages: z.tuple([]) })
const SavedImport = z.object({
  sites: z.array(z.object({ domain: z.string(), pages: z.number().nullable() })),
  links: z.array(z.object({ from: z.string(), seen: z.string().nullable() })),
  pages: z.array(z.object({ url: z.string(), links: z.number(), domains: z.number().nullable() })),
})

type Visits = Awaited<ReturnType<typeof backlinks.visitorReferrers>>
// What Search Console and the visitors know of the own website, by registrable domain.
async function otherSources(tx: Tx, s: Scope, visits?: Visits) {
  const imports = (await backlinks.searchImports(tx, s, importLimit)).flatMap((row) => {
    const body = SavedImport.safeParse(row.body)
    return body.success ? [{ day: row.day, at: row.created_at, ...body.data }] : []
  })
  const visitor = visits === undefined ? await backlinks.visitorReferrers(tx, s) : visits
  return {
    ...{ imports, visitor, search: searchSource(imports) },
    visits: visitSource(visitor?.rows ?? [], s.domain, visitor?.period.to ?? null),
  }
}
// The own website's three sources, each keyed by registrable domain.
async function ownSources(tx: Tx, s: Scope, visits?: Visits) {
  const { read } = await load(tx, s, { domain: ownTarget(s), span: 30 })
  const current = newest(read.data.reports.referrers, read.at)
  const previous = current && before(read.data.reports.referrers, current.date)
  const entries: LinkEntry[] = []
  if (current) {
    const live = new Set(current.report.rows.map((row) => row.domain))
    for (const row of current.report.rows)
      entries.push({
        domain: row.domain,
        authority: authorityOf(row.rank),
        links: row.links,
        first: row.first ?? null,
        seen: current.date,
        state: row.first && row.first >= read.window.current.from ? 'new' : 'active',
        lostAt: null,
      })
    // Lists cut by the supplier's row limit cannot prove a loss.
    if (previous && !previous.partial && !current.partial)
      for (const row of previous.report.rows)
        if (!live.has(row.domain))
          entries.push({
            domain: row.domain,
            authority: authorityOf(row.rank),
            links: row.links,
            first: row.first ?? null,
            seen: previous.date,
            state: 'lost',
            lostAt: current.date,
          })
  }
  return {
    searchConnected: await backlinks.sourceConnected(tx, s, 'googleSearch'),
    linkDate: current?.date ?? null,
    excerpt: current?.excerpt,
    links: linkSource(entries),
    ...(await otherSources(tx, s, visits)),
  }
}
type OwnSources = Awaited<ReturnType<typeof ownSources>>
const originsOf = (own: OwnSources, key: string): BacklinkOrigin[] => [
  ...(own.links.has(key) ? (['links'] as const) : []),
  ...(own.search.has(key) ? (['search'] as const) : []),
  ...(own.visits.has(key) ? (['visits'] as const) : []),
]

// A program reads the hosts visitors came from with its right to the visitors.
const visitorsFor = async (db: Database, actor: Principal, id: WorkspaceId) =>
  actor.kind === 'session'
    ? undefined
    : await across(actor, 'visitors', (reader) =>
        moduleQuery('monitoring', db, reader, id, z.custom<Visits>(), (tx, s) =>
          backlinks.visitorReferrers(tx, s),
        ),
      )

async function clickedPages(tx: Tx, s: Scope, span: BacklinkQuery['span']) {
  const saved = await measuredReports.report(tx, s, 'googleSearch', span)
  const pages =
    saved?.report?.kind === 'search'
      ? saved.report.groups.page
      : saved?.period?.kind === 'search'
        ? saved.period.breakdown?.groups.page
        : undefined
  return [...searchPageMap(pages ?? [])].flatMap(([key, page]) => (page.clicks > 0 ? [key] : []))
}

export function backlinkService(db: Database, supplier?: SupplierSource) {
  return {
    view(actor: Principal, id: WorkspaceId, input: BacklinkQuery) {
      const query = BacklinkQuery.parse(input)
      const { clicked } = query
      const stored = clicked === 'stored'
      if (stored && actor.kind !== 'session') throw new Fault('forbidden')
      const features = stored ? (['backlinks', 'googleSearch'] as const) : 'backlinks'
      return moduleQuery(features, db, actor, WorkspaceId.parse(id), BacklinkView, async (tx, s) => {
        const own = query.domain === ownTarget(s)
        if (stored && (!own || query.at)) throw new Fault('invalid_request')
        const rivals = own ? await rivalsOf(tx, s) : []
        const { read, rows } = await load(tx, s, query, rivals)
        const market = await marketOf(tx, s)
        const view = readView(read, market, s.site)
        if (clicked && own && (view.modules.links || view.modules.linkPages)) {
          const keys = stored ? await clickedPages(tx, s, query.span) : clicked
          view.unlinked = keys.length
            ? unmatchedPages(keys, await backlinks.savedTargets(tx, s, query.domain, read.at))
            : []
        }
        const line = (domain: string) => ({
          ...{ domain, own: domain === ownTarget(s) },
          ...monthLine(sort(rows, domain), read.at),
        })
        const states = await backlinks.linkDays(tx, s, query.domain)
        // A failed part counts while nothing newer of it was saved.
        const failed = []
        for (const domain of [query.domain, ...rivals]) {
          const saved = sort(rows, domain).reports
          for (const row of await backlinks.linkFailures(tx, s, domain)) {
            const module = BacklinkModule.safeParse(row.module).data
            if (!module) continue
            const day = new Date(row.at).toISOString().slice(0, 10)
            const last =
              domain === query.domain
                ? view.modules[module]
                : module === 'links'
                  ? undefined
                  : saved[module][0]?.date
            if (last && last >= day) continue
            failed.push({
              domain,
              module,
              reason: MarketFailure.safeParse(row.failure).data ?? null,
              ...(row.supplier && { supplier: row.supplier }),
              at: row.at,
            })
          }
        }
        return {
          ...view,
          opened:
            (await domainProfile.opened(tx, s, query.domain)).find((o) => o.surface === 'backlinks')
              ?.first_at ?? null,
          failed: failed.slice(0, 60),
          states: states.flatMap(({ date, modules }) => {
            const known = modules.flatMap((m) => BacklinkModule.safeParse(m).data ?? [])
            return date <= today() && known.length ? [{ date, modules: known }] : []
          }),
          rivals: own ? [line(query.domain), ...rivals.map(line)] : [],
        }
      })
    },
    // Every saved fetch of the website across all checked domains, newest first,
    // with the modules, the domain count, the link strength and the charged amount.
    checks(actor: Principal, id: WorkspaceId) {
      return moduleQuery(
        'backlinks',
        db,
        actor,
        WorkspaceId.parse(id),
        BacklinkChecks,
        async (tx, s) => {
          const states = (await backlinks.linkStates(tx, s, checkLimit)).filter(
            (st) => st.date <= today(),
          )
          const canManage = await marketAccess.manages(tx, s)
          const market = await marketOf(tx, s)
          const byDomain = group(states, (st) => st.domain)
          const figures = new Map<string, { domains: number | null; score: number | null }>()
          for (const [domain, list] of byDomain) {
            const rows = await backlinks.linkDocuments(tx, s, [domain], today(), list.length + 1)
            const data = sort(rows, domain)
            for (const st of list) {
              const view = readView(
                {
                  domain,
                  own: marketDomain(domain) === ownTarget(s),
                  at: st.date,
                  window: windowEnding(Date.parse(st.date) - dayMs, 30),
                  data,
                },
                market,
                s.site,
              )
              const listed = view.map.filter((row) => row.state !== 'lost').length
              figures.set(domain + '\n' + st.date, {
                domains: view.totals?.domains ?? (view.modules.referrers ? listed : null),
                score: view.score?.total ?? null,
              })
            }
          }
          const seen = new Set<string>()
          return {
            workspaceId: s.site,
            domain: s.domain,
            rivals: await rivalsOf(tx, s),
            canManage,
            checks: states.map((st) => {
              const latest = !seen.has(st.domain)
              seen.add(st.domain)
              const figure = figures.get(st.domain + '\n' + st.date)
              return {
                domain: st.domain,
                date: st.date,
                own: marketDomain(st.domain) === ownTarget(s),
                latest,
                sources: sourceOrder.filter((src) => st.modules.some((m) => sourceOf[m] === src)),
                domains: figure?.domains ?? null,
                score: figure?.score ?? null,
                costCents: canManage && st.cents ? st.cents : null,
              }
            }),
          }
        },
      )
    },
    // Puts one saved fetch into the trash. Only people who manage the website can.
    removeCheck(actor: Principal, id: WorkspaceId, input: BacklinkCheckRemoval) {
      const { domain, date, target } = BacklinkCheckRemoval.parse(input)
      return moduleCommand('backlinks', db, actor, WorkspaceId.parse(id), async (tx, s) => {
        if (!(await marketAccess.manages(tx, s))) throw new Fault('forbidden')
        const lists = await backlinks.linkStateItems(tx, s, domain, date, target && targetKey(target))
        if (!lists.length) throw new Fault('not_found')
        const entries: string[] = []
        for (const { item } of lists) {
          const gone = await trash.put(tx, s, 'backlinks.snapshot', item)
          if ('error' in gone) throw new Fault(gone.error)
          entries.push(gone.id)
        }
        const removed = lists.reduce((sum, { documents }) => sum + documents, 0)
        return BacklinkCheckRemoved.parse({ workspaceId: s.site, domain, date, removed, trash: entries })
      })
    },
    // The own website's referring domains across its sources, each exactly once.
    async merged(actor: Principal, id: WorkspaceId, input: BacklinkMergedQuery) {
      const query = BacklinkMergedQuery.parse(input)
      const visits = await visitorsFor(db, actor, id)
      return moduleQuery(
        'backlinks',
        db,
        actor,
        WorkspaceId.parse(id),
        BacklinkMerged,
        async (tx, s) => {
          const own = await ownSources(tx, s, visits === 'no_right' ? null : visits)
          const rows = mergeSources(own.links, own.search, own.visits)
          const newestImport = own.imports[0]
          return {
            workspaceId: s.site,
            domain: s.domain,
            sources: {
              links: {
                date: own.linkDate,
                domains: own.links.size,
                ...(own.excerpt && { excerpt: own.excerpt }),
              },
              search: {
                connected: own.searchConnected,
                date: newestImport?.day ?? null,
                first: own.imports.at(-1)?.day ?? null,
                imports: own.imports.length,
                domains: own.search.size,
              },
              visits: {
                connected: !!own.visitor,
                ...(visits === 'no_right' && { denied: true as const }),
                metric: own.visitor?.metric ?? null,
                from: own.visitor?.period.from ?? null,
                to: own.visitor?.period.to ?? null,
                domains: own.visits.size,
                visits: [...own.visits.values()].reduce((n, v) => n + v.visits, 0),
              },
            },
            overlap: overlapOf(rows, own.links.size, own.search.size, own.visits.size),
            ...mergedPage(rows, query),
          }
        },
      )
    },
    // Every domain known to link to the website now, the one with the most links first.
    linking(actor: Principal, id: WorkspaceId) {
      const Linking = z.custom<{
        measured: boolean
        rows: { domain: string; links: number | null }[]
      }>()
      return moduleQuery('backlinks', db, actor, WorkspaceId.parse(id), Linking, async (tx, s) => {
        const known = await ownSources(tx, s, null)
        const rows = mergeSources(known.links, known.search, new Map())
          .filter(({ state }) => state !== 'lost')
          .toSorted((a, b) => (b.links ?? 0) - (a.links ?? 0) || a.domain.localeCompare(b.domain))
          .map(({ domain, links }) => ({ domain, links }))
        return { measured: known.linkDate !== null || known.imports.length > 0, rows }
      })
    },
    // Reads or saves one Search Console link export of the own website. Free, no supplier.
    importSearch(actor: Principal, id: WorkspaceId, input: SearchLinkImport) {
      const value = SearchLinkImport.parse(input)
      if (value.date > today()) throw new Fault('invalid_request')
      const run = async (tx: Tx, s: Scope) => {
        const own = domainKey(s.domain)
        if (
          value.pages.some((p) => !belongsTo(new URL(p.url).hostname, s.domain)) ||
          value.links.some((l) => domainKey(l.from) === own)
        )
          throw new Fault('invalid_request')
        const previous = await backlinks.searchImportDay(tx, s, value.date)
        if (previous.trashed) throw new Fault('conflict')
        const prior = previous.body
          ? SearchLinkImport.safeParse({
              ...previous.body,
              date: value.date,
              preview: true,
            }).data
          : undefined
        if (previous.body !== null && !prior && !EmptyImport.safeParse(previous.body).success)
          throw new Fault('conflict')
        const sites = (value.sites.length ? value.sites : (prior?.sites ?? [])).filter(
          (row) => domainKey(row.domain) !== own,
        )
        const body = {
          sites,
          links: value.links.length ? value.links : (prior?.links ?? []),
          pages: value.pages.length ? value.pages : (prior?.pages ?? []),
        }
        const fresh = searchSource([{ day: value.date, ...body }])
        const known = await ownSources(tx, s)
        const origins = (key: string) => originsOf(known, key)
        const keys = [...fresh.keys()]
        const added = keys.filter((key) => !origins(key).length).length
        if (!value.preview) {
          // A connection comes with the right to write, which SQL checks again.
          if (actor.kind === 'session' && !(await marketAccess.manages(tx, s)))
            throw new Fault('forbidden')
          await backlinks.saveSearchImport(tx, s, value.date, body, keys.length)
        }
        return SearchLinkReceipt.parse({
          workspaceId: s.site,
          domain: s.domain,
          date: value.date,
          saved: !value.preview,
          links: body.links.length,
          domains: keys.length,
          added,
          known: keys.length - added,
          sample: [...fresh.entries()]
            .toSorted((a, b) => (b[1].pages ?? 0) - (a[1].pages ?? 0))
            .slice(0, 8)
            .map(([domain, row]) => ({
              domain,
              pages: row.pages,
              targets: sites.find((x) => domainKey(x.domain) === domain)?.targets ?? null,
              known: origins(domain),
            })),
        })
      }
      return value.preview
        ? moduleQuery('backlinks', db, actor, WorkspaceId.parse(id), SearchLinkReceipt, run)
        : moduleCommand('backlinks', db, actor, WorkspaceId.parse(id), run)
    },
    async table(
      actor: Principal,
      id: WorkspaceId,
      input: BacklinkTableQuery,
      options?: { file: boolean },
    ) {
      const query = BacklinkTableQuery.parse(input)
      const { target } = query
      const listed = query.table === 'domains' && !target
      const visits = listed ? await visitorsFor(db, actor, id) : null
      let ownDomain = false
      const table = await moduleQuery(
        'backlinks',
        db,
        actor,
        WorkspaceId.parse(id),
        BacklinkTable,
        async (tx, s) => {
          const { read, apart } = await load(tx, s, query)
          // Source marks of the own website: which other sources know the domain too.
          ownDomain = read.own
          const own = listed && ownDomain
          if (!own && (query.origin || query.others)) throw new Fault('invalid_request')
          const sources =
            own &&
            (!query.at || query.others || !!query.origin) &&
            (await otherSources(tx, s, visits === 'no_right' ? null : visits))
          const others: OtherSources | false = sources && {
            search: sources.search,
            visits: sources.visits,
          }
          // A page the view does not read can name a domain too.
          if (others && query.others && newest(read.data.reports.referrers, read.at)?.excerpt) {
            const hosts = [...others.search.keys(), ...others.visits.keys()]
            others.beyond = await backlinks.namedDomains(tx, s, query.domain, read.at, hosts)
          }
          const fetched = target && (await fetchedFor(tx, s, { ...query, target }, read.at))
          const totals = target ? undefined : newest(read.data.reports.linkTotals, read.at)
          const all = totals?.report.rows[0]
          const marks = query.table === 'domains' ? await linkMarksOf(tx, s) : undefined
          const version = await backlinks.listVersion(
            tx,
            s,
            query.domain,
            read.at,
            target && (query.table === 'anchors' || query.table === 'domains') ? 'links' : query.table,
          )
          return {
            listId: digest(
              JSON.stringify([
                s.site,
                read.at,
                query.table,
                version,
                fetched,
                ordered(marks),
                others && ordered(others.search),
                others && ordered(others.visits),
              ]),
            ),
            ...readTable({
              ...read,
              query,
              workspaceId: s.site,
              ...(fetched && { fetched }),
              ...(marks && { marks }),
              ...(others && { others }),
              ...(apart && { apart }),
            }),
            ...(own && visits === 'no_right' && { denied: true as const }),
            ...(all && {
              overview: {
                ...{ date: totals.date, domains: all.domains ?? null, links: all.links },
                brokenPages: all.brokenPages ?? null,
              },
            }),
          }
        },
      )
      if (ownDomain && !options?.file) await suggestRedirects(db, actor, id, table)
      return table
    },
    packages(actor: Principal, id: WorkspaceId, input: BacklinkPackageQuery) {
      const { domain, packages, rows, referrer } = BacklinkPackageQuery.parse(input)
      return moduleQuery('backlinks', db, actor, id, MarketDataOrder, async (tx, s) => {
        // A list of one source always covers the whole registrable domain.
        const source = referrer && domainKey(referrer)
        if (referrer && (!source || source === domainKey(domain))) throw new Fault('invalid_request')
        const rivals =
          packages.includes('competition') && domain === ownTarget(s) ? await rivalsOf(tx, s) : []
        if (packages.includes('competition') && !rivals.length) throw new Fault('not_found')
        const lists = packageLists(domain, rivals, packages, source)
        return { market: await marketOf(tx, s), lists, rows: rows ?? null, fresh: false }
      })
    },
    // What each package holds and would cost, for people and programs.
    packageStates(actor: Principal, id: WorkspaceId, input: { domain: string }) {
      const { domain } = BacklinkQuery.pick({ domain: true }).parse(input)
      const States = z.array(BacklinkPackagePrice)
      return moduleQuery('backlinks', db, actor, WorkspaceId.parse(id), States, async (tx, s) => {
        const rivals = domain === ownTarget(s) ? await rivalsOf(tx, s) : []
        return packagePrices(tx, s, domain, rivals, await marketOf(tx, s), supplier)
      })
    },
    // What the single links of some linking domains would cost, as the page offers them by row.
    linkPrices(actor: Principal, id: WorkspaceId, input: ReferrerPriceQuery) {
      const { domain, referrers } = ReferrerPriceQuery.parse(input)
      const wanted = new Set(referrers.flatMap((referrer) => domainKey(referrer) ?? []))
      wanted.delete(domainKey(domain) ?? domain)
      return moduleQuery(
        'backlinks',
        db,
        actor,
        WorkspaceId.parse(id),
        ReferrerPrices,
        async (tx, s) => ({
          ...{ workspaceId: s.site, domain, canBuy: (await settings.preferences(tx, s)).canBuy },
          rows: await referrerPrices(tx, s, domain, [...wanted], await marketOf(tx, s), supplier),
        }),
      )
    },
    prices(actor: Principal, id: WorkspaceId, input: { domain: string }, includePreview = false) {
      const { domain } = BacklinkQuery.pick({ domain: true }).parse(input)
      return moduleQuery(
        'backlinks',
        db,
        actor,
        WorkspaceId.parse(id),
        BacklinkPrices,
        async (tx, s) => {
          const market = await marketOf(tx, s)
          const { canBuy } = await settings.preferences(tx, s)
          const day = today()
          let direct = false
          const linked = await agentPurchases.throughConnect(tx)
          const selectionOf = (target: string) => ({
            kind: 'marketLinks' as const,
            domain: target,
            market,
            from: day,
            to: day,
            page: 1,
          })
          // A link history only buys the months after the stored ones.
          const rivals = domain === ownTarget(s) ? await rivalsOf(tx, s) : []
          const months = new Map<string, StoredMonths | undefined>()
          for (const target of [domain, ...rivals])
            months.set(
              target,
              await storedMonths(
                tx,
                s,
                { selection: selectionOf(target), report: { type: 'linkHistory' } },
                supplier,
              ),
            )
          const part = (target: string, module: BacklinkModule, rows?: number): BacklinkPart[] => {
            const selection = selectionOf(target)
            const price = previewMarket(
              s,
              {
                selection,
                refresh: true,
                ...(module !== 'links' && { report: { type: module } }),
                ...(rows !== undefined && { rows }),
              },
              supplier,
              module === 'linkHistory' ? months.get(target) : undefined,
            )
            if (!price) return []
            direct ||= price.direct && !linked
            return [
              {
                domain: target,
                module,
                rows: price.rows,
                maximumCents: price.maximumCents,
                ...(canBuy && includePreview && { previewId: price.previewId }),
              },
            ]
          }
          // Rows a list module returns at most, as the supplier's offer states it.
          const list = (module: BacklinkModule) => part(domain, module)
          const groups: [BacklinkSource, BacklinkPart[]][] = [
            [
              'profile',
              [
                ...part(domain, 'linkTotals'),
                ...part(domain, 'linkDays', seriesDays),
                ...part(domain, 'linkChanges', seriesDays),
                ...part(domain, 'linkHistory', historyMonths),
              ],
            ],
            ['domains', list('referrers')],
            ['links', list('links')],
            ['anchors', [...list('anchors'), ...list('linkPages')]],
          ]
          // Competitors by month, and on request daily with gained and lost.
          let detail: BacklinkPart[] = []
          if (domain === ownTarget(s)) {
            groups.push(['rivals', rivals.flatMap((rival) => part(rival, 'linkHistory', historyMonths))])
            detail = rivals.flatMap((rival) => [
              ...part(rival, 'linkDays', seriesDays),
              ...part(rival, 'linkChanges', seriesDays),
            ])
          }
          return {
            workspaceId: s.site,
            domain,
            market,
            canBuy,
            direct,
            packages: await packagePrices(tx, s, domain, rivals, market, supplier),
            withheld: (await backlinks.linksWithheld(tx, s, domain)).flatMap(
              ({ module }) => BacklinkModule.safeParse(module).data ?? [],
            ),
            sources: groups
              .filter(([, parts]) => parts.length > 0)
              .map(([id, parts]) => {
                const listed = parts.filter((p) =>
                  ['referrers', 'links', 'anchors', 'linkPages'].includes(p.module),
                )
                return {
                  id,
                  parts,
                  maximumCents: parts.reduce((sum, p) => sum + p.maximumCents, 0),
                  rows: listed.length ? Math.min(...listed.map((p) => p.rows)) : null,
                  detail: id === 'rivals' ? detail : [],
                }
              }),
          }
        },
      )
    },
  }
}
