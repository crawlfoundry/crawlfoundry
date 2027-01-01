import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type {
  BacklinkAnchorRow,
  BacklinkDomainRow,
  BacklinkLinkRow,
  BacklinkPoint,
  BacklinkTableName,
  BacklinkView,
} from '@crawlfoundry/contracts/backlinks'
import {
  LinkPart,
  supplierNames,
  type DataSupplier,
  type LinkDataQuote,
} from '@crawlfoundry/contracts/data-suppliers'
import { isFresh } from '@crawlfoundry/contracts/domain-profile'
import {
  compareSupplied,
  suppliedText,
  type LinkData,
  type SuppliedFile,
} from '@crawlfoundry/contracts/link-report'
import {
  Button,
  DataTable,
  Pager,
  Select,
  SourcedValue,
  type Column,
  type ValueTip,
} from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { downloadBlob } from './delimited.ts'
import { LoadProblem } from './evidence.tsx'
import { useMarketExport } from './market-export.tsx'
import { longDay, number, type BacklinkTarget } from './backlinks-state.ts'
import { SupplierSwitch } from './domain-view-supplied.tsx'
import type { SupplierView } from './domain-second.ts'
import type { Locale } from './messages.ts'
import { pagerText } from './overview-pager.ts'
import { useLeading, useStored, useSuppliedApi } from './supplied-data.ts'
import { displayDay, sourced, useCompared } from './supplied-figures.ts'
import { SecondOrder } from './supplied-order.tsx'
import { comparableDays, daysApart, holdsRows, rowLimits } from './supplier-reading.ts'

// Backlinks of the second supplier beside the ones at hand. Everything here stays silent while
// only one supplier is connected. Strength is a scale of its own, so it is never set off.
const parts = {
  summary: ['linkTotals', 'dvModTotals'],
  links: ['links', 'b2Table_links'],
  domains: ['referrers', 'b2Table_domains'],
  anchors: ['anchors', 'b2Table_anchors'],
  history: ['linkHistory', 'b3Course'],
} as const satisfies Record<LinkPart, readonly [string, string]>
const today = () => new Date().toISOString().slice(0, 10)
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10)

export function useSecondLinks(target: BacklinkTarget) {
  const api = useSuppliedApi()
  const leading = useLeading('marketLinks')
  const { domain, own } = target
  // Neither an earlier day nor a part of the domain has values of this supplier.
  const enabled = !!leading && !target.part && !target.at
  const stored = useStored({
    name: ['links', domain],
    enabled,
    load: (signal) => api.links({ domain, limit: '500' }, signal),
    orders: api.linkOrders,
    mine: (order) => 'limit' in order && order.domain === domain,
    newest: (data) => Math.max(...LinkPart.options.map((part) => data[part]?.observedAt ?? 0)),
  })
  const [picked, pick] = useState<SupplierView>()
  const [limit, setLimit] = useState<LinkDataQuote['limit']>(100)
  if (!enabled) return undefined
  const { data } = stored
  const has = LinkPart.options.some((part) => data?.[part])
  return {
    ...{ leading, stored, data, has, pick, limit, setLimit, domain },
    view: (first: BacklinkView | undefined) => {
      const days = Object.values(first?.modules ?? {}).toSorted()
      const held = days.length > 0
      const both = held && has
      const shown = both ? (picked ?? leading) : has ? 'seranking' : 'dataforseo'
      const main = shown === 'both' ? leading : shown
      const other: DataSupplier = main === 'dataforseo' ? 'seranking' : 'dataforseo'
      const newest = Math.max(...LinkPart.options.map((part) => data?.[part]?.observedAt ?? 0))
      const at = { dataforseo: Date.parse(days.at(-1) ?? ''), seranking: newest }
      const apart = daysApart({ observedAt: at.dataforseo }, { observedAt: newest })
      const old = both && apart > comparableDays && at[other] < at[main]
      return { held, both, shown, main, other, at, renews: shown === 'both' && old ? other : main }
    },
    load: async () => {
      const fresh = LinkPart.options.filter((part) => {
        const have = data?.[part]
        if (!have || !isFresh(parts[part][0], own, dayOf(have.observedAt), today())) return false
        // A longer list was asked for than the one at hand.
        return !('rows' in have) || holdsRows(have, limit)
      })
      const due = LinkPart.options.filter((part) => !fresh.includes(part))
      const currentAt = Math.min(...fresh.map((part) => data![part]!.observedAt))
      if (!due.length) return { offer: null, due, current: fresh, currentAt }
      const quote = await api.linkQuote({ domain, parts: due, limit })
      // The number of rows has the name of the money limit.
      const offer = { ...quote, limit: quote.purchase?.limit }
      return { offer, due, current: fresh, currentAt }
    },
    buy: api.buyLinks,
  }
}
type Second = NonNullable<ReturnType<typeof useSecondLinks>>
export type SecondLinks = Second & ReturnType<Second['view']>
export const withView = (second: Second | undefined, first: BacklinkView | undefined) =>
  second && { ...second, ...second.view(first) }

