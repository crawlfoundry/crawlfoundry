import { z } from 'zod'
import { OrganizationId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  BacklinkMergedQuery,
  backlinkExportKey,
  sameBacklinkList,
  BacklinkTableQuery,
  type BacklinkTable,
  type BacklinkTableName,
} from '@crawlfoundry/contracts/backlinks'
import {
  CompetitorHistoryQuery,
  CompetitorMarketQuery,
  KeywordGapQuery,
  LinkGapQuery,
} from '@crawlfoundry/contracts/competitor-insights'
import {
  DomainChanceQuery,
  DomainChangeQuery,
  DomainHistoryQuery,
  DomainKeywordQuery,
  DomainPageQuery,
  DomainQuery,
} from '@crawlfoundry/contracts/domain-insights'
import type { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import type { ExportLocale } from '@crawlfoundry/contracts/exports'
import { LinkCheckQuery, type LinkCheckReason } from '@crawlfoundry/contracts/link-checks'
import { LinkChangeQuery, UnlinkedPageQuery } from '@crawlfoundry/contracts/link-insights'
import { SuppliedFile, type SuppliedRow } from '@crawlfoundry/contracts/link-report'
import { listLimit } from '@crawlfoundry/contracts/market-insights'
import type { Cell, ColumnKind, Pages } from '@crawlfoundry/contracts/spreadsheet'
import type { Database, Principal } from '@crawlfoundry/database'
import { backlinkService } from './backlinks.ts'
import { checkRows, CheckTable, type CheckRow } from './check-rows.ts'
import { competitorInsightService } from './competitor-insights.ts'
import { domainInsightService } from './domain-insights.ts'
import { domainProfileService } from './domain-profile.ts'
import {
  cursorPages,
  exportSource,
  organizationOf,
  siteOf,
  type ExportColumn,
  type ExportSource,
  type ExportTable,
} from './exports.ts'
import { Fault } from './fault.ts'
import { linkCheckService } from './link-checks.ts'
import { linkInsightService } from './link-insights.ts'
import { moduleQuery } from './modules.ts'
import { linkDataService } from './supplier-links.ts'

// The domain, competitor and backlink views as files (exports.ts). Every page checks access and
// whether the saved lists behind it may leave the website, before a row is written.

type Label = readonly [de: string, en: string]
type Read<R, T> = (row: R) => T | null | undefined
const column =
  (kind: ColumnKind) =>
  <R>(key: string, [de, en]: Label, value: Read<R, Cell>, width?: number): ExportColumn<R> => ({
    ...{ key, label: { de, en }, kind },
    ...(width !== undefined && { width }),
    value: (row) => value(row) ?? null,
  })
const is = {
  plain: column('text'),
  number: column('number'),
  date: column('date'),
  // A code in the file. In Excel people read its name.
  code: <R>(
    key: string,
    [de, en]: Label,
    names: Readonly<Record<string, Label>>,
    code: Read<R, string>,
  ): ExportColumn<R> => ({
    ...{ key, label: { de, en }, kind: 'text' },
    value: (row) => code(row) ?? null,
    shown: (row, locale: ExportLocale) => {
      const value = code(row)
      return value ? (names[value]?.[locale === 'de' ? 0 : 1] ?? value) : null
    },
  }),
}
type Columns<R> = {
  [K in 'plain' | 'number' | 'date']: (
    key: string,
    label: Label,
    value: Read<R, Cell>,
    width?: number,
  ) => ExportColumn<R>
} & {
  code: (
    key: string,
    label: Label,
    names: Readonly<Record<string, Label>>,
    code: Read<R, string>,
  ) => ExportColumn<R>
}
// The rows come first, so every column knows them.
const table = <R>(
  pages: Pages<R>,
  columns: (is: Columns<R>) => ExportColumn<R>[],
  more: Pick<ExportTable<R>, 'file' | 'json' | 'missingLists'> = {},
): ExportTable<R> => ({ ...more, columns: columns(is), pages })
const yesNo = { true: ['Ja', 'Yes'], false: ['Nein', 'No'] } as const satisfies Record<string, Label>
const states = {
  new: ['Neu', 'New'],
  up: ['Gestiegen', 'Up'],
  same: ['Gleich', 'Unchanged'],
  down: ['Gefallen', 'Down'],
  lost: ['Verloren', 'Lost'],
  active: ['Aktiv', 'Active'],
  conflict: ['Widerspruch', 'Conflict'],
  important: ['Wichtig', 'Important'],
  ignored: ['Ignoriert', 'Ignored'],
  present: ['Steht', 'Present'],
  changed: ['Geändert', 'Changed'],
  gone: ['Weg', 'Gone'],
  unreachable: ['Unklar', 'Unclear'],
} as const satisfies Record<string, Label>
// Why nothing can be said about a link.
const unread = {
  denied: ['Zugriff verweigert', 'Access refused'],
  robots: ['Von der Website untersagt', 'Not allowed by the website'],
  unreachable: ['Nicht erreichbar', 'Not reachable'],
  oversize: ['Seite zu groß', 'Page too large'],
  interrupted: ['Unterbrochen', 'Interrupted'],
  unsupported: ['Keine lesbare Seite', 'Not a readable page'],
  busy: ['Überlastet', 'Busy'],
  dns: ['Domain nicht gefunden', 'Domain not found'],
  redirect: ['Weiterleitung', 'Redirect'],
  status: ['Seite meldet einen Fehler', 'Page answers with an error'],
  address: ['Adresse ungültig', 'Address invalid'],
  incomplete: ['Adresse unvollständig gespeichert', 'Address saved incompletely'],
} as const satisfies Record<LinkCheckReason, Label>
const intents = {
  informational: ['Information', 'Informational'],
  navigational: ['Navigation', 'Navigational'],
  commercial: ['Vergleich', 'Commercial'],
  transactional: ['Kauf', 'Transactional'],
} as const satisfies Record<string, Label>
const cents = (value: number | null) => (value === null ? null : value / 100)

type Paging = { limit: number; cursor?: string }
const rowsOf = <R>(read: (paging: Paging) => Promise<{ rows: R[]; nextCursor: string | null }>) =>
  cursorPages(async (cursor) => {
    const { rows: items, nextCursor } = await read({ limit: listLimit, ...(cursor && { cursor }) })
    return { items, nextCursor }
  })
const whole = <R>(read: () => Promise<R[]>) =>
  cursorPages(async () => ({ items: await read(), nextCursor: null }))

type KeywordRow = Awaited<
  ReturnType<ReturnType<typeof domainInsightService>['keywords']>
>['rows'][number]
const keywordColumns: ExportColumn<KeywordRow>[] = [
  is.plain('keyword', ['Keyword', 'Keyword'], (r) => r.phrase, 40),
  is.number('position', ['Position', 'Position'], (r) => r.position),
  is.code('state', ['Bewegung', 'Movement'], states, (r) => r.change?.state),
  is.number('change', ['Veränderung', 'Change'], (r) => r.change?.by),
  is.number('volume', ['Suchvolumen', 'Search volume'], (r) => r.volume),
  is.number('traffic', ['Traffic', 'Traffic'], (r) => r.traffic),
  is.number('difficulty', ['Schwierigkeit', 'Difficulty'], (r) => r.difficulty),
  is.code('intent', ['Suchabsicht', 'Intent'], intents, (r) => r.intent),
  is.number('cpc', ['CPC', 'CPC'], (r) => cents(r.cpcMinor)),
  is.plain('currency', ['Währung', 'Currency'], (r) => r.currency),
  is.plain('url', ['Seite', 'Page'], (r) => r.url, 60),
  is.plain('serp', ['Elemente', 'Result types'], (r) => r.serpTypes.join(', '), 30),
]

function domainExports(db: Database): ExportSource[] {
  const domains = domainInsightService(db, { file: true })
  return [
    exportSource({
      kind: 'domains.keywords',
      filter: z.strictObject(DomainKeywordQuery.shape).omit({ limit: true, cursor: true }),
      open: ({ actor, owner, filter }) =>
        table(
          rowsOf((paging) => domains.keywords(actor, siteOf(owner), { ...filter, ...paging })),
          (is) => [
            ...keywordColumns,
            is.plain('rival', ['Wettbewerber', 'Competitor'], (r) => r.rival, 30),
          ],
        ),
    }),
    exportSource({
      kind: 'domains.opportunities',
      filter: DomainChanceQuery.omit({ limit: true, cursor: true }),
      open: ({ actor, owner, filter }) =>
        table(
          rowsOf((paging) => domains.opportunities(actor, siteOf(owner), { ...filter, ...paging })),
          (is) => [
            ...keywordColumns,
            is.number('gain', ['Möglicher Gewinn', 'Possible gain'], (r) => r.gain),
            is.number('authority_gap', ['Abstand Autorität', 'Authority gap'], (r) => r.authorityGap),
          ],
        ),
    }),
    exportSource({
      kind: 'domains.pages',
      filter: DomainPageQuery.omit({ limit: true, cursor: true }),
      open: ({ actor, owner, filter }) =>
        table(
          rowsOf((paging) => domains.pages(actor, siteOf(owner), { ...filter, ...paging })),
          (is) => [
            is.plain('url', ['Seite', 'Page'], (r) => r.url, 60),
            is.number('keywords', ['Keywords', 'Keywords'], (r) => r.keywords),
            is.number('top10', ['Top 10', 'Top 10'], (r) => r.top10),
            is.number('traffic', ['Traffic', 'Traffic'], (r) => r.traffic),
            is.number('value_usd', ['Wert (USD)', 'Value (USD)'], (r) => r.valueUsd),
            is.number('up', ['Gestiegen', 'Up'], (r) => r.up),
            is.number('down', ['Gefallen', 'Down'], (r) => r.down),
            is.number('links', ['Backlinks', 'Backlinks'], (r) => r.links),
          ],
        ),
    }),
    exportSource({
      kind: 'domains.rivals',
      filter: DomainQuery,
      open: ({ actor, owner, filter }) =>
        table(
          whole(async () => (await domains.market(actor, siteOf(owner), filter)).rivals),
          (is) => [
            is.plain('domain', ['Domain', 'Domain'], (r) => r.domain, 30),
            is.number('shared', ['Gemeinsame Keywords', 'Shared keywords'], (r) => r.shared),
            is.number('position', ['Ø Position', 'Avg. position'], (r) => r.averagePosition),
            is.number('keywords', ['Keywords', 'Keywords'], (r) => r.keywords),
            is.number('traffic', ['Traffic', 'Traffic'], (r) => r.traffic),
          ],
        ),
    }),
    exportSource({
      kind: 'domains.history',
      filter: DomainHistoryQuery,
      open: ({ actor, owner, filter }) =>
        // Search and link figures of the same day share a line.
        table(
          whole(async () => {
            const { search, links } = await domains.history(actor, siteOf(owner), filter)
            type Point = Partial<(typeof search)[number]> & Partial<(typeof links)[number]>
            const days = new Map<string, Point & { day: string }>()
            for (const row of [...search, ...links]) days.set(row.day, { ...days.get(row.day), ...row })
            return [...days.values()].sort((a, b) => a.day.localeCompare(b.day))
          }),
          (is) => [
            is.date('day', ['Tag', 'Day'], (r) => r.day),
            is.number('traffic', ['Traffic', 'Traffic'], (r) => r.traffic),
            is.number('keywords', ['Keywords', 'Keywords'], (r) => r.keywords),
            is.number('value_usd', ['Wert (USD)', 'Value (USD)'], (r) => r.valueUsd),
            is.number('gained', ['Neue Keywords', 'Gained keywords'], (r) => r.gained),
            is.number('lost', ['Verlorene Keywords', 'Lost keywords'], (r) => r.lost),
            is.number('paid_traffic', ['Ads Traffic', 'Paid traffic'], (r) => r.paidTraffic),
            is.number('paid_keywords', ['Ads Keywords', 'Paid keywords'], (r) => r.paidKeywords),
            is.number('domains', ['Verweisende Domains', 'Linking domains'], (r) => r.domains),
            is.number('links', ['Backlinks', 'Backlinks'], (r) => r.links),
            is.number('authority', ['Autorität', 'Authority'], (r) => r.authority),
          ],
        ),
    }),
    exportSource({
      kind: 'domains.changes',
      filter: z.strictObject(DomainChangeQuery.shape).omit({ limit: true, cursor: true }),
      open: ({ actor, owner, filter }) =>
        table(
          rowsOf((paging) => domains.changes(actor, siteOf(owner), { ...filter, ...paging })),
          (is) => [
            is.plain('keyword', ['Keyword', 'Keyword'], (r) => r.phrase, 40),
            is.code('state', ['Bewegung', 'Movement'], states, (r) => r.state),
            is.number('before', ['Vorher', 'Before'], (r) => r.before),
            is.number('after', ['Nachher', 'After'], (r) => r.after),
            is.number('volume', ['Suchvolumen', 'Search volume'], (r) => r.volume),
            is.number('traffic_change', ['Traffic Differenz', 'Traffic change'], (r) => r.trafficChange),
            is.plain('url', ['Seite', 'Page'], (r) => r.url, 60),
          ],
        ),
    }),
  ]
}

function competitorExports(db: Database): ExportSource[] {
  const rivals = competitorInsightService(db, { file: true })
  return [
    exportSource({
      kind: 'competitors.market',
      filter: CompetitorMarketQuery,
      open: ({ actor, owner, filter }) =>
        table(
          whole(async () => (await rivals.market(actor, siteOf(owner), filter)).rows),
          (is) => [
            is.plain('domain', ['Domain', 'Domain'], (r) => r.domain, 30),
            is.code('own', ['Eigene Website', 'Own website'], yesNo, (r) => String(r.own)),
            is.date('day', ['Stand', 'As of'], (r) => r.day),
            is.number('traffic', ['Traffic', 'Traffic'], (r) => r.traffic),
            is.number('keywords', ['Keywords', 'Keywords'], (r) => r.keywords),
            is.number('paid_traffic', ['Ads Traffic', 'Paid traffic'], (r) => r.paidTraffic),
            is.number('value_usd', ['Wert (USD)', 'Value (USD)'], (r) => r.valueUsd),
            is.number('change', ['Veränderung Traffic', 'Traffic change'], (r) => r.change?.traffic),
            is.number('authority', ['Autorität', 'Authority'], (r) => r.authority),
            is.number('domains', ['Verweisende Domains', 'Linking domains'], (r) => r.domains),
            is.number('links', ['Backlinks', 'Backlinks'], (r) => r.links),
          ],
        ),
    }),
    exportSource({
      kind: 'competitors.history',
      filter: CompetitorHistoryQuery,
      open: ({ actor, owner, filter }) =>
        table(
          whole(async () => {
            const { months, lines } = await rivals.history(actor, siteOf(owner), filter)
            return lines.flatMap(({ domain, values }) =>
              months.map((month, i) => ({ month, domain, value: values[i] ?? null })),
            )
          }),
          (is) => [
            is.date('month', ['Monat', 'Month'], (r) => r.month),
            is.plain('domain', ['Domain', 'Domain'], (r) => r.domain, 30),
            is.number('value', ['Wert', 'Value'], (r) => r.value),
          ],
        ),
    }),
    exportSource({
      kind: 'competitors.keyword_gaps',
      filter: KeywordGapQuery.omit({ limit: true, cursor: true }),
      open: async ({ actor, owner, filter }) => {
        const { pages, missing } = await rivals.keywordGapFile(actor, siteOf(owner), filter)
        return table(
          pages,
          (is) => [
            is.plain('keyword', ['Keyword', 'Keyword'], (r) => r.phrase, 40),
            is.number('volume', ['Suchvolumen', 'Search volume'], (r) => r.volume),
            is.number('difficulty', ['Schwierigkeit', 'Difficulty'], (r) => r.difficulty),
            is.code('intent', ['Suchabsicht', 'Intent'], intents, (r) => r.intent),
            is.number('own', ['Eigene Position', 'Own position'], (r) => r.own),
            is.number('rivals', ['Wettbewerber', 'Competitors'], (r) => r.rivals.length),
            is.plain(
              'positions',
              ['Positionen', 'Positions'],
              (r) => r.rivals.map(({ domain, position }) => domain + ' ' + position).join(', '),
              50,
            ),
            is.number('traffic', ['Traffic der Wettbewerber', 'Competitor traffic'], (r) => r.traffic),
          ],
          { json: (r) => r, missingLists: missing },
        )
      },
    }),
    exportSource({
      kind: 'competitors.link_gaps',
      filter: LinkGapQuery.omit({ limit: true, cursor: true }),
      open: ({ actor, owner, filter, missing }) =>
        table(
          rowsOf(async (paging) => {
            const found = await rivals.linkGaps(actor, siteOf(owner), { ...filter, ...paging })
            if (!found.compared.length) missing?.('not_measured')
            return found
          }),
          (is) => [
            is.plain('domain', ['Domain', 'Domain'], (r) => r.domain, 30),
            is.plain('rivals', ['Verlinkt', 'Links to'], (r) => r.rivals.join(', '), 50),
            is.number('authority', ['Autorität', 'Authority'], (r) => r.authority),
            is.number('spam', ['Spam', 'Spam'], (r) => r.spam),
            is.number('links', ['Backlinks', 'Backlinks'], (r) => r.links),
            is.date('first', ['Zuerst gesehen', 'First seen'], (r) => r.first),
            is.code('flag', ['Markierung', 'Mark'], states, (r) => r.flag),
            is.plain('note', ['Notiz', 'Note'], (r) => r.note, 50),
          ],
        ),
    }),
  ]
}

type TableRow<T extends BacklinkTableName> = Extract<BacklinkTable, { table: T }>['rows'][number]
// Every row of one backlink table, as the file of the page has them. A list longer than the view
// comes part by part, then what other saved lists add to it. An entry two of them share leaves once.
async function* tableRows<T extends BacklinkTableName>(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  query: BacklinkTableQuery & { table: T },
) {
  const release = releaseTo(db, actor, site)
  const read = async (paging: { part: number } | { rest: number } | { page: number }) => {
    const table = await backlinkService(db).table(
      actor,
      site,
      { ...query, size: 100, ...paging },
      { file: true },
    )
    const { domain, date, fetched, target = query.target } = { ...table, target: query.target }
    // Domains and anchor texts of a target are counted from links.
    const counted =
      (table.table === 'pages' && table.fromLinks) ||
      (target && (table.table === 'domains' || table.table === 'anchors'))
    if (date)
      await release(
        fetched
          ? { kind: 'targetList', group: 'backlinks', documents: [fetched.id] }
          : { kind: 'backlinks', table: counted ? 'links' : table.table, domain, date },
      )
    return table
  }
  const first = await read({ page: 1 })
  const { parts = 0, rest = 0 } = first.excerpt ?? {}
  const seen = new Set<string>()
  const fresh = (batch: BacklinkTable) => {
    if (!sameBacklinkList(first, batch) || (parts && batch.rows.length !== batch.total))
      throw new Fault('conflict')
    return (batch.rows as TableRow<T>[]).filter((row) => {
      const name = backlinkExportKey(row)
      if (seen.has(name)) return false
      seen.add(name)
      return true
    })
  }
  if (parts) {
    for (let part = 1; part <= parts; part++) yield fresh(await read({ part }))
    for (let more = 1; more <= rest; more++) yield fresh(await read({ rest: more }))
  } else {
    yield fresh(first)
    for (let page = 2; (page - 1) * 100 < first.total; page++) yield fresh(await read({ page }))
  }
}
// The rule for lists behind the older backlink views (data.market_export). A program has read
// every row on its own way already.
const releaseTo = (db: Database, actor: Principal, site: WorkspaceId) => async (query: MarketExport) => {
  if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
  if (actor.kind !== 'session') return
  if (!(await domainProfileService(db).exportDecision(actor, site, query)).allowed)
    throw new Fault('forbidden')
}
const tableFilter = z
  .strictObject(BacklinkTableQuery.shape)
  .omit({ table: true, page: true, size: true, part: true, rest: true })
const first = <R extends { first: string | null }>() =>
  is.date<R>('first', ['Zuerst gesehen', 'First seen'], (r) => r.first)
const count = <R extends { links: number | null }>() =>
  is.number<R>('links', ['Backlinks', 'Backlinks'], (r) => r.links)
const nofollow = <R extends { nofollow: number | null }>() =>
  is.number<R>('nofollow', ['Nofollow', 'Nofollow'], (r) => r.nofollow)
const domainCount = <R extends { domains: number | null }>() =>
  is.number<R>('domains', ['Verweisende Domains', 'Linking domains'], (r) => r.domains)

const checkColumns = {
  domain: is.plain<CheckRow>('domain', ['Domain', 'Domain'], (r) => r.domain, 30),
  url: is.plain<CheckRow>('url', ['Seite', 'Page'], (r) => r.url, 60),
  day: is.date<CheckRow>('day', ['Tag', 'Day'], (r) => r.date),
  from: is.plain<CheckRow>('from', ['Von', 'From'], (r) => r.from, 60),
  to: is.plain<CheckRow>('to', ['Ziel', 'Target'], (r) => r.to, 60),
  anchor: is.plain<CheckRow>('anchor', ['Linktext', 'Anchor text'], (r) => r.anchor, 40),
  follow: is.code<CheckRow>('follow', ['Follow', 'Follow'], yesNo, (r) =>
    typeof r.follow === 'boolean' ? String(r.follow) : null,
  ),
  links: is.number<CheckRow>('links', ['Backlinks', 'Backlinks'], (r) => r.links),
  domains: is.number<CheckRow>('domains', ['Verweisende Domains', 'Linking domains'], (r) => r.domains),
  authority: is.number<CheckRow>('authority', ['Autorität', 'Authority'], (r) =>
    r.rank === undefined ? null : Math.round(r.rank / 10),
  ),
  spam: is.number<CheckRow>('spam', ['Spam', 'Spam'], (r) => r.spam),
  status: is.number<CheckRow>('status', ['Status', 'Status'], (r) => r.status),
  first: is.date<CheckRow>('first', ['Zuerst gesehen', 'First seen'], (r) => r.first),
}
const checkFields = {
  referrers: ['domain', 'authority', 'links', 'spam', 'first'],
  links: ['from', 'to', 'anchor', 'follow', 'first'],
  lostLinks: ['from', 'to', 'anchor', 'follow', 'first'],
  anchors: ['anchor', 'links', 'domains', 'first'],
  linkPages: ['url', 'links', 'domains', 'status', 'first'],
  linkHistory: ['day', 'links', 'domains', 'authority'],
} as const satisfies Record<CheckTable['module'], readonly (keyof typeof checkColumns)[]>
const teamOf = (db: Database, actor: Principal, site: WorkspaceId) =>
  moduleQuery('backlinks', db, actor, site, OrganizationId, (_, s) => Promise.resolve(s.org))
const checkTable = (db: Database, actor: Principal, team: OrganizationId, query: CheckTable) =>
  table(
    checkRows(db, actor, team, query),
    () => checkFields[query.module].map((field) => checkColumns[field]),
    { file: 'domain-check-' + query.number },
  )

function suppliedColumns(part: SuppliedFile['part']): ExportColumn<SuppliedRow>[] {
  const firstSeen = is.date<SuppliedRow>('first_seen', ['Zuerst gesehen', 'First seen'], (r) =>
    'firstSeen' in r ? r.firstSeen : null,
  )
  const anchor = is.plain<SuppliedRow>(
    'anchor',
    ['Ankertext', 'Anchor text'],
    (r) => ('anchor' in r ? r.anchor : null),
    40,
  )
  const links = is.number<SuppliedRow>('links', ['Links', 'Links'], (r) =>
    'backlinks' in r ? r.backlinks : null,
  )
  switch (part) {
    case 'anchors':
      return [anchor, links]
    case 'domains':
      return [
        is.plain('domain', ['Domain', 'Domain'], (r) => ('refdomain' in r ? r.refdomain : null), 30),
        links,
        firstSeen,
      ]
    case 'history':
      return [
        is.date('day', ['Tag', 'Day'], (r) => ('date' in r ? r.date : null)),
        is.number('new', ['Neu', 'New'], (r) => ('new' in r ? r.new : null)),
        is.number('lost', ['Verloren', 'Lost'], (r) => ('lost' in r ? r.lost : null)),
      ]
    case 'links':
      return [
        is.plain('from', ['Von', 'From'], (r) => ('from' in r ? r.from : null), 60),
        is.plain('title', ['Titel', 'Title'], (r) => ('title' in r ? r.title : null), 40),
        is.plain('to', ['Ziel', 'Target'], (r) => ('to' in r ? r.to : null), 60),
        anchor,
        is.number('inlink_rank', ['Stärke', 'Strength'], (r) =>
          'inlink_rank' in r ? r.inlink_rank : null,
        ),
        is.code('follow', ['Follow', 'Follow'], yesNo, (r) =>
          'nofollow' in r && r.nofollow !== null ? String(!r.nofollow) : null,
        ),
        firstSeen,
        is.date('last_visited', ['Zuletzt gesehen', 'Last seen'], (r) =>
          'lastVisited' in r ? r.lastVisited : null,
        ),
      ]
  }
}

function backlinkExports(db: Database): ExportSource[] {
  const links = linkInsightService(db, { file: true })
  return [
    exportSource({
      kind: 'backlinks.second_source',
      filter: SuppliedFile,
      open: async ({ actor, owner, filter }) => {
        const { rows, listId } = await linkDataService(db).file(actor, siteOf(owner), filter)
        return {
          pages: [rows],
          columns: suppliedColumns(filter.part),
          file: 'backlinks-second-' + filter.part,
          supplierList: listId,
        }
      },
    }),
    exportSource({
      kind: 'backlinks.domains',
      filter: tableFilter,
      open: ({ actor, owner, filter }) =>
        table(tableRows(db, actor, siteOf(owner), { ...filter, table: 'domains' }), (is) => [
          is.plain('domain', ['Domain', 'Domain'], (r) => r.domain, 30),
          is.code('state', ['Stand', 'Status'], states, (r) => r.state),
          is.number('authority', ['Autorität', 'Authority'], (r) => r.authority),
          count(),
          nofollow(),
          is.number('spam', ['Spam', 'Spam'], (r) => r.spam),
          first(),
          is.plain('target', ['Beispiel-Zielseite', 'Example target page'], (r) => r.saved?.target, 60),
          is.number('targets', ['Zielseiten', 'Target pages'], (r) => r.saved?.targets),
          is.plain('origins', ['Quellen', 'Sources'], (r) => r.origins?.join(', '), 30),
          is.number('visits', ['Besuche', 'Visits'], (r) => r.visits),
          is.code('flag', ['Markierung', 'Mark'], states, (r) => r.mark?.flag),
          is.plain('note', ['Notiz', 'Note'], (r) => r.mark?.note, 50),
        ]),
    }),
    exportSource({
      kind: 'backlinks.links',
      filter: tableFilter,
      open: ({ actor, owner, filter }) =>
        table(tableRows(db, actor, siteOf(owner), { ...filter, table: 'links' }), (is) => [
          is.plain('from', ['Von', 'From'], (r) => r.from, 60),
          is.plain('to', ['Ziel', 'Target'], (r) => r.to, 60),
          is.plain('anchor', ['Linktext', 'Anchor text'], (r) => r.anchor, 40),
          is.code('follow', ['Follow', 'Follow'], yesNo, (r) =>
            r.follow === null ? null : String(r.follow),
          ),
          is.code('state', ['Stand', 'Status'], states, (r) => r.state),
          is.number('authority', ['Autorität Domain', 'Domain authority'], (r) => r.domainAuthority),
          is.number('spam', ['Spam', 'Spam'], (r) => r.spam),
          is.number('status', ['Status Zielseite', 'Target status'], (r) => r.status),
          first(),
          is.date('seen', ['Zuletzt gesehen', 'Last seen'], (r) => r.seen),
        ]),
    }),
    exportSource({
      kind: 'backlinks.anchors',
      filter: tableFilter,
      open: ({ actor, owner, filter }) =>
        table(tableRows(db, actor, siteOf(owner), { ...filter, table: 'anchors' }), (is) => [
          is.plain('anchor', ['Linktext', 'Anchor text'], (r) => r.anchor, 50),
          is.plain('kind', ['Art', 'Kind'], (r) => r.kind),
          count(),
          domainCount(),
          nofollow(),
          first(),
        ]),
    }),
    exportSource({
      kind: 'backlinks.pages',
      filter: tableFilter,
      open: ({ actor, owner, filter }) =>
        table(tableRows(db, actor, siteOf(owner), { ...filter, table: 'pages' }), (is) => [
          is.plain('url', ['Seite', 'Page'], (r) => r.url, 60),
          count(),
          domainCount(),
          nofollow(),
          is.number('status', ['Status', 'Status'], (r) => r.status),
          first(),
        ]),
    }),
    exportSource({
      kind: 'backlinks.sources',
      filter: BacklinkMergedQuery.omit({ page: true, size: true }),
      open: ({ actor, owner, filter, missing }) =>
        table(
          cursorPages(async (cursor) => {
            const page = Number(cursor ?? 1)
            const site = siteOf(owner)
            const found = await backlinkService(db).merged(actor, site, { ...filter, page, size: 100 })
            const { date } = found.sources.links
            if (!date && !found.sources.search.date && !found.sources.visits.to)
              missing?.('not_measured')
            if (date)
              await releaseTo(
                db,
                actor,
                site,
              )({
                ...{ kind: 'backlinks', table: 'merged', domain: found.domain, date },
              })
            return { items: found.rows, nextCursor: page * 100 < found.total ? String(page + 1) : null }
          }),
          (is) => [
            is.plain('domain', ['Domain', 'Domain'], (r) => r.domain, 30),
            is.plain('origins', ['Quellen', 'Sources'], (r) => r.origins.join(', '), 30),
            is.code('state', ['Stand', 'Status'], states, (r) => r.state),
            is.number('authority', ['Autorität', 'Authority'], (r) => r.authority),
            count(),
            is.number('visits', ['Besuche', 'Visits'], (r) => r.visits),
            first(),
            is.date('last', ['Zuletzt gesehen', 'Last seen'], (r) => r.last),
          ],
        ),
    }),
    exportSource({
      kind: 'backlinks.changes',
      filter: z.strictObject(LinkChangeQuery.shape).omit({ limit: true, cursor: true }),
      open: ({ actor, owner, filter, missing }) =>
        table(
          rowsOf(async (paging) => {
            const found = await links.changes(actor, siteOf(owner), { ...filter, ...paging })
            if (!found.later && !found.earlier && !filter.to) missing?.('not_measured')
            return found
          }),
          (is) => [
            is.code('state', ['Stand', 'Status'], states, (r) => r.state),
            is.plain('domain', ['Domain', 'Domain'], (r) => r.domain, 30),
            is.plain('from', ['Von', 'From'], (r) => r.from, 60),
            is.plain('to', ['Ziel', 'Target'], (r) => r.to, 60),
            is.plain('anchor', ['Linktext', 'Anchor text'], (r) => r.anchor, 40),
            count(),
            is.number('authority', ['Autorität', 'Authority'], (r) => r.authority),
            first(),
          ],
        ),
    }),
    exportSource({
      kind: 'backlinks.unlinked_pages',
      filter: UnlinkedPageQuery.omit({ limit: true, cursor: true }),
      open: ({ actor, owner, filter, missing }) =>
        table(
          rowsOf(async (paging) => {
            const found = await links.unlinkedPages(actor, siteOf(owner), { ...filter, ...paging })
            if (found.missing.includes('searchConsole')) missing?.('not_connected')
            else if (found.missing.includes('searchRight')) missing?.('no_right')
            else if (found.missing.length) missing?.('not_measured')
            return found
          }),
          (is) => [
            is.plain('page', ['Seite', 'Page'], (r) => r.page, 60),
            is.number('clicks', ['Klicks', 'Clicks'], (r) => r.clicks),
            is.number('impressions', ['Impressionen', 'Impressions'], (r) => r.impressions),
          ],
        ),
    }),
    // What the own crawler found, with the links it looked for.
    exportSource({
      kind: 'backlinks.verification',
      filter: LinkCheckQuery.omit({ limit: true, cursor: true }),
      open: ({ actor, owner, filter }) =>
        table(
          rowsOf((paging) =>
            linkCheckService(db, { file: true }).get(actor, siteOf(owner), { ...filter, ...paging }),
          ),
          (is) => [
            is.plain('from', ['Von', 'From'], (r) => r.from, 60),
            is.plain('to', ['Ziel', 'Target'], (r) => r.to, 60),
            is.code('state', ['Ergebnis', 'Result'], states, (r) => r.state),
            is.code('reason', ['Grund', 'Reason'], unread, (r) => r.reason),
            is.number('status', ['Status', 'Status'], (r) => r.status),
            is.plain('changes', ['Geändert', 'Changed'], (r) => r.changes.join(', ')),
            is.plain('now_to', ['Ziel jetzt', 'Target now'], (r) => r.now?.to, 60),
            is.plain('now_anchor', ['Linktext jetzt', 'Anchor now'], (r) => r.now?.anchor, 40),
            is.date('checked_at', ['Geprüft', 'Checked'], (r) =>
              r.checkedAt === null ? null : new Date(r.checkedAt).toISOString(),
            ),
          ],
        ),
    }),
    exportSource({
      kind: 'backlinks.check',
      level: 'organization',
      filter: CheckTable,
      open: ({ actor, owner, filter }) => checkTable(db, actor, organizationOf(owner), filter),
    }),
    // The same file for a connection, whose files belong to a website.
    exportSource({
      kind: 'backlinks.domain_check',
      filter: CheckTable,
      open: async ({ actor, owner, filter }) =>
        checkTable(db, actor, await teamOf(db, actor, siteOf(owner)), filter),
    }),
  ]
}

export const marketExports = (db: Database) => [
  ...domainExports(db),
  ...competitorExports(db),
  ...backlinkExports(db),
]
