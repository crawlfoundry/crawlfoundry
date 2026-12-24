import { strongFrom } from '@crawlfoundry/contracts/backlink-check'
import type {
  BacklinkAnchorRow,
  BacklinkDomainRow,
  BacklinkLinkRow,
  BacklinkPageRow,
  BacklinkTable,
  BacklinkTableName,
  MergedRow,
} from '@crawlfoundry/contracts/backlinks'
import type { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import { targetText, type MarketTarget } from '@crawlfoundry/contracts/market-target'
import type {
  Cell,
  Chart,
  ColumnKind,
  ExportArea,
  ExportColumn,
  PageColumn,
  PageRow,
  Source,
  Statement,
} from './export-data.ts'
import {
  bandItems,
  cut,
  dayRange,
  groupBy,
  listing,
  numberColumn,
  pagePath,
  share,
  source,
  sumOf,
  targetFile,
  within,
} from './export-values.ts'
import type { Locale, Translate } from './messages.ts'

export type BacklinkRows = {
  domains: BacklinkDomainRow
  links: BacklinkLinkRow
  anchors: BacklinkAnchorRow
  pages: BacklinkPageRow
}
export type AnyBacklink = BacklinkRows[BacklinkTableName]
type Context = {
  t: Translate
  locale: Locale
  // The analysed website, which may be a competitor.
  domain: string
  // Day of the saved list and the days in which a link counts as new.
  date: string | null
  span: number
  // The supplier knows more rows than the saved list holds.
  reported?: number | null
  // One folder or page of the domain, and how much of the saved list it holds.
  part?: { target: MarketTarget; loaded: string }
  // The list fetched for that part, when the rows come from it.
  fetched?: BacklinkTable['fetched']
}
// With a target, domains and anchor texts are counted from the saved links. Whoever
// may export them has to be allowed to export those links.
export const checkedTable = (table: BacklinkTableName, target: MarketTarget | undefined) =>
  target && (table === 'domains' || table === 'anchors') ? 'links' : table
// The saved lists behind the rows, checked before a file or a copy leaves.
export const fileCheck = (
  { table, domain, date, fetched }: Pick<BacklinkTable, 'table' | 'domain' | 'date' | 'fetched'>,
  target: MarketTarget | undefined,
): MarketExport[] =>
  fetched
    ? [{ kind: 'targetList', group: 'backlinks', documents: [fetched.id] }]
    : [{ kind: 'backlinks', table: checkedTable(table, target), domain, date }]
// "7 of 100 loaded, 48,200 in total" for a list of one folder or page.
export function loadedText(
  {
    table,
    counts,
    loaded = 0,
    partial,
    reported,
    excerpt,
    fetched,
  }: Pick<BacklinkTable, 'table' | 'counts' | 'loaded' | 'partial' | 'reported' | 'excerpt' | 'fetched'>,
  t: Translate,
  locale: Locale,
) {
  const n = (value: number) => value.toLocaleString(locale)
  const own = table === 'links' || table === 'pages'
  const values = {
    // Lost links are not part of the saved list.
    count: n((counts.all ?? 0) - (counts.lost ?? 0)),
    loaded: n(loaded),
  }
  const total = reported ?? excerpt?.rows
  if (fetched) {
    // Domains and anchor texts are counted from the links of the list.
    const amount = { ...values, count: n(loaded) }
    const text = !partial
      ? t('tgAll', amount)
      : total === undefined
        ? t('tgSome', amount)
        : t('tgSomeOf', { ...amount, total: n(total) })
    return fetched.type === 'targetReferrers' ? text + ', ' + t('tgOnePerDomain') : text
  }
  if (total === undefined)
    return own ? t(partial ? 'tgOfSaved' : 'tgOf', values) : t('tgFromLinks', values)
  return t(own ? 'tgOfLoaded' : 'tgFromLinksOf', { ...values, total: n(total) })
}
export const metricNames = { visitors: 'b3Visitors', visits: 'b3Visits', views: 'b3Views' } as const
export type MergedSources = {
  search: string | null
  // Analytics count visitors, visits or page views.
  visits: { metric: keyof typeof metricNames | null; from: string | null; to: string | null }
}

type State = 'active' | 'new' | 'lost' | 'conflict'
const order = { new: 0, lost: 1, conflict: 2, active: 3 }
const authorityBands: Parameters<typeof bandItems>[0] = [
  ['60–100', 60, 100, 1],
  ['40–59', 40, 59, 2],
  ['20–39', 20, 39, 3],
  ['10–19', 10, 19, 4],
  ['0–9', 0, 9, 5],
]

function tools({ t, locale, domain, date, reported, part }: Context) {
  const n = (value: number) => value.toLocaleString(locale)
  const day = (value: string | null) => dayRange([value], locale)
  const states = {
    new: t('b2New'),
    lost: t('b2Lost'),
    conflict: t('b3Conflict'),
    active: t('b2Active'),
  }
  return {
    n,
    day,
    ownPage: (url: string) => {
      const path = pagePath(url, domain) ?? url
      return path === '/' ? t('exbHome') : path
    },
    scope: (name: string) =>
      part
        ? [name, targetText(domain, part.target), part.loaded].join(', ')
        : reported
          ? name + ', ' + t('exbExcerpt', { count: n(reported) })
          : name,
    states,
    stateOrder: (['new', 'lost', 'conflict', 'active'] as const).map((key): [string, string] => [
      key,
      states[key],
    ]),
    bars: (title: string, unit: string, items: Chart['items'], least = 1): Chart[] =>
      items.length >= least
        ? [
            {
              title,
              unit,
              kind: 'bars',
              items: [...items].sort((a, b) => b.value - a.value).slice(0, 8),
            },
          ]
        : [],
    market: (what: string): Source[] => source(what, t('exdMarketData'), day(date)),
    list: (title: string) => ({
      title,
      more: (part: { shown: string; count: string }) => t('exbMore', part),
      locale,
      t,
    }),
  }
}
function columnsFor<R>() {
  return (
    key: string,
    label: string,
    kind: ColumnKind,
    width: number,
    value: (row: R) => Cell,
    shown?: (row: R) => Cell,
  ): ExportColumn<R> => ({ key, label, kind, width, value, ...(shown && { shown }) })
}
const text = (key: string, label: string, width: number): PageColumn => ({
  key,
  label,
  kind: 'text',
  width,
})
const path = (key: string, label: string, width: number): PageColumn => ({
  key,
  label,
  kind: 'path',
  width,
})
const bar = (key: string, label: string, width: number, unit?: string): PageColumn => ({
  ...numberColumn(key, label, width, unit),
  kind: 'bar',
})
const listCheck =
  (table: 'merged' | BacklinkTableName, { domain, date, part, fetched }: Context) =>
  (): MarketExport[] =>
    table === 'merged'
      ? [{ kind: 'backlinks', table, domain, date }]
      : fileCheck({ table, domain, date, fetched }, part?.target)

// Referring domains: the saved list of a website, or the own website's list
// merged from link database, Search Console and visitors.
type DomainRow = {
  domain: string
  state: State
  authority: number | null
  links: number | null
  first: string | null
  // Spam signal of a saved list, visitors of the merged one.
  extra: number | null
}
function domainContent(context: Context, extra: string, visits: boolean, sources: Source[]) {
  const { t, locale, domain, span } = context
  const { n, day, states, stateOrder, bars, list, scope } = tools(context)
  const count = (value: number) => ({ count: value })
  // Counted from the links of a folder or page, a domain is neither new nor lost.
  const stated = !context.part
  const page = (row: DomainRow): PageRow => ({
    id: row.domain,
    cells: { ...row, state: states[row.state], first: day(row.first) },
  })
  const columns = ([name, state, authority, links, more, first]: number[]) => [
    text('domain', t('b2Domain'), name ?? 0),
    ...(state ? [text('state', t('b2State'), state)] : []),
    state
      ? numberColumn('authority', t('b2Authority'), authority ?? 0, t('exkScale'))
      : bar('authority', t('b2Authority'), authority ?? 0, t('exkScale')),
    numberColumn('links', t('b2Links'), links ?? 0),
    numberColumn('extra', extra, more ?? 0),
    text('first', t('b2FirstSeen'), first ?? 0),
  ]
  return (given: DomainRow[], limit: number) => {
    const rows = [...given].sort(
      (a, b) =>
        order[a.state] - order[b.state] ||
        (b.authority ?? -1) - (a.authority ?? -1) ||
        (b.links ?? 0) - (a.links ?? 0),
    )
    const of = (state: State) => rows.filter((row) => row.state === state)
    const live = rows.filter((row) => row.state !== 'lost')
    const fresh = of('new')
    const lost = of('lost')
    const rated = live.filter((row) => row.authority !== null)
    const best = rated.filter((row) => (row.authority ?? 0) >= strongFrom)
    const linked = sumOf(live, (row) => row.links)
    const top = [...live].sort((a, b) => (b.links ?? 0) - (a.links ?? 0))
    const statements: Statement[] = []
    if (fresh[0])
      statements.push({
        title: t('exbNewTitle', count(fresh.length)),
        text:
          fresh[0].authority === null
            ? t('exbNewPlain', { domain: fresh[0].domain })
            : t('exbNewText', { domain: fresh[0].domain, authority: fresh[0].authority }),
      })
    if (lost[0])
      statements.push({
        title: t('exbLostTitle', count(lost.length)),
        text: t('exbLostText', { domain: lost[0].domain }),
      })
    if (best.length)
      statements.push({
        title: t('exbStrongTitle', { count: best.length, authority: strongFrom }),
        text: t('exbStrongText', { share: share(best.length, rated.length, locale) }),
      })
    if (top[0]?.links && linked)
      statements.push({
        title: t('exbMostTitle', { domain: cut(top[0].domain) }),
        text: t('exbMostText', { count: top[0].links, share: share(top[0].links, linked, locale) }),
      })
    const [lead, leadTitle] = lost.length
      ? [lost, t('exbLeadLost')]
      : fresh.length
        ? [fresh, t('exbLeadNew')]
        : [live, t('exbLeadStrong')]
    const years = [...groupBy(live, (row) => row.first?.slice(0, 4))].sort(([a], [b]) =>
      a.localeCompare(b),
    )
    return {
      title: t('blTitle'),
      scope: scope(t('exbDomainScope')),
      figures: [
        {
          label: t('b2Domains'),
          value: n(live.length),
          note: live.some((row) => row.links !== null)
            ? t('exbLinksNote', count(linked))
            : t('tgOnePerDomain'),
        },
        ...(stated
          ? [
              {
                label: t('exbMoved'),
                value: n(fresh.length) + ' / ' + n(lost.length),
                note: t('exbDays', count(span)),
              },
            ]
          : []),
        ...(rated.length
          ? [
              {
                label: t('exbStrong'),
                value: n(best.length),
                note: t('exbStrongNote', { authority: strongFrom }),
              },
            ]
          : []),
        ...(visits && live.some((row) => row.extra !== null)
          ? [{ label: extra, value: n(sumOf(live, (row) => row.extra)), note: t('exbVisitsNote') }]
          : []),
      ],
      statements: statements.slice(0, 3),
      charts: [
        ...(rated.length
          ? [
              {
                title: t('exbAuthorityChart'),
                unit: t('exbDomainUnit'),
                kind: 'steps' as const,
                items: bandItems(authorityBands, rated, (row) => row.authority),
              },
            ]
          : []),
        ...bars(
          t('exbTopDomains'),
          t('b2Links'),
          top
            .filter((row) => row.links)
            .slice(0, 8)
            .map((row) => ({ label: row.domain, value: row.links ?? 0 })),
        ),
        ...(years.length > 1
          ? [
              {
                title: t('exbYears'),
                unit: t('exbDomainUnit'),
                kind: 'steps' as const,
                items: years
                  .slice(-8)
                  .map(([label, some]) => ({ label, tone: 2 as const, value: some.length })),
              },
            ]
          : []),
      ],
      lead: lead.length ? { title: leadTitle, rows: lead.slice(0, 12).map(page) } : null,
      ...listing({
        ...list(t('exbDomainList')),
        rows,
        limit,
        page,
        state: (row) => row.state,
        states: stateOrder,
        note: (some) => t('exbDomainsNote', count(some.length)),
        columns: columns(stated ? [190, 76, 76, 60, 88, 108] : [238, 0, 150, 76, 100, 118]),
        groupColumns: columns([238, 0, 150, 76, 100, 118]),
      }),
      explain: [
        { title: t('b2Authority'), text: t('exbAuthorityText') },
        ...(stated
          ? [{ title: t('b2New') + ', ' + t('b2Lost'), text: t('exbStateText', count(span)) }]
          : []),
        { title: t('b2Links'), text: t('exbLinksText', { domain }) },
      ],
      sources,
    }
  }
}

function domainsArea(context: Context): ExportArea<BacklinkDomainRow> {
  const { t } = context
  const { states, market } = tools(context)
  const column = columnsFor<BacklinkDomainRow>()
  const sources = market(t('exbDomainValues'))
  const content = domainContent(context, t('b2SpamScore'), false, sources)
  return {
    title: t('b2Table_domains'),
    file: 'backlinks-domains' + targetFile(context.part?.target),
    domain: context.domain,
    checks: listCheck('domains', context),
    sources: () => sources,
    columns: [
      column('domain', t('b2Domain'), 'text', 34, (row) => row.domain),
      column('authority', t('b2Authority'), 'number', 12, (row) => row.authority),
      column('links', t('b2Links'), 'number', 10, (row) => row.links),
      column('nofollow', t('exbNofollow'), 'number', 16, (row) => row.nofollow),
      column('first', t('b2FirstSeen'), 'date', 16, (row) => row.first),
      column('spam', t('b2SpamScore'), 'number', 13, (row) => row.spam),
      ...(context.part
        ? []
        : [
            column(
              'state',
              t('b2State'),
              'text',
              12,
              (row) => row.state,
              (row) => states[row.state],
            ),
          ]),
      column('broken', t('exbBroken'), 'number', 15, (row) => row.broken),
      column('sources', t('b3Sources'), 'text', 34, ...origins(t)),
    ],
    content: (rows, limit) =>
      content(
        rows.map((row) => ({ ...row, extra: row.spam })),
        limit,
      ),
  }
}
const originNames = { links: 'b3SrcLinks', search: 'b3SrcSearch', visits: 'b3SrcVisits' } as const
type Origins = { origins?: MergedRow['origins'] | undefined }
const origins = (t: Translate): [(row: Origins) => Cell, (row: Origins) => Cell] => [
  (row) => row.origins?.join(' ') ?? null,
  (row) => row.origins?.map((key) => t(originNames[key])).join(', ') ?? null,
]

export function mergedArea(context: Context, saved: MergedSources): ExportArea<MergedRow> {
  const { t, locale, date } = context
  const { states, market } = tools(context)
  const visitors = t(metricNames[saved.visits.metric ?? 'visits'])
  const column = columnsFor<MergedRow>()
  const sources = [
    ...market(t('exbDomainValues')),
    ...source(t('exbSearchValues'), 'Google Search Console', dayRange([saved.search], locale)),
    ...source(visitors, t('exbVisitSource'), dayRange([saved.visits.from, saved.visits.to], locale)),
  ]
  const content = domainContent(context, visitors, true, sources)
  return {
    title: t('b2Table_domains'),
    file: 'backlinks',
    domain: context.domain,
    // Rows of the own Search Console and visitors alone need no market check.
    checks: (rows) =>
      date !== null && rows.some((row) => row.origins.includes('links'))
        ? listCheck('merged', context)()
        : [],
    sources: () => sources,
    columns: [
      column('domain', t('b2Domain'), 'text', 34, (row) => row.domain),
      column('sources', t('b3Sources'), 'text', 34, ...origins(t)),
      column('authority', t('b2Authority'), 'number', 12, (row) => row.authority),
      column('links', t('b2Links'), 'number', 10, (row) => row.links),
      column('visits', visitors, 'number', 12, (row) => row.visits),
      column('first', t('b2FirstSeen'), 'date', 16, (row) => row.first),
      column('last', t('b3LastSeen'), 'date', 16, (row) => row.last),
      column(
        'state',
        t('b2State'),
        'text',
        14,
        (row) => row.state,
        (row) => states[row.state],
      ),
    ],
    content: (rows, limit) =>
      content(
        rows.map((row) => ({ ...row, extra: row.visits })),
        limit,
      ),
  }
}

const broken = (status: number | null) => status !== null && status >= 400
const redirected = (status: number | null) => within(status, 300, 399)

function linksArea(context: Context): ExportArea<BacklinkLinkRow> {
  const { t, locale, domain, span } = context
  const { n, day, states, stateOrder, bars, market, list, scope, ownPage } = tools(context)
  const count = (value: number) => ({ count: value })
  const column = columnsFor<BacklinkLinkRow>()
  // A list fetched for a folder or page cannot name a lost link.
  const stated = !context.fetched
  const attribute = (row: BacklinkLinkRow) =>
    row.attributes[0] ?? (row.follow === false ? 'nofollow' : row.follow ? 'follow' : null)
  const sources = market(t('exbLinkValues'))
  const goal = (row: BacklinkLinkRow) => (row.toCut ? t('rkUrlCut') : ownPage(row.to))
  const page = (row: BacklinkLinkRow): PageRow => ({
    id: row.from + ' ' + row.to,
    cells: {
      from: pagePath(row.from, '') + (row.fromCut ? ' (' + t('rkUrlCut') + ')' : ''),
      anchor: row.anchor,
      to: goal(row),
      authority: row.authority,
      first: day(row.first),
    },
  })
  const columns = ([from, anchor, to, authority, first]: number[]) => [
    path('from', t('b2FromPage'), from ?? 0),
    text('anchor', t('b2Anchor'), anchor ?? 0),
    path('to', t('b2ToPage'), to ?? 0),
    numberColumn('authority', t('b2Authority'), authority ?? 0, t('exkScale')),
    text('first', t('b2FirstSeen'), first ?? 0),
  ]
  return {
    title: t('b2Table_links'),
    file: 'backlinks-links' + targetFile(context.part?.target),
    domain,
    checks: listCheck('links', context),
    sources: () => sources,
    columns: [
      column('from', t('b2FromPage'), 'text', 44, (row) =>
        // A path we do not store leaves the host, never the start page.
        row.fromCut ? row.from + ' (' + t('rkUrlCut') + ')' : row.from,
      ),
      column('title', t('exbPageTitle'), 'text', 34, (row) => row.title),
      column('anchor', t('b2Anchor'), 'text', 28, (row) => row.anchor),
      column('to', t('b2ToPage'), 'text', 38, (row) =>
        row.toCut ? row.to + ' (' + t('rkUrlCut') + ')' : row.to,
      ),
      column('authority', t('b2Authority'), 'number', 12, (row) => row.authority),
      column('domain_authority', t('b2DomainAuthority'), 'number', 22, (row) => row.domainAuthority),
      column('attribute', t('b2Attribute'), 'text', 12, attribute),
      column(
        'type',
        t('b2LinkType'),
        'text',
        14,
        (row) => row.type,
        (row) => row.type && t(`b2Type_${row.type}`),
      ),
      column(
        'position',
        t('b2Position'),
        'text',
        16,
        (row) => row.position,
        (row) => row.position && t(`b2Pos_${row.position}`),
      ),
      column('first', t('b2FirstSeen'), 'date', 16, (row) => row.first),
      column('last', t('b3LastSeen'), 'date', 16, (row) => row.seen),
      column(
        'state',
        t('b2State'),
        'text',
        12,
        (row) => row.state,
        (row) => states[row.state],
      ),
      column('status', t('exbHttp'), 'number', 16, (row) => row.status),
      column('spam', t('b2SpamScore'), 'number', 13, (row) => row.spam),
    ],
    content(given, limit) {
      const rows = [...given].sort(
        (a, b) => order[a.state] - order[b.state] || (b.authority ?? -1) - (a.authority ?? -1),
      )
      const live = rows.filter((row) => row.state !== 'lost')
      const fresh = rows.filter((row) => row.state === 'new')
      const lost = rows.filter((row) => row.state === 'lost')
      const dead = live.filter((row) => broken(row.status))
      const judged = live.filter((row) => row.follow !== null)
      const follow = judged.filter((row) => row.follow).length
      const rated = live.filter((row) => row.authority !== null)
      const hosts = new Set(live.map((row) => URL.parse(row.from)?.hostname))
      const counted = (read: (row: BacklinkLinkRow) => string | null | undefined) =>
        [...groupBy(live, read)].map(([label, some]) => ({ label, value: some.length }))
      const statements: Statement[] = []
      const host = (row: BacklinkLinkRow) => cut(URL.parse(row.from)?.hostname ?? row.from)
      if (dead[0])
        statements.push({
          title: t('exbDeadTitle', count(dead.length)),
          text: t('exbDeadText', { page: cut(goal(dead[0])) }),
        })
      if (fresh[0])
        statements.push({
          title: t('exbNewLinks', count(fresh.length)),
          text: t('exbNewLinkText', { domain: host(fresh[0]) }),
        })
      if (lost[0])
        statements.push({
          title: t('exbLostLinks', count(lost.length)),
          text: t('exbLostText', { domain: host(lost[0]) }),
        })
      if (judged.length)
        statements.push({
          title: t('exbFollowTitle', { share: share(follow, judged.length, locale) }),
          text: t('exbFollowText'),
        })
      const [lead, title] = dead.length
        ? [dead, t('exbLeadDead')]
        : lost.length
          ? [lost, t('exbLeadLost')]
          : [live, t('exbLeadStrong')]
      return {
        title: t('blTitle'),
        scope: scope(t('exbLinkScope')),
        figures: [
          { label: t('b2Links'), value: n(live.length), note: t('exbFrom', count(hosts.size)) },
          {
            label: t(stated ? 'exbMoved' : 'b2New'),
            value: n(fresh.length) + (stated ? ' / ' + n(lost.length) : ''),
            note: t('exbDays', count(span)),
          },
          ...(judged.length
            ? [
                {
                  label: t('exbFollow'),
                  value: share(follow, judged.length, locale),
                  note: t('exbFollowNote'),
                },
              ]
            : []),
          { label: t('exbDead'), value: n(dead.length), note: t('exbDeadNote') },
        ],
        statements: statements.slice(0, 3),
        charts: [
          ...(rated.length
            ? [
                {
                  title: t('exbAuthorityPages'),
                  unit: t('exbLinkUnit'),
                  kind: 'steps' as const,
                  items: bandItems(authorityBands, rated, (row) => row.authority),
                },
              ]
            : []),
          ...bars(t('exbTopPages'), t('exbLinkUnit'), counted(goal)),
          ...bars(
            t('exbTopAnchors'),
            t('exbLinkUnit'),
            counted((row) => row.anchor),
          ),
          ...bars(
            t('b2LinkType'),
            t('exbLinkUnit'),
            counted((row) => row.type && t(`b2Type_${row.type}`)),
          ),
        ],
        lead: lead.length ? { title, rows: lead.slice(0, 12).map(page) } : null,
        ...listing({
          ...list(t('exbLinkList')),
          rows,
          limit,
          page,
          state: (row) => row.state,
          states: stateOrder,
          note: (some) => t('exbLinksNote', count(some.length)),
          columns: columns([190, 110, 122, 74, 102]),
          groupColumns: columns([222, 130, 146, 80, 104]),
        }),
        explain: [
          { title: t('b2Authority'), text: t('exbAuthorityText') },
          { title: t('exbFollow'), text: t('exbFollowText') },
          stated
            ? { title: t('b2New') + ', ' + t('b2Lost'), text: t('exbStateText', count(span)) }
            : { title: t('b2New'), text: t('tgNewText', count(span)) },
        ],
        sources,
      }
    },
  }
}

const kindKey = {
  brand: 'b2KindBrand',
  topic: 'b2KindTopic',
  url: 'b2KindUrl',
  generic: 'b2KindGeneric',
  empty: 'b2KindEmpty',
} as const
type Kind = keyof typeof kindKey
function anchorsArea(context: Context): ExportArea<BacklinkAnchorRow> {
  const { t, locale } = context
  const { n, bars, market, list, scope } = tools(context)
  const column = columnsFor<BacklinkAnchorRow>()
  const name = (row: BacklinkAnchorRow) => row.anchor ?? t('b2KindEmpty')
  const links = (rows: BacklinkAnchorRow[]) => sumOf(rows, (row) => row.links)
  const sources = market(t('exbAnchorValues'))
  const page = (row: BacklinkAnchorRow): PageRow => ({
    id: row.kind + ' ' + (row.anchor ?? ''),
    cells: {
      anchor: name(row),
      kind: t(kindKey[row.kind]),
      links: row.links,
      domains: row.domains,
      nofollow: row.nofollow,
    },
  })
  return {
    title: t('b2Table_anchors'),
    file: 'backlinks-anchors' + targetFile(context.part?.target),
    domain: context.domain,
    checks: listCheck('anchors', context),
    sources: () => sources,
    columns: [
      column('anchor', t('b2Anchor'), 'text', 44, (row) => row.anchor),
      column(
        'kind',
        t('b2AnchorKind'),
        'text',
        16,
        (row) => row.kind,
        (row) => t(kindKey[row.kind]),
      ),
      column('links', t('b2Links'), 'number', 10, (row) => row.links),
      column('domains', t('b2Domains'), 'number', 21, (row) => row.domains),
      column('nofollow', t('exbNofollow'), 'number', 16, (row) => row.nofollow),
      column('first', t('b2FirstSeen'), 'date', 16, (row) => row.first),
    ],
    content(given, limit) {
      const rows = [...given].sort((a, b) => b.links - a.links)
      const all = links(rows)
      const kinds = [...groupBy(rows, (row) => row.kind)]
        .map(([kind, some]): [Kind, number] => [kind, links(some)])
        .sort((a, b) => b[1] - a[1])
      const of = (kind: Kind) => kinds.find(([key]) => key === kind)?.[1] ?? 0
      const [top] = rows
      const [main] = kinds
      const statements: Statement[] = []
      if (top)
        statements.push({
          title: t('exbAnchorTop', { anchor: cut(name(top)) }),
          text: t('exbAnchorTopText', { share: share(top.links, all, locale) }),
        })
      if (main && kinds.length > 1)
        statements.push({
          title: t('exbKindTop', { kind: t(kindKey[main[0]]) }),
          text: t('exbKindTopText', { share: share(main[1], all, locale) }),
        })
      if (of('empty'))
        statements.push({
          title: t('exbEmptyTitle', { count: of('empty') }),
          text: t('exbEmptyText'),
        })
      return {
        title: t('blTitle'),
        scope: scope(t('exbAnchorScope')),
        figures: [
          {
            label: t('b2Table_anchors'),
            value: n(rows.length),
            note: t('exbLinksNote', { count: all }),
          },
          ...(['brand', 'topic', 'generic'] as const).map((kind) => ({
            label: t(kindKey[kind]),
            value: share(of(kind), all, locale),
            note: t('exbOfLinks'),
          })),
        ],
        statements,
        charts: [
          ...bars(
            t('exbTopAnchors'),
            t('exbLinkUnit'),
            rows.slice(0, 8).map((row) => ({ label: name(row), value: row.links })),
          ),
          ...bars(
            t('b2AnchorKind'),
            t('exbLinkUnit'),
            kinds.map(([kind, value]) => ({ label: t(kindKey[kind]), value })),
          ),
        ],
        lead: rows.length ? { title: t('exbTopAnchors'), rows: rows.slice(0, 12).map(page) } : null,
        ...listing({
          ...list(t('exbAnchorList')),
          rows,
          limit,
          page,
          state: (row) => row.kind,
          states: (Object.keys(kindKey) as Kind[]).map((kind) => [kind, t(kindKey[kind])]),
          note: (some) => t('exbLinksNote', { count: links(some) }),
          columns: [
            text('anchor', t('b2Anchor'), 260),
            text('kind', t('b2AnchorKind'), 92),
            numberColumn('links', t('b2Links'), 76),
            numberColumn('domains', t('exbDomains'), 84),
            numberColumn('nofollow', t('b2Nofollow'), 86, t('b2Links')),
          ],
          groupColumns: [
            text('anchor', t('b2Anchor'), 330),
            bar('links', t('b2Links'), 170),
            numberColumn('domains', t('exbDomains'), 90),
            numberColumn('nofollow', t('b2Nofollow'), 92, t('b2Links')),
          ],
        }),
        explain: [
          { title: t('b2Anchor'), text: t('exbAnchorText') },
          { title: t('b2KindBrand') + ', ' + t('b2KindTopic'), text: t('exbKindText') },
          { title: t('b2Nofollow'), text: t('exbFollowText') },
        ],
        sources,
      }
    },
  }
}

function pagesArea(context: Context): ExportArea<BacklinkPageRow> {
  const { t, locale, domain } = context
  const { n, bars, market, list, scope, ownPage } = tools(context)
  const count = (value: number) => ({ count: value })
  const column = columnsFor<BacklinkPageRow>()
  const links = (rows: BacklinkPageRow[]) => sumOf(rows, (row) => row.links)
  const sources = market(t('exbPageValues'))
  const name = (row: BacklinkPageRow) => ownPage(row.url)
  const page = (row: BacklinkPageRow): PageRow => ({
    id: row.url,
    cells: { url: name(row), links: row.links, domains: row.domains, status: row.status },
  })
  const status = (width: number): PageColumn => ({
    ...text('status', t('exbAnswer'), width),
    unit: 'HTTP',
  })
  return {
    title: t('b2Table_pages'),
    file: 'backlinks-pages' + targetFile(context.part?.target),
    domain,
    checks: listCheck('pages', context),
    sources: () => sources,
    columns: [
      column('url', t('b2TargetPage'), 'text', 52, (row) => row.url),
      column('links', t('b2Links'), 'number', 10, (row) => row.links),
      column('domains', t('b2Domains'), 'number', 21, (row) => row.domains),
      column('nofollow', t('exbNofollow'), 'number', 16, (row) => row.nofollow),
      column('first', t('b2FirstSeen'), 'date', 16, (row) => row.first),
      column('status', t('exbHttp'), 'number', 16, (row) => row.status),
    ],
    content(given, limit) {
      const rows = [...given].sort((a, b) => b.links - a.links)
      const dead = rows.filter((row) => broken(row.status))
      const moved = rows.filter((row) => redirected(row.status))
      const all = links(rows)
      const [top] = rows
      const statements: Statement[] = []
      if (dead[0])
        statements.push({
          title: t('exbDeadPages', count(dead.length)),
          text: t('exbDeadPagesText', { count: links(dead), page: cut(name(dead[0])) }),
        })
      if (top)
        statements.push({
          title: t('exbPageTop', { page: cut(name(top)) }),
          text: t('exbPageTopText', { share: share(top.links, all, locale) }),
        })
      if (moved.length)
        statements.push({
          title: t('exbMovedTitle', count(moved.length)),
          text: t('exbMovedText'),
        })
      return {
        title: t('blTitle'),
        scope: scope(t('exbPageScope')),
        figures: [
          {
            label: t('b2Table_pages'),
            value: n(rows.length),
            note: t('exbLinksNote', count(all)),
          },
          {
            label: t('exbMissing'),
            value: n(dead.length),
            note: t('exbLinksNote', count(links(dead))),
          },
          {
            label: t('exbRedirects'),
            value: n(moved.length),
            note: t('exbLinksNote', count(links(moved))),
          },
        ],
        statements,
        charts: [
          ...bars(
            t('exbTopPages'),
            t('exbLinkUnit'),
            rows.slice(0, 8).map((row) => ({ label: name(row), value: row.links })),
          ),
          ...bars(
            t('exbPageDomains'),
            t('exbDomainUnit'),
            [...rows]
              .filter((row) => row.domains)
              .sort((a, b) => (b.domains ?? 0) - (a.domains ?? 0))
              .slice(0, 8)
              .map((row) => ({ label: name(row), value: row.domains ?? 0 })),
          ),
        ],
        lead: rows.length
          ? {
              title: t(dead.length ? 'exbLeadMissing' : 'exbTopPages'),
              rows: (dead.length ? dead : rows).slice(0, 12).map(page),
            }
          : null,
        ...listing({
          ...list(t('exbPageList')),
          rows,
          limit,
          page,
          state: ({ status }) =>
            status === null
              ? 'unknown'
              : broken(status)
                ? 'dead'
                : redirected(status)
                  ? 'moved'
                  : 'live',
          states: [
            ['dead', t('exbMissing')],
            ['moved', t('exbRedirects')],
            ['live', t('exbReachable')],
            ['unknown', t('exbUnchecked')],
          ],
          note: (some) => t('exbLinksNote', count(links(some))),
          columns: [
            path('url', t('b2TargetPage'), 340),
            numberColumn('links', t('b2Links'), 84),
            numberColumn('domains', t('exbDomains'), 90),
            status(84),
          ],
          groupColumns: [
            path('url', t('b2TargetPage'), 330),
            bar('links', t('b2Links'), 170),
            numberColumn('domains', t('exbDomains'), 92),
            status(90),
          ],
        }),
        explain: [
          { title: t('b2TargetPage'), text: t('exbPageText') },
          { title: t('exbMissing'), text: t('exbDeadExplain') },
          { title: t('exbRedirects'), text: t('exbMovedText') },
        ],
        sources,
      }
    },
  }
}

// Each list names its own row type, so a caller cannot mix a list with other rows.
export const backlinkAreas: {
  [T in BacklinkTableName]: (context: Context) => ExportArea<BacklinkRows[T]>
} = {
  domains: domainsArea,
  links: linksArea,
  anchors: anchorsArea,
  pages: pagesArea,
}