export function SecondLinksOrder({
  second,
  kind,
}: {
  second: SecondLinks
  kind: 'compare' | 'refresh' | 'first'
}) {
  const { t } = usePage()
  const { stored, load, buy, held, has, at, domain, limit, setLimit } = second
  const label = { compare: 'kdoCompare', refresh: 'kdoRefresh', first: 'dsoFetch' } as const
  return (
    <SecondOrder
      name={['links', domain, limit, at.seranking]}
      load={async () => {
        const terms = await load()
        const named = (list: LinkPart[]) => list.map((part) => t(parts[part][1]))
        return { ...terms, due: named(terms.due), current: named(terms.current) }
      }}
      {...{ buy, stored }}
      label={t(label[kind])}
      title={kind === 'compare' ? t('kdoCompareTitle') : undefined}
      subject={domain}
      stays={held ? at.dataforseo : undefined}
      replaces={has ? at.seranking : undefined}
      variant={kind === 'first' ? 'primary' : kind === 'compare' ? 'ghost' : 'plain'}
      icon={kind === 'compare' ? 'compare' : kind === 'first' ? 'download' : 'refresh'}
    >
      <Select
        label={t('dsoLimit')}
        value={String(limit)}
        options={rowLimits.map((value) => ({
          value: String(value),
          label: t('dsoRows', { count: value }),
        }))}
        change={(value) => setLimit(rowLimits.find((entry) => String(entry) === value) ?? 100)}
      />
    </SecondOrder>
  )
}

// First further values are offered here, later the choice between both.
export function LinksSlot({
  second,
  table,
}: {
  second: SecondLinks | undefined
  table?: BacklinkTableName
}) {
  const { site } = usePage()
  // It delivers no list of the pages that are linked to.
  if (!second || table === 'pages') return null
  const choice = !table || !!second.data?.[table]
  const { both, has, held, shown, renews, pick, stored } = second
  const kind = has ? (renews === 'seranking' ? 'refresh' : undefined) : held ? 'compare' : undefined
  return (
    <div className="src-slot">
      {kind && (site.canStart || stored.running) && <SecondLinksOrder second={second} kind={kind} />}
      {both && choice && <SupplierSwitch shown={shown} pick={pick} />}
    </div>
  )
}

// ---------------------------------------------------------------- situation

