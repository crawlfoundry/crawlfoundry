import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { strongFrom } from '@crawlfoundry/contracts/backlink-check'
import {
  BacklinkCheckRemoval,
  BacklinkCheckRemoved,
  BacklinkChecks,
  BacklinkMerged,
  BacklinkMergedQuery,
  BacklinkModule,
  MarketFailure,
  BacklinkPrices,
  SearchLinkImport,
  SearchLinkReceipt,
  domainKey,
  type BacklinkOrigin,
  BacklinkQuery,
  BacklinkTable,
  BacklinkTableQuery,
  BacklinkView,
  type BacklinkPart,
  type BacklinkSource,
  type LinkFlag,
  type LinkState,
} from '@crawlfoundry/contracts/backlinks'
import { belongsTo, type MarketLink } from '@crawlfoundry/contracts/documents'
import { TargetLinkReportDocument } from '@crawlfoundry/contracts/market-reports'
import type { TargetLink, TargetLinkReportType } from '@crawlfoundry/contracts/target-report'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { inTarget, targetKey, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import { windowEnding } from '@crawlfoundry/contracts/monitoring'
import { platformHosts } from '@crawlfoundry/contracts/competitors'
import {
  agentPurchases,
  backlinks,
  competitors,
  domainProfile,
  marketAccess,
  marketMarks,
  settings,
  trash,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { z } from 'zod'
import { Fault } from './access.ts'
import { across } from './market-access.ts'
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
  shift,
  authorityOf,
  thresholds,
  type Report,
  sort,
  group,
  newest,
  before,
  anchorKind,
  type Read,
  readView,
} from './backlinks-analysis.ts'

export {
  thresholds,
  brandLabel,
  anchorKind,
  linkScore,
  pageKey,
  readView,
} from './backlinks-analysis.ts'

// Rivals compared besides the own website: the most visible confirmed ones of the pool.
// More lines make the comparison unreadable and each one costs a history.
const rivalLimit = 4
// Months of a rival's or the own history bought at once.
export const historyMonths = 24
// Days of a daily series: the longest period and the one before it.
export const seriesDays = 960

// ---------------------------------------------------------------- tables

// Pages of a thousand rows a view reads of one list. More stays saved and leaves with an
// export, page by page.
const readPages = 10

// A list fetched for the asked part of the domain alone.
export type FetchedLinks = {
  id: string
  type: TargetLinkReportType
  date: string
  partial: boolean
  total?: number | undefined
  rows: TargetLink[]
}
type TableRead = Read & {
  query: z.output<typeof BacklinkTableQuery>
  workspaceId: WorkspaceId
  fetched?: FetchedLinks[]
  marks?: ReadonlyMap<string, { flag: LinkFlag | null; note: string | null }>
}
const search = (text: string, ...values: (string | null | undefined)[]) =>
  !text || values.some((value) => value?.toLowerCase().includes(text.toLowerCase()))

function paged<T>(
  rows: T[],
  query: TableRead['query'],
  filters: Record<string, (row: T) => boolean>,
  keys: Record<string, (row: T) => number | string | null>,
  text: (row: T) => (string | null | undefined)[],
  fallback: string,
) {
  const counts = Object.fromEntries(
    Object.entries(filters).map(([id, test]) => [id, rows.filter(test).length]),
  )
  const matching = rows.filter(
    (row) => (filters[query.filter] ?? (() => true))(row) && search(query.text, ...text(row)),
  )
  const key = keys[query.sort ?? fallback] ?? keys[fallback]
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
  const sorted = key
    ? matching
        .map((row) => ({ row, value: key(row) }))
        .toSorted((a, b) => {
          if (a.value === null || b.value === null)
            return Number(a.value === null) - Number(b.value === null)
          const delta =
            typeof a.value === 'number' && typeof b.value === 'number'
              ? a.value - b.value
              : collator.compare(String(a.value), String(b.value))
          return query.descending ? -delta : delta
        })
        .map(({ row }) => row)
    : matching
  // A part of an export comes at once.
  const size = query.part ? 1000 : query.size
  const pages = Math.max(1, Math.ceil(sorted.length / size))
  const page = query.part ? 1 : Math.min(query.page, pages)
  return {
    page,
    size,
    total: sorted.length,
    counts,
    rows: sorted.slice((page - 1) * size, page * size),
  }
}

function linkRow(link: MarketLink | TargetLink, state: LinkState) {
  return {
    from: link.from,
    to: link.to,
    ...('fromCut' in link && link.fromCut && { fromCut: link.fromCut }),
    ...('toCut' in link && link.toCut && { toCut: link.toCut }),
    anchor: link.anchor,
    follow: link.follow,
    attributes: link.attributes ?? [],
    type: link.type ?? null,
    position: link.position ?? null,
    authority: link.authority ? Math.round((link.authority.value / link.authority.max) * 100) : null,
    domainAuthority: authorityOf(link.domainRank),
    first: link.first,
    seen: link.seen ?? null,
    state,
    status: link.status ?? null,
    spam: link.spam ?? null,
    title: link.title ?? null,
    before: link.before ?? null,
    after: link.after ?? null,
    outbound: link.outbound ?? null,
    country: link.country ?? null,
  }
}

type LinkRow = ReturnType<typeof linkRow>
// Referring domains and anchor texts of one folder or page. The supplier's own lists
// count the whole domain, so these are counted from the saved links of the target.
// A list with one link per domain cannot say how many there are.
function targetDomains(links: LinkRow[], counted: boolean) {
  return [...group(links, (link) => domainKey(link.from) ?? '')].flatMap(([domain, list]) =>
    domain
      ? [
          {
            domain,
            authority: list.reduce<number | null>(
              (best, { domainAuthority: value }) => (value === null ? best : Math.max(best ?? 0, value)),
              null,
            ),
            links: counted ? list.length : null,
            nofollow: counted ? list.filter((link) => link.follow === false).length : null,
            first: firstOf(list),
            state: 'active' as const,
            spam: null,
            broken: null,
          },
        ]
      : [],
  )
}
function targetAnchors(links: LinkRow[], domain: string) {
  return [...group(links, (link) => link.anchor ?? '')].map(([anchor, list]) => ({
    anchor: anchor || null,
    kind: anchorKind(anchor || null, domain),
    links: list.length,
    domains: new Set(list.map((link) => domainKey(link.from))).size,
    nofollow: list.filter((link) => link.follow === false).length,
    first: firstOf(list),
  }))
}
const firstOf = (links: LinkRow[]) =>
  links.flatMap(({ first }) => (first ? [first] : [])).toSorted()[0] ?? null

export function readTable(read: TableRead): BacklinkTable {
  const { data, at, window, query } = read
  const { target } = query
  const isNew = (first: string | null | undefined) => !!first && first >= window.current.from
  const strongEnough = (authority: number | null) =>
    query.minAuthority === undefined || (authority !== null && authority >= query.minAuthority)
  const head = (
    saved:
      | {
          date: string
          partial: boolean
          total?: number | undefined
          excerpt?: { parts: number; rows: number }
        }
      | undefined,
  ) => ({
    workspaceId: read.workspaceId,
    domain: read.domain,
    date: saved?.date ?? null,
    reported: saved?.partial && saved.total !== undefined ? saved.total : null,
    ...(saved?.excerpt && { excerpt: saved.excerpt }),
  })
  // The list fetched for this part, in the wanted order. A complete list of the domain that
  // is at least as new already holds every row of it.
  const fetchedLinks = (...types: TargetLinkReportType[]) => {
    const list = types.flatMap((type) => read.fetched?.find((item) => item.type === type) ?? [])[0]
    const whole = newest(data.links, at)
    if (!list || (whole && !whole.partial && whole.date >= list.date)) return undefined
    return {
      type: list.type,
      about: {
        ...head({ date: list.date, partial: list.partial, total: list.total }),
        loaded: list.rows.length,
        partial: list.partial,
        fetched: { id: list.id, type: list.type },
      },
      rows: list.rows.map((link) => linkRow(link, isNew(link.first) ? 'new' : 'active')),
    }
  }
  // Lost links are named by the list itself or missing from a newer whole one. The target applies
  // after that comparison.
  const savedLinks = () => {
    const current = newest(data.links, at)
    const previous = current && before(data.links, current.date)
    const key = (link: MarketLink) => link.from + '\n' + link.to
    const gone = current?.gone ?? []
    const named = new Set([...(current?.links ?? []), ...gone].map(key))
    const rows = [
      ...(current?.links.map((link) => linkRow(link, isNew(link.first) ? 'new' : 'active')) ?? []),
      ...gone.map((link) => linkRow(link, 'lost')),
      ...(previous && !previous.partial && !current?.partial
        ? previous.links.filter((link) => !named.has(key(link))).map((link) => linkRow(link, 'lost'))
        : []),
    ]
    return {
      about: {
        ...head(current),
        ...(target && { loaded: current?.links.length ?? 0, partial: !!current?.partial }),
      },
      rows: target ? rows.filter((row) => inTarget(row.to, read.domain, target)) : rows,
    }
  }
  const liveLinks = () => {
    const { about, rows } = savedLinks()
    // An entry counts links of several saved pages, so its list never leaves in parts.
    const { excerpt, ...counted } = about
    return {
      about: { ...counted, reported: about.reported ?? excerpt?.rows ?? null },
      rows: rows.filter((row) => row.state !== 'lost'),
    }
  }
  if (query.table === 'domains') {
    const current = newest(data.reports.referrers, at)
    const previous = current && before(data.reports.referrers, current.date)
    const live = new Set(current?.report.rows.map((row) => row.domain))
    const toRow = (row: Report<'referrers'>['rows'][number], state: LinkState) => ({
      domain: row.domain,
      authority: authorityOf(row.rank),
      links: row.links,
      nofollow: row.nofollow ?? null,
      first: row.first ?? null,
      state,
      spam: row.spam ?? null,
      broken: row.broken ?? null,
    })
    const whole = [
      ...(current?.report.rows.map((row) => toRow(row, isNew(row.first) ? 'new' : 'active')) ?? []),
      ...(previous && !previous.partial && !current?.partial
        ? previous.report.rows.filter((row) => !live.has(row.domain)).map((row) => toRow(row, 'lost'))
        : []),
    ]
    // One link per domain leaves the number of links open.
    type Row = Omit<(typeof whole)[number], 'links'> & {
      links: number | null
      mark?: { flag: LinkFlag | null; note: string | null }
    }
    const own = target && fetchedLinks('targetReferrers', 'targetLinks')
    const links = own ?? (target && liveLinks())
    const rows = (links ? targetDomains(links.rows, own?.type !== 'targetReferrers') : (whole as Row[]))
      .map((row): Row => {
        const mark = read.marks?.get(row.domain)
        return mark ? { ...row, mark: { flag: mark.flag, note: mark.note } } : row
      })
      .filter(
        (row) =>
          strongEnough(row.authority) &&
          (query.maxSpam === undefined || (row.spam !== null && row.spam <= query.maxSpam)) &&
          (query.mark === undefined ||
            (row.mark?.flag ?? null) === (query.mark === 'open' ? null : query.mark)),
      )
    return {
      table: 'domains',
      ...(links ? links.about : head(current)),
      ...paged<Row>(
        rows,
        query,
        {
          all: () => true,
          new: (row) => row.state === 'new',
          lost: (row) => row.state === 'lost',
          // The domains the authority card counts: a lost one is no longer a strong source.
          strong: (row) => row.state !== 'lost' && (row.authority ?? 0) >= strongFrom,
          spam: (row) => (row.spam ?? 0) >= thresholds.spam,
        },
        {
          domain: (row) => row.domain,
          authority: (row) => row.authority,
          links: (row) => row.links,
          first: (row) => row.first,
          spam: (row) => row.spam,
        },
        (row) => [row.domain],
        'links',
      ),
    }
  }
  if (query.table === 'links') {
    const own = target && fetchedLinks('targetLinks', 'targetReferrers')
    const { about, rows: all } = own ?? savedLinks()
    const rows = all.filter((row) => strongEnough(row.authority))
    type Row = (typeof rows)[number]
    return {
      table: 'links',
      ...about,
      ...paged<Row>(
        rows,
        query,
        {
          all: () => true,
          new: (row) => row.state === 'new',
          // A list fetched for a part names no lost link, so a bookmark of them shows all.
          ...(!own && { lost: (row: Row) => row.state === 'lost' }),
          follow: (row) => row.follow === true,
          broken: (row) => (row.status ?? 0) >= 400,
        },
        {
          from: (row) => row.from,
          anchor: (row) => row.anchor,
          to: (row) => row.to,
          authority: (row) => row.authority,
          first: (row) => row.first,
          status: (row) => row.status,
        },
        (row) => [row.from, row.to, row.anchor, row.title],
        'authority',
      ),
    }
  }
  if (query.table === 'anchors') {
    const current = newest(data.reports.anchors, at)
    const whole =
      current?.report.rows.map((row) => ({
        anchor: row.anchor,
        kind: anchorKind(row.anchor, read.domain),
        links: row.links,
        domains: row.domains ?? null,
        nofollow: row.nofollow ?? null,
        first: row.first ?? null,
      })) ?? []
    type Row = (typeof whole)[number]
    // The strongest link per domain does not count anchor texts.
    const links = target && (fetchedLinks('targetLinks') ?? liveLinks())
    const rows: Row[] = links ? targetAnchors(links.rows, read.domain) : whole
    return {
      table: 'anchors',
      ...(links ? links.about : head(current)),
      ...paged<Row>(
        rows,
        query,
        {
          all: () => true,
          ...Object.fromEntries(
            (['brand', 'topic', 'url', 'generic', 'empty'] as const).map((kind) => [
              kind,
              (row: Row) => row.kind === kind,
            ]),
          ),
        },
        {
          anchor: (row) => row.anchor,
          links: (row) => row.links,
          domains: (row) => row.domains,
          first: (row) => row.first,
        },
        (row) => [row.anchor],
        'links',
      ),
    }
  }
  const current = newest(data.reports.linkPages, at)
  const whole =
    current?.report.rows.map((row) => ({
      url: row.url,
      links: row.links,
      domains: row.domains ?? null,
      nofollow: row.nofollow ?? null,
      first: row.first ?? null,
      status: row.status ?? null,
    })) ?? []
  type Row = (typeof whole)[number]
  const rows = target ? whole.filter((row) => inTarget(row.url, read.domain, target)) : whole
  return {
    table: 'pages',
    ...head(current),
    ...(target && { loaded: whole.length, partial: !!current?.partial }),
    ...paged<Row>(
      rows,
      query,
      {
        all: () => true,
        broken: (row) => (row.status ?? 0) >= 400,
        redirect: (row) => (row.status ?? 0) >= 300 && (row.status ?? 0) < 400,
      },
      {
        url: (row) => row.url,
        links: (row) => row.links,
        domains: (row) => row.domains,
        status: (row) => row.status,
      },
      (row) => [row.url],
      'links',
    ),
  }
}

// ---------------------------------------------------------------- service

async function marketOf(tx: Tx, s: Scope): Promise<Market> {
  const { market, language } = await marketAccess.siteMarket(tx, s)
  return { market, language, device: 'desktop', engine: 'google', location: null }
}

// The website itself as a target of link data.
const ownTarget = (s: Scope) => marketDomain(s.domain)

async function load(
  tx: Tx,
  s: Scope,
  query: BacklinkQuery,
  extra: readonly string[] = [],
  part?: number,
) {
  const at = query.at && query.at < today() ? query.at : today()
  const rows = [
    ...(await backlinks.linkDocuments(tx, s, [query.domain], at, 4, { depth: readPages, part })),
    ...(await backlinks.linkDocuments(tx, s, extra, at, 4)),
  ]
  const read: Read = {
    domain: query.domain,
    own: query.domain === ownTarget(s),
    at,
    window: windowEnding(Date.parse(at) - dayMs, query.span),
    data: sort(rows, query.domain),
  }
  return { read, rows }
}

async function fetchedFor(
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
  anchors: 'anchors',
  linkPages: 'anchors',
}
const sourceOrder: BacklinkSource[] = ['profile', 'domains', 'links', 'anchors', 'rivals']
const checkLimit = 100
const importLimit = 24

const SavedImport = z.object({
  sites: z.array(z.object({ domain: z.string(), pages: z.number().nullable() })),
  links: z.array(z.object({ from: z.string(), seen: z.string().nullable() })),
  pages: z.array(z.object({ url: z.string(), links: z.number(), domains: z.number().nullable() })),
})

type Visits = Awaited<ReturnType<typeof backlinks.visitorReferrers>>
// The own website's three sources, each keyed by registrable domain. A part of an export has
// its own rows of the links, so the same part is read here.
async function ownSources(tx: Tx, s: Scope, part?: number, visits?: Visits) {
  const { read } = await load(tx, s, { domain: ownTarget(s), span: 30 }, [], part)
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
  const saved = (await backlinks.searchImports(tx, s, importLimit)).flatMap((row) => {
    const body = SavedImport.safeParse(row.body)
    return body.success ? [{ day: row.day, at: row.created_at, ...body.data }] : []
  })
  const visitor = visits === undefined ? await backlinks.visitorReferrers(tx, s) : visits
  const searchConnected = await backlinks.sourceConnected(tx, s, 'googleSearch')
  return {
    searchConnected,
    linkDate: current?.date ?? null,
    excerpt: current?.excerpt,
    links: linkSource(entries),
    imports: saved,
    search: searchSource(saved),
    visitor,
    visits: visitSource(visitor?.rows ?? [], s.domain, visitor?.period.to ?? null),
  }
}
type OwnSources = Awaited<ReturnType<typeof ownSources>>
const originsOf = (own: OwnSources, key: string): BacklinkOrigin[] => [
  ...(own.links.has(key) ? (['links'] as const) : []),
  ...(own.search.has(key) ? (['search'] as const) : []),
  ...(own.visits.has(key) ? (['visits'] as const) : []),
]

export function backlinkService(db: Database, supplier?: SupplierSource) {
  return {
    view(actor: Principal, id: WorkspaceId, input: BacklinkQuery) {
      const query = BacklinkQuery.parse(input)
      return moduleQuery('backlinks', db, actor, WorkspaceId.parse(id), BacklinkView, async (tx, s) => {
        const rivals = query.domain === ownTarget(s) ? await rivalsOf(tx, s) : []
        const { read, rows } = await load(tx, s, query, rivals)
        const market = await marketOf(tx, s)
        const view = readView(read, market, s.site)
        const since = shift(read.at, -Math.max(query.span, 180))
        const line = (domain: string) => {
          const history = sort(rows, domain).reports.linkHistory[0]
          return {
            domain,
            own: domain === ownTarget(s),
            date: history?.date ?? null,
            points: (history?.report.rows ?? [])
              .filter((row) => row.date >= since)
              .slice(-40)
              .map((row) => ({ date: row.date, domains: row.domains ?? null })),
          }
        }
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
          states: states.flatMap(({ date, modules }) =>
            date <= today()
              ? [{ date, modules: modules.flatMap((m) => BacklinkModule.safeParse(m).data ?? []) }]
              : [],
          ),
          rivals: query.domain === ownTarget(s) ? [line(query.domain), ...rivals.map(line)] : [],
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
      // A program reads the hosts visitors came from with its right to the visitors.
      const visits =
        actor.kind === 'session'
          ? undefined
          : await across(actor, 'visitors', (reader) =>
              moduleQuery('monitoring', db, reader, id, z.custom<Visits>(), (tx, s) =>
                backlinks.visitorReferrers(tx, s),
              ),
            )
      return moduleQuery(
        'backlinks',
        db,
        actor,
        WorkspaceId.parse(id),
        BacklinkMerged,
        async (tx, s) => {
          const own = await ownSources(tx, s, undefined, visits === 'no_right' ? null : visits)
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
        const known = await ownSources(tx, s, undefined, null)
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
        const sites = value.sites.filter((row) => domainKey(row.domain) !== own)
        const body = { sites, links: value.links, pages: value.pages }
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
    table(actor: Principal, id: WorkspaceId, input: BacklinkTableQuery) {
      const query = BacklinkTableQuery.parse(input)
      return moduleQuery('backlinks', db, actor, WorkspaceId.parse(id), BacklinkTable, async (tx, s) => {
        const { read } = await load(tx, s, query, [], query.part)
        const { target } = query
        const fetched = target && (await fetchedFor(tx, s, { ...query, target }, read.at))
        const totals = target ? undefined : newest(read.data.reports.linkTotals, read.at)
        const all = totals?.report.rows[0]
        const table = {
          ...readTable({
            ...read,
            query,
            workspaceId: s.site,
            ...(fetched && { fetched }),
            ...(query.table === 'domains' && { marks: await linkMarksOf(tx, s) }),
          }),
          ...(all && {
            overview: {
              ...{ date: totals.date, domains: all.domains ?? null, links: all.links },
              brokenPages: all.brokenPages ?? null,
            },
          }),
        }
        if (table.table !== 'domains' || query.domain !== ownTarget(s)) return table
        // Source marks of the own website: which other sources know the domain too.
        const own = await ownSources(tx, s, query.part)
        return {
          ...table,
          rows: table.rows.map((row) => {
            const key = domainKey(row.domain)
            return key ? { ...row, origins: originsOf(own, key) } : row
          }),
        }
      })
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
            withheld: (await backlinks.linksWithheld(tx, s, domain)).map(({ module }) =>
              BacklinkModule.parse(module),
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