export type SecondTile = {
  value: string
  amount: number
  // The value of the second supplier stands on top.
  foreign?: boolean
  tip: ReturnType<ReturnType<typeof useCompared>['tip']>
  text?: string
}
// The tiles of the course card: whose value stands on top and what the other one says.
export function useLinkTiles(view: BacklinkView, second: SecondLinks | undefined) {
  const { t, locale } = usePage()
  const { tip, compared } = useCompared()
  const summary = second?.data?.summary
  const tile = (
    title: string,
    first: number | null | undefined,
    other: number | null | undefined,
    scale = false,
  ): SecondTile | undefined => {
    const own =
      first == null
        ? undefined
        : sourced(
            'dataforseo',
            first,
            number(first, locale),
            Date.parse(view.modules.linkTotals ?? '') || (second?.at.dataforseo ?? Number.NaN),
          )
    const far =
      other == null || !summary
        ? undefined
        : sourced('seranking', other, number(other, locale), summary.observedAt)
    const used = far && (!own || second?.main === 'seranking') ? far : own
    if (!used) return undefined
    const against = used === far ? own : far
    return {
      ...{ value: used.text, foreign: used === far },
      amount: (used === far ? other : first) ?? 0,
      ...(against ? compared(title, used, against, scale) : { tip: tip(title, [used]) }),
    }
  }
  return {
    domains: tile(t('b2Domains'), view.totals?.domains, summary?.refdomains),
    links: tile(t('b2Backlinks'), view.totals?.links, summary?.backlinks),
    authority: tile(t('b2Authority'), view.totals?.authority, summary?.domain_inlink_rank, true),
  }
}

// Gained and lost links of the second supplier by day, or by month for a monthly course.
function secondCourse(
  course: BacklinkView['course'],
  history: LinkData['history'] | undefined,
): Map<string, { gained: number; lost: number }> {
  const sums = new Map<string, { gained: number; lost: number }>()
  const month = course?.unit === 'month'
  for (const row of history?.rows ?? []) {
    const key = month ? row.date.slice(0, 7) : row.date
    const sum = sums.get(key) ?? { gained: 0, lost: 0 }
    sums.set(key, { gained: sum.gained + row.new, lost: sum.lost + row.lost })
  }
  return sums
}
const courseOf = (rows: NonNullable<LinkData['history']>['rows']): BacklinkView['course'] => ({
  unit: 'day',
  points: rows.map((row): BacklinkPoint => ({
    ...{ date: row.date, domains: null, links: null, authority: null },
    ...{ newDomains: null, lostDomains: null, newLinks: row.new, lostLinks: row.lost },
  })),
  previous: [],
})

// The course follows the choice. The second supplier counts gained and lost links by day and has no
// course of its other figures, so values of the first one never stand under its name.
export function useLinkCourse(
  view: BacklinkView,
  second: SecondLinks | undefined,
  scale: 'day' | 'month',
) {
  const { t, locale } = usePage()
  const foreign = second?.shown === 'seranking'
  const both = second?.shown === 'both'
  const history = second?.data?.history
  const { from, to } = view.period
  const recent = (history?.rows ?? []).filter(({ date }) => date >= from && date <= to)
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1
  const covered = recent.length
  const period =
    foreign && covered > 0 && covered < days ? t('dsoCovered', { covered, days }) : undefined
  const own = scale === 'month' && view.months ? view.months : view.course
  const alone = (foreign || (both && !own?.points.length)) && recent.length > 0
  const course = alone ? courseOf(recent) : foreign ? null : own
  const sum = (key: 'new' | 'lost') =>
    recent.length
      ? number(
          recent.reduce((total, row) => total + row[key], 0),
          locale,
        )
      : '–'
  // Only with both on display do the counts of the second one stand beside the first.
  const others = secondCourse(course, both && !alone ? history : undefined)
  const gained = sum('new')
  const lost = sum('lost')
  const pair = covered ? [gained, lost].join(' / ') + (period ? ' · ' + period : '') : null
  return {
    ...{ foreign, alone, course, others },
    period: period ?? t(foreign ? 'dsoLinksIn' : 'b2DomainsIn', { days }),
    gained,
    lost,
    // Both on display: the line says whose it is.
    label: (text: string) =>
      both ? supplierNames[alone ? 'seranking' : 'dataforseo'] + ' · ' + text : text,
    title: alone ? t('dsoLinks') : undefined,
    tip: second && changesTip(t('b2NewLost'), view, second, locale, pair),
  }
}

// Domains of the first supplier and links of the second one are never set off.
function changesTip(
  title: string,
  { changes }: BacklinkView,
  { shown, held, at, data }: SecondLinks,
  locale: Locale,
  links: string | null,
): ValueTip | undefined {
  const { newDomains, lostDomains } = changes?.current ?? {}
  const pair = (gained: number, lost: number | null | undefined) =>
    number(gained, locale) + ' / ' + (lost == null ? '–' : number(lost, locale))
  const sides = [
    ...(shown !== 'seranking' && held && newDomains != null
      ? [
          {
            supplier: 'dataforseo',
            value: pair(newDomains, lostDomains),
            at: at.dataforseo,
          } as const,
        ]
      : []),
    ...(shown === 'seranking' && data?.history && links
      ? [
          {
            supplier: 'seranking',
            value: links,
            at: data.history.observedAt,
          } as const,
        ]
      : []),
  ]
  return (
    sides[0] && {
      title,
      rows: sides.map(({ supplier, value, at }) => ({
        ...{ name: supplierNames[supplier], value, date: displayDay(at, locale) },
      })),
    }
  )
}

// ---------------------------------------------------------------- lists

const linkKey = (from: string, to: string) => {
  const plain = (url: string) => url.replace(/^https?:\/\/(www\.)?/u, '').replace(/\/$/u, '')
  return plain(from) + '>' + plain(to)
}
type RowSource = (
  row: BacklinkDomainRow | BacklinkLinkRow | BacklinkAnchorRow,
  field: 'links' | 'authority',
  own: number | null,
  value: ReactNode,
) => ReactNode
// The figure of a row with its source and, below it, what the other supplier says. Only rows on
// both lists have a second value. A missing one says nothing.
export function useRowSource(
  second: SecondLinks | undefined,
  table: BacklinkTableName,
  // The day of the list. It may arrive before everything else on the page.
  day: string | null | undefined,
): RowSource {
  const { t, locale } = usePage()
  const { tip, compared } = useCompared()
  const data = second?.data
  const others = useMemo(() => {
    const rows = new Map<string, { links?: number; authority?: number | null }>()
    if (table === 'domains')
      for (const row of data?.domains?.rows ?? []) rows.set(row.refdomain, { links: row.backlinks })
    if (table === 'anchors')
      for (const row of data?.anchors?.rows ?? []) rows.set(row.anchor ?? '', { links: row.backlinks })
    if (table === 'links')
      for (const row of data?.links?.rows ?? [])
        rows.set(linkKey(row.from, row.to), { authority: row.inlink_rank })
    return rows
  }, [data, table])
  if (!day || table === 'pages') return (_row, _field, _own, value) => value
  const observed = data?.[table]?.observedAt ?? 0
  return (row, field, own, value) => {
    if (own === null) return value
    const key =
      'from' in row ? linkKey(row.from, row.to) : 'domain' in row ? row.domain : (row.anchor ?? '')
    const title = t(field === 'links' ? 'b2Links' : 'b2Authority')
    const used = sourced('dataforseo', own, number(own, locale), Date.parse(day))
    const far = second?.both ? others.get(key)?.[field] : undefined
    const first = <SourcedValue tip={tip(title, [used])}>{value}</SourcedValue>
    if (far == null) return first
    const beside = compared(
      title,
      used,
      sourced('seranking', far, number(far, locale), observed),
      field === 'authority',
    )
    return (
      <span className="src-two">
        {first}
        <small>
          <SourcedValue mark tip={beside.tip}>
            {beside.text}
          </SourcedValue>
        </small>
      </span>
    )
  }
}

type Row = {
  key: string
  name: ReactNode
  text: string
  to?: string
  anchor?: string | null
  links?: number
  rank?: number | null
  follow?: boolean | null
  first: string | null
  seen?: string | null
}
const short = (url: string) => url.replace(/^https?:\/\/(www\.)?/u, '').replace(/\/$/u, '')
// The list on display when the values of the second supplier are chosen. Where it has none, the
// one at hand stays.
export const foreignList = (second: SecondLinks | undefined, table: BacklinkTableName) =>
  second?.main === 'seranking' && table !== 'pages' && (second.data?.[table] || !second.held)
    ? { second, table }
    : undefined
// One list of the second supplier. It is stored whole up to the size that was bought, so search
// and order work on the rows at hand.
export function SecondList({
  second,
  table,
  text,
  toolbar,
  exporting,
  exported,
}: {
  exporting: boolean
  exported: () => void
  second: SecondLinks
  table: Exclude<BacklinkTableName, 'pages'>
  text: string
  toolbar: ReactNode
}) {
  const { t, locale, site, generation } = usePage()
  const { tip } = useCompared()
  const [{ page, size }, turn] = useState({ page: 1, size: 25 })
  const [order, setOrder] = useState({ column: table === 'links' ? 'rank' : 'links', descending: true })
  const api = useSuppliedApi()
  const page0 = second.data?.[table]
  const file = useMarketExport([second.domain, table, text, order])
  useEffect(() => {
    if (!exporting) return
    if (page0)
      file.run(async (signal) => {
        const { name, content } = await api.linkFile(
          {
            domain: second.domain,
            part: table,
            listId: page0.listId,
            search: text,
            sort: order.column as SuppliedFile['sort'],
            descending: order.descending,
          },
          signal,
        )
        return { checks: [], write: () => downloadBlob(name, content) }
      })
    exported()
  }, [exporting])
  // Rows beyond the first answer follow on request.
  const [more, setMore] = useState(false)
  const rest = useQuery({
    queryKey: [
      ...['supplied-rest', generation, site.workspaceId, site.accessRevision],
      ...[second.domain, table, page0?.listId],
    ],
    enabled: more && !!page0?.nextCursor,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const rows: Row[] = []
      let cursor = page0?.nextCursor
      while (cursor) {
        const next: LinkData = await api.links({ domain: second.domain, limit: '500', cursor }, signal)
        const batch = next[table]
        if (
          !page0 ||
          !batch ||
          batch.listId !== page0.listId ||
          batch.total !== page0.total ||
          batch.rows.length !== Math.min(500, page0.total - Number(cursor))
        )
          throw new RequestError('conflict')
        rows.push(...rowsOf(next, table))
        cursor = batch.nextCursor
      }
      return rows
    },
  })
  const all = [...(second.data ? rowsOf(second.data, table) : []), ...(rest.data ?? [])]
  const needle = text.trim().toLowerCase()
  const found = needle ? all.filter((row) => row.text.toLowerCase().includes(needle)) : all
  const at = page0?.observedAt ?? 0
  const figure = (title: string, value: number | null | undefined) =>
    value == null ? (
      <span className="bl2-nil">–</span>
    ) : (
      <SourcedValue
        className="bl2-num"
        tip={tip(title, [sourced('seranking', value, number(value, locale), at)])}
      >
        {number(value, locale)}
      </SourcedValue>
    )
  const day = (value: string | null | undefined) => (value ? longDay(value, locale) : '–')
  const column = (
    id: string,
    title: string,
    display: (row: Row) => ReactNode,
    sort?: (row: Row) => string | number,
    numeric = false,
  ): Column<Row> => ({
    ...{ id, title, display, numeric },
    ...(sort && { sort, sortLabel: t('b2SortBy', { column: title }) }),
  })
  const first = column(
    'first',
    t('b2FirstSeen'),
    (row) => day(row.first),
    (row) => row.first ?? '',
  )
  const links = column(
    'links',
    t('b2Links'),
    (row) => figure(t('b2Links'), row.links),
    (row) => row.links ?? 0,
    true,
  )
  const name = {
    domains: t('b2Domain'),
    links: t('b2FromPage'),
    anchors: t('b2Anchor'),
  }[table]
  const columns: Column<Row>[] = [
    {
      ...column(
        'name',
        name,
        (row) => row.name,
        (row) => row.text,
      ),
      mobile: true,
    },
    ...(table === 'links'
      ? [
          column('anchor', t('b2Anchor'), (row) => (
            <span className="bl2-clip">
              {row.anchor || <span className="sub">{t('b2NoText')}</span>}
            </span>
          )),
          column('to', t('b2ToPage'), (row) => <code className="bl2-path">{row.to}</code>),
          {
            ...column(
              'rank',
              t('b2Authority'),
              (row) => figure(t('b2Authority'), row.rank),
              (row) => row.rank ?? -1,
              true,
            ),
            mobile: true,
          },
          column('attribute', t('b2KindPlace'), (row) =>
            row.follow == null ? (
              <span className="bl2-nil">–</span>
            ) : (
              <span className={'bl2-attr ' + (row.follow ? 'follow' : 'nofollow')}>
                {row.follow ? 'follow' : 'nofollow'}
              </span>
            ),
          ),
          column(
            'first',
            t('b2FirstLast'),
            (row) => (
              <span className="bl2-authority">
                <span>{day(row.first)}</span>
                {row.seen && (
                  <span className="sub">{t('b2LastSeen', { date: longDay(row.seen, locale) })}</span>
                )}
              </span>
            ),
            (row) => row.first ?? '',
          ),
        ]
      : [{ ...links, mobile: true }, ...(table === 'domains' ? [first] : [])]),
  ]
  const by = columns.find((entry) => entry.id === order.column)?.sort
  const rows = by ? found.toSorted((a, b) => compareSupplied(by(a), by(b), order.descending)) : found
  const from = Math.min(page, Math.max(1, Math.ceil(rows.length / size)))
  return (
    <section
      className="panel bl2-table bl2-supplied"
      aria-label={t(('b2Table_' + table) as 'b2Table_domains')}
    >
      {toolbar}
      {file.problem}
      {rest.isError && <LoadProblem query={rest} />}
      <DataTable<Row>
        caption={t(('b2Table_' + table) as 'b2Table_domains')}
        rows={rows.slice((from - 1) * size, from * size)}
        columns={columns}
        identify={(row) => row.key}
        serverSort={{
          ...order,
          change: (column, descending) => {
            setOrder({ column, descending })
            turn({ page: 1, size })
          },
        }}
        empty={<p className="bl2-empty sub">{t(page0 ? 'kwNoResults' : 'b2NotMeasured')}</p>}
      />
      {page0 && page0.total > all.length && (
        <p className="sub bl2-excerpt">
          {t('dsoShown', { shown: number(all.length, locale), total: number(page0.total, locale) })}{' '}
          {page0.nextCursor && !rest.data && (
            <Button
              variant="link"
              icon={rest.isFetching ? 'loading' : undefined}
              disabled={rest.isFetching}
              onClick={() => {
                if (more) rest.refetch().catch(() => undefined)
                setMore(true)
              }}
            >
              {t('dsoMore')}
            </Button>
          )}
        </p>
      )}
      <Pager
        page={from}
        pageSize={size}
        total={rows.length}
        sizes={[10, 25, 50, 100]}
        change={(next) => turn({ page: next.page, size: next.pageSize })}
        text={pagerText(t, locale)}
      />
    </section>
  )
}

function rowsOf(data: LinkData, table: Exclude<BacklinkTableName, 'pages'>): Row[] {
  if (table === 'domains')
    return (data.domains?.rows ?? []).map((row) => ({
      ...{ key: row.refdomain, text: suppliedText(row), name: <bdi>{row.refdomain}</bdi> },
      ...{ links: row.backlinks, first: row.firstSeen },
    }))
  if (table === 'anchors')
    return (data.anchors?.rows ?? []).map((row, i) => ({
      ...{ key: i + (row.anchor ?? ''), text: suppliedText(row), first: null, links: row.backlinks },
      name: <span className="bl2-clip">{row.anchor || <Empty />}</span>,
    }))
  return (data.links?.rows ?? []).map((row, i) => ({
    ...{ key: i + row.from, text: suppliedText(row) },
    ...{ anchor: row.anchor, to: URL.parse(row.to)?.pathname ?? row.to, rank: row.inlink_rank },
    ...{ first: row.firstSeen, seen: row.lastVisited },
    follow: row.nofollow === null ? null : !row.nofollow,
    name: (
      <a className="bl2-cell-link bl2-two" href={row.from} target="_blank" rel="noreferrer noopener">
        <span>{row.title ?? short(row.from)}</span>
        <span className="sub">{short(row.from)}</span>
      </a>
    ),
  }))
}
const Empty = () => {
  const { t } = usePage()
  return <span className="sub">{t('b2NoText')}</span>
}
