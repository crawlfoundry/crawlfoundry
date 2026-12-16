import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { DocumentId, type DocumentInfo } from '@crawlfoundry/contracts/documents'
import type { DomainMetrics, DomainReport } from '@crawlfoundry/contracts/domain-report'
import { rivalLimit, type Market } from '@crawlfoundry/contracts/keywords'
import type { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import type { LinkReport } from '@crawlfoundry/contracts/link-report'
import {
  Badge,
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Loading,
  Notice,
  Panel,
  Select,
  Values,
  type Column,
} from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { Pages, RemoveDocument } from './documents.tsx'
import { candidate } from './domains-data.ts'
import { comparisonGroup } from './domains-rival-data.ts'
import { LoadProblem } from './evidence.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { KeywordTransfer, PickCheck, usePicks } from './domain-overview-transfer.tsx'
import { hiddenPicks } from './domain-overview-picks.ts'
import { useOrderUpdates } from './keyword-orders.tsx'
import { regionParams } from './keyword-research-opportunities.ts'
import { validOffers } from './market-library-data.ts'
import { useMarketWindow } from './market-picker.tsx'
import { MarketPurchase, OrderSummary, RecoverPurchase } from './market-purchase.tsx'
import {
  arrangeRows,
  catalogEntries,
  comparisonBase,
  documentKind,
  joinable,
  monthly,
  pageWithin,
  positionStack,
  reportBody,
  reportKind,
  reportNames,
  rivalShare,
  sameReport,
  segmentGroups,
  sharedSide,
  stackTotal,
  stackValues,
  topTen,
  type BodyType,
  type ReportBody,
  type ReportRequest,
  type TableSort,
} from './market-report-data.ts'
import type { TableLabel } from './market-report-messages.ts'
import type { Locale, Translate } from './messages.ts'

type Target = { domain: string; market: Market }
type Report = DomainReport | LinkReport
type Only<T extends Report['type']> = Extract<Report, { type: T }>

const count = (value: number | undefined, locale: Locale) =>
  value === undefined ? '–' : value.toLocaleString(locale, { maximumFractionDigits: 0 })
const monthName = (month: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    Date.parse(month.slice(0, 7) + '-01'),
  )
function sum(...values: (number | undefined)[]) {
  const known = values.filter((value) => value !== undefined)
  return known.length ? known.reduce((a, b) => a + b, 0) : undefined
}

function useCatalog(
  kind: 'domainReport' | 'linkReport',
  target: Target,
  type?: BodyType,
  enabled = true,
) {
  const { client, site } = usePage()
  const { from, to } = useMarketWindow()
  const input = { kind, ...target, from, to, page: 1, ...(type && { reportType: type }) }
  return useSiteQuery(
    ['report-catalog', input],
    async (signal) => {
      const index = await client.browse(input, signal)
      if (
        index.workspaceId !== site.workspaceId ||
        index.items.some(
          (item) =>
            item.workspaceId !== site.workspaceId ||
            item.kind !== kind ||
            (type !== undefined && item.reportType !== type),
        )
      )
        throw new RequestError('proxy')
      return index
    },
    enabled,
  )
}

function useReport(type: BodyType, target: Target, id: string | undefined, enabled: boolean) {
  const { client, site } = usePage()
  const { from, to } = useMarketWindow()
  return useSiteQuery(
    ['market-report', type, target, id, from, to],
    async (signal) => {
      const key = DocumentId.safeParse(id)
      if (!key.success) throw new RequestError('not_found')
      const doc = await client.document(documentKind(type), key.data, signal)
      const body = reportBody(doc, site.workspaceId, key.data, type, { ...target, from, to })
      if (!body) throw new RequestError('proxy')
      return body
    },
    enabled && !!id,
  )
}

// Each module has its own dialog. A free check of saved data precedes any price.
export function ReportOrder({
  request,
  target,
  close,
  done,
}: {
  request: ReportRequest
  target: Target
  close: () => void
  done: (id: string) => void
}) {
  const { t, locale, site, client, data, generation } = usePage()
  const { from, to } = useMarketWindow()
  const selection: MarketSelection = {
    kind: reportKind(request.type),
    ...target,
    from,
    to,
    page: 1,
  }
  const { pending, run, problem, clear } = useCommand(JSON.stringify(request))
  const offers = useSiteQuery(['market-offers', selection], async (signal) => {
    const value = await client.marketOffers(selection, signal)
    if (
      !validOffers(value, selection, site.workspaceId) ||
      (value.order && (value.order.domain !== selection.domain || value.order.kind !== selection.kind))
    )
      throw new RequestError('proxy')
    return value
  })
  const list = offers.data
  const order = list?.order && sameReport(list.order.report, request) ? list.order : undefined
  const active = order?.state === 'queued' || order?.state === 'checking'
  const purchase = list?.enabled ? list.purchase : undefined
  const scope = JSON.stringify([
    data.identity.session,
    generation,
    site.workspaceId,
    site.accessRevision,
  ])
  const [attempt, remember] = useState<{ scope: string; quote: MarketQuote }>()
  const expected = attempt?.scope === scope && attempt.quote.id !== order?.id ? attempt.quote : undefined
  const { refetch } = offers
  const check = useCallback(() => {
    refetch({ cancelRefetch: false }).catch(() => undefined)
  }, [refetch])
  useOrderUpdates(active, check)
  const name = t(reportNames[request.type])
  function finish(id: string) {
    close()
    done(id)
  }
  return (
    <Dialog
      title={t('mrAddLabel', { name })}
      close={() => {
        if (!pending) close()
      }}
      closeLabel={t('close')}
      dismissible={!pending}
    >
      <div className="stack">
        <div>
          <strong>
            <bdi>{target.domain}</bdi>
          </strong>
          <div className="sub">
            {[
              target.market.market,
              target.market.language,
              t(target.market.device === 'mobile' ? 'kwMobile' : 'kwDesktop'),
              target.market.location,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <div className="sub">
            {formatDay(from, locale)} – {formatDay(to, locale)}
          </div>
        </div>
        <p className="sub">{t('mrFree')}</p>
        {offers.isError ? (
          <LoadProblem error={offers.error} retry={check} />
        ) : !list ? (
          <Loading label={t('loading')} />
        ) : null}
        {order && !expected && <OrderSummary order={order} finish={finish} busy={pending} />}
        {expected ? (
          <RecoverPurchase
            quote={expected}
            purchase={active || order?.state === 'unresolved' ? undefined : purchase}
            selection={selection}
            report={request}
            busy={pending || offers.isFetching}
            run={run}
            check={check}
            finish={finish}
            clear={() => {
              remember(undefined)
              clear()
              check()
            }}
          />
        ) : purchase ? (
          !active &&
          order?.state !== 'unresolved' && (
            <MarketPurchase
              key={JSON.stringify([purchase, order?.id, site.accessRevision, generation])}
              freeOption={false}
              purchase={purchase}
              selection={selection}
              report={request}
              busy={pending || offers.isFetching}
              run={run}
              check={check}
              accepted={(quote) => remember({ scope, quote })}
              finish={finish}
            />
          )
        ) : (
          list && !order && <Notice tone="amber" title={t('mrUnavailable')} />
        )}
        {problem}
        <Button variant="ghost" disabled={pending} onClick={close}>
          {t('close')}
        </Button>
      </div>
    </Dialog>
  )
}

function Coverage({ body }: { body: ReportBody }) {
  const { t, locale } = usePage()
  const { report, total, partial } = body
  const n = report.rows.length
  const fixed = report.type === 'totals' || report.type === 'linkTotals'
  const months = report.type === 'history' || report.type === 'linkHistory'
  return (
    <div className="feature-row split sub mr-meta">
      <span>
        {t('mrAsOf', { date: formatDay(body.date, locale) })} · {t('mkOrdered')}
      </span>
      <span>
        {fixed
          ? t('mrTotalsNote')
          : months
            ? t('mrSeparate')
            : total !== undefined && total > n
              ? t('mrSample', { n, total })
              : t(partial ? 'mrExcerpt' : 'mrComplete', { n })}
      </span>
      {partial && <Badge tone="amber">{t('mkPartial')}</Badge>}
    </div>
  )
}

function entryLabel(item: DocumentInfo, locale: Locale) {
  return [item.snapshot && formatDay(item.snapshot.date, locale), item.title].filter(Boolean).join(' · ')
}

function Section({
  type,
  target,
  request = { type },
  lazy = false,
  tools,
  children,
}: {
  type: BodyType
  target: Target
  request?: ReportRequest | null
  lazy?: boolean
  tools?: ReactNode
  children: (report: Report, body: ReportBody) => ReactNode
}) {
  const { t, locale, site, search, go, path } = usePage()
  const kind = documentKind(type) === 'linkReport' ? 'linkReport' : 'domainReport'
  const shared = useCatalog(kind, target)
  // A deleted entry leaves at once, before the catalogue answers again.
  const [removed, remove] = useState<string>()
  const keep = (items: DocumentInfo[]) =>
    catalogEntries(items, type).filter((item) => item.id !== removed)
  const listed = shared.data ? keep(shared.data.items) : []
  // The shared page holds the newest entries. Ask for this module only when it is missing there.
  const deeper = !!shared.data && !listed.length && shared.data.total > shared.data.items.length
  const own = useCatalog(kind, target, type, deeper)
  const catalog = deeper ? own : shared
  const entries = deeper ? (own.data ? keep(own.data.items) : []) : listed
  // A receipt link names one saved document of this module. The read still checks its scope.
  const linked = search.modul === type ? search.reportDoc : undefined
  const [chosen, choose] = useState(linked)
  const [shown, show] = useState(!lazy || !!linked)
  const [ordering, order] = useState(false)
  const place = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (linked) place.current?.scrollIntoView({ block: 'start' })
  }, [linked])
  const id = chosen ?? entries[0]?.id
  const body = useReport(type, target, id, shown)
  const name = t(reportNames[type])
  const current = entries.find((item) => item.id === id)
  // A deleted or stale receipt link falls back to the newest saved entry and leaves the address.
  function forget(gone?: string) {
    if (gone) remove(gone)
    choose(undefined)
    if (linked) go(path, { ...search, reportDoc: undefined, modul: undefined })
  }
  const missing = body.error instanceof RequestError && body.error.code === 'not_found'
  return (
    <Panel
      className="mr-report"
      title={name}
      tools={
        <div className="feature-row">
          {current && (
            <RemoveDocument
              record={current}
              label={name + ' · ' + entryLabel(current, locale)}
              done={(gone) => {
                forget(gone.id)
                catalog.refetch().catch(() => undefined)
              }}
            />
          )}
          {site.canStart && (
            <Button
              icon={id ? 'refresh' : 'plus'}
              aria-label={t(id ? 'mrUpdateLabel' : 'mrAddLabel', { name })}
              disabled={!request}
              onClick={() => order(true)}
            >
              {t(id ? 'mrUpdate' : 'mrAdd')}
            </Button>
          )}
        </div>
      }
    >
      <div ref={place} className="feature-pad stack compact">
        {tools}
        {removed && <Notice icon="trash" title={t('drmRemoved')} />}
        {catalog.isError ? (
          <LoadProblem
            error={catalog.error}
            retry={() => {
              catalog.refetch().catch(() => undefined)
            }}
          />
        ) : !catalog.data ? (
          <Loading label={t('loading')} />
        ) : !id ? (
          <Notice icon="search" title={t('mrMissing')} description={t('mrFree')} />
        ) : (
          <>
            {(entries.length > 1 || !current) && (
              <Select
                label={t('mrStored')}
                value={id}
                options={[
                  ...(current ? [] : [{ value: id, label: t('mrStored') }]),
                  ...entries.map((item) => ({ value: item.id, label: entryLabel(item, locale) })),
                ]}
                change={choose}
              />
            )}
            {!shown ? (
              <div className="feature-row split">
                <span className="sub">{current && entryLabel(current, locale)}</span>
                <Button icon="eye" aria-label={t('mrShowLabel', { name })} onClick={() => show(true)}>
                  {t('mrShow')}
                </Button>
              </div>
            ) : missing ? (
              <Notice
                tone="amber"
                icon="search"
                title={t('drmGone')}
                action={<Button onClick={() => forget()}>{t('drmCurrent')}</Button>}
              />
            ) : (
              <ResultPanel query={body}>
                {(value) => (
                  // Another saved report starts again with its own order, no search and page one.
                  <Fragment key={id}>
                    <Coverage body={value} />
                    {children(value.report, value)}
                  </Fragment>
                )}
              </ResultPanel>
            )}
          </>
        )}
      </div>
      {ordering && request && (
        <ReportOrder
          request={request}
          target={target}
          close={() => order(false)}
          done={(doc) => {
            remove(undefined)
            choose(doc)
            show(true)
            catalog.refetch().catch(() => undefined)
          }}
        />
      )}
    </Panel>
  )
}

const size = 25
type Find<T> = { label: TableLabel; text: (row: T) => (string | null | undefined)[] }
// Search and order cover every saved row before paging and never load or buy data.
// Monthly series define no `sort` and no search, so they stay chronological.
function Rows<T>({
  caption,
  rows,
  columns,
  id,
  find,
  selection,
}: {
  caption: string
  rows: T[]
  columns: Column<T>[]
  id: (row: T) => string
  find?: Find<T>
  // Receives the rows on screen. A selection outside this table survives search, order and pages.
  selection?: ((shown: T[]) => ReactNode) | undefined
}) {
  const { t, locale } = usePage()
  const [page, show] = useState(1)
  const [query, search] = useState('')
  const [sort, order] = useState<TableSort>()
  const sortable = columns.filter((column) => column.sort)
  const list = arrangeRows(rows, {
    query,
    ...(find && { text: find.text }),
    key: columns.find((column) => column.id === sort?.column)?.sort,
    descending: sort?.descending ?? false,
    locale,
  })
  const current = pageWithin(page, list.length, size)
  const shown = list.slice((current - 1) * size, current * size)
  const searching = !!find && query.trim() !== ''
  function arrange(next: TableSort | undefined) {
    order(next)
    show(1)
  }
  function lookFor(value: string) {
    search(value)
    show(1)
  }
  return (
    <>
      {rows.length > 1 && (find || sortable.length > 0) && (
        <div className="feature-row mr-rival">
          {find && <Field label={t(find.label)} value={query} maxLength={200} change={lookFor} />}
          {sortable.length > 0 && (
            <Select
              label={t('mrtSort')}
              value={sort ? sort.column + ':' + (sort.descending ? 'desc' : 'asc') : ''}
              options={[
                { value: '', label: t('mrtOriginal') },
                ...sortable.flatMap((column) => [
                  { value: column.id + ':desc', label: t('mrtDown', { name: column.title }) },
                  { value: column.id + ':asc', label: t('mrtUp', { name: column.title }) },
                ]),
              ]}
              change={(value) => {
                const [column = '', direction] = value.split(':')
                arrange(column ? { column, descending: direction === 'desc' } : undefined)
              }}
            />
          )}
          {find && (
            <span className="sub" role="status">
              {searching ? t('mrtHits', { n: list.length, total: rows.length }) : ''}
            </span>
          )}
        </div>
      )}
      {selection?.(shown)}
      <div className="feature-data mr-table">
        <DataTable
          caption={caption}
          rows={shown}
          columns={columns}
          identify={id}
          serverSort={{
            column: sort?.column ?? '',
            descending: sort?.descending ?? false,
            // A new column starts with the largest numbers or with A to Z.
            change: (column, descending) =>
              arrange({
                column,
                descending:
                  column === sort?.column
                    ? descending
                    : !!columns.find((item) => item.id === column)?.numeric,
              }),
          }}
          empty={
            searching ? (
              <Notice
                icon="search"
                title={t('mrtNone')}
                description={t('mrtNoneHint')}
                action={
                  <Button variant="ghost" icon="close" onClick={() => lookFor('')}>
                    {t('mrtClear')}
                  </Button>
                }
              />
            ) : (
              <p className="sub">{t('mlEmpty')}</p>
            )
          }
        />
        {list.length > size && <Pages page={current} total={list.length} limit={size} change={show} />}
      </div>
    </>
  )
}

function Address({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {url}
    </a>
  )
}

function Totals({
  report,
  more,
}: {
  report: Only<'totals'>
  more?: ((filter: string) => void) | undefined
}) {
  const { t, locale } = usePage()
  const row = report.rows[0]
  if (!row) return <p className="sub">{t('mlEmpty')}</p>
  const { organic, paid } = row
  const groups = segmentGroups(organic)
  const top = Math.max(1, ...groups.map((group) => group.count ?? 0))
  const moves = (segment: DomainMetrics['organic']) =>
    (
      [
        ['dmEntered', segment?.new],
        ['dmImproved', segment?.up],
        ['dmFell', segment?.down],
        ['dmDropped', segment?.lost],
      ] as const
    )
      .map(([label, value]) => t(label) + ' · ' + count(value, locale))
      .join(' · ')
  return (
    <>
      <Values
        items={[
          {
            label: t('kwOrganic') + ' · ' + t('mrKeywords'),
            icon: 'search',
            value: count(organic?.keywords, locale),
          },
          {
            label: t('doOrganicTraffic'),
            icon: 'trend',
            tone: 'purple',
            value: count(organic?.traffic, locale),
            note: t('mrValueUsd') + ' · ' + count(organic?.trafficValueUsd, locale),
          },
          {
            label: t('dmPaid') + ' · ' + t('mrKeywords'),
            icon: 'wallet',
            tone: 'amber',
            value: count(paid?.keywords, locale),
            note: t('doTraffic') + ' · ' + count(paid?.traffic, locale),
          },
        ]}
      />
      <div className="do-pair">
        <section aria-label={t('mrGroups')}>
          <strong>{t('mrGroups')}</strong>
          <div className="do-bars">
            {groups.map(({ id, label, count: n }) => (
              <Button key={id} variant="ghost" disabled={!more || !n} onClick={() => more?.(id)}>
                <span>
                  <span className="sr">{t('kwPosition')} </span>
                  {label}
                </span>
                <progress max={top} value={n ?? 0} aria-hidden="true" />
                <strong>{count(n, locale)}</strong>
              </Button>
            ))}
          </div>
          <p className="sub">{t(more ? 'mrGroupsNote' : 'mrNoKeywords')}</p>
        </section>
        <section className="stack compact" aria-label={t('mrMovement')}>
          <strong>{t('mrMovement')}</strong>
          <span>
            {t('kwOrganic')} · {moves(organic)}
          </span>
          {paid && (
            <span>
              {t('dmPaid')} · {moves(paid)}
            </span>
          )}
          {paid?.keywords !== undefined && paid.keywords > 0 && more && (
            <Button variant="link" onClick={() => more('paid')}>
              {t('mrPaidOpen')}
            </Button>
          )}
        </section>
      </div>
    </>
  )
}

type Month<T> = { month: string; row: T | null }
type Part = { id: string; label: string }
// One bar per month. A missing month stays empty instead of joining its neighbours.
// Stacked parts use the ranking colours and show only known values. Unknown parts stay out.
function MonthBars<T>({
  name,
  series,
  read,
  parts,
}: {
  name: string
  series: Month<T>[]
  read: (row: T) => readonly (number | undefined)[]
  parts?: readonly Part[]
}) {
  const { t, locale } = usePage()
  const stacks = series.map(({ month, row }) => {
    const values = row ? read(row) : []
    return { month, values, ...stackTotal(values) }
  })
  const top = Math.max(1, ...stacks.map(({ total }) => total ?? 0))
  const first = series[0]
  const last = series.at(-1)
  if (!first || !last) return null
  const filled = stacks.filter(({ total }) => total !== undefined).length
  const partial = stacks.filter((stack) => stack.partial).length
  const coverage = parts
    ? [
        t('mrStackCoverage', { n: filled, total: series.length }),
        partial ? t('mrStackPartial', { n: partial }) : '',
      ]
        .filter(Boolean)
        .join(' ')
    : ''
  const label = [
    t('mrTrend', { name }),
    monthName(first.month, locale) + ' – ' + monthName(last.month, locale),
    parts?.map((part) => part.label).join(', '),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      <svg
        className="mr-chart"
        viewBox={'0 0 ' + series.length + ' 1'}
        preserveAspectRatio="none"
        role="img"
        aria-label={coverage ? label + '. ' + coverage : label}
      >
        {stacks.map(({ month, values }, i) => {
          let base = 1
          return values.map((n, k) => {
            if (!n) return null
            const height = n / top
            base -= height
            const part = parts?.[k]
            // A path keeps the part colour. Plain bars keep the chart colour.
            return part ? (
              <path
                key={month + part.id}
                className={'rn-' + part.id}
                d={'M' + (i + 0.1) + ' ' + base + 'h0.8v' + height + 'h-0.8z'}
              />
            ) : (
              <rect key={month + k} x={i + 0.1} width={0.8} y={base} height={height} />
            )
          })
        })}
      </svg>
      {parts && (
        <>
          <div role="group" aria-label={name} className="rn-legend sub">
            {parts.map(({ id, label }) => (
              <span key={id}>
                <i className={'rn-' + id} />
                {label}
              </span>
            ))}
          </div>
          <p className="sub">{coverage}</p>
        </>
      )}
    </>
  )
}
function monthColumn<T>(t: Translate, locale: Locale): Column<Month<T>> {
  return {
    id: 'month',
    title: t('mrMonth'),
    mobile: true,
    display: ({ month, row }) => (
      <>
        {monthName(month, locale)}
        {!row && <span className="sub"> · {t('mrNoValue')}</span>}
      </>
    ),
  }
}
function value<T>(
  id: string,
  title: string,
  read: (row: T) => number | undefined,
  locale: Locale,
  mobile = false,
): Column<Month<T>> {
  return {
    id,
    title,
    mobile,
    numeric: true,
    display: ({ row }) => (row ? count(read(row), locale) : '–'),
  }
}

function History({ report }: { report: Only<'history'> }) {
  const { t, locale } = usePage()
  type Row = Only<'history'>['rows'][number]
  const series = monthly(report.rows, (row) => row.month)
  return (
    <>
      <MonthBars
        name={t('mrGroups')}
        series={series}
        read={(row) => stackValues(row.organic)}
        parts={positionStack}
      />
      <Rows
        caption={t('mrHistory')}
        rows={series.toReversed()}
        id={(row) => row.month}
        columns={[
          monthColumn<Row>(t, locale),
          value<Row>('organic', t('kwOrganic'), (r) => r.organic?.keywords, locale, true),
          {
            id: 'ranked',
            title: t('mrRanked'),
            numeric: true,
            display: ({ row }) => {
              const { total, partial } = stackTotal(row ? stackValues(row.organic) : [])
              return (
                <>
                  {count(total, locale)}
                  {partial && <span className="sub"> · {t('mrPartialValue')}</span>}
                </>
              )
            },
          },
          value<Row>('top10', t('mrTop10'), (r) => topTen(r.organic), locale),
          value<Row>('traffic', t('doOrganicTraffic'), (r) => r.organic?.traffic, locale, true),
          value<Row>('paid', t('dmPaid'), (r) => r.paid?.keywords, locale),
        ]}
      />
    </>
  )
}

function TopPages({ report }: { report: Only<'pages'> }) {
  const { t, locale } = usePage()
  type Row = Only<'pages'>['rows'][number]
  const columns: Column<Row>[] = [
    {
      id: 'url',
      title: t('doLanding'),
      mobile: true,
      display: (r) => <Address url={r.url} />,
      sort: (r) => r.url,
    },
    {
      id: 'keywords',
      title: t('mrKeywords'),
      numeric: true,
      mobile: true,
      display: (r) => count(r.organic?.keywords, locale),
      sort: (r) => r.organic?.keywords ?? '',
    },
    {
      id: 'top3',
      title: t('mrTop3'),
      numeric: true,
      display: (r) => count(sum(r.organic?.pos1, r.organic?.pos2_3), locale),
      sort: (r) => sum(r.organic?.pos1, r.organic?.pos2_3) ?? '',
    },
    {
      id: 'traffic',
      title: t('doTraffic'),
      numeric: true,
      mobile: true,
      display: (r) => count(r.organic?.traffic, locale),
      sort: (r) => r.organic?.traffic ?? '',
    },
    {
      id: 'paid',
      title: t('dmPaid'),
      numeric: true,
      display: (r) => count(r.paid?.keywords, locale),
      sort: (r) => r.paid?.keywords ?? '',
    },
  ]
  return (
    <Rows
      caption={t('mrPages')}
      rows={report.rows}
      id={(r) => r.url}
      columns={columns}
      find={{ label: 'mrtSearchUrl', text: (r) => [r.url] }}
    />
  )
}

// Opens the existing domain comparison with the current group and the chosen competitors.
// The link keeps market, location, period and a valid saved snapshot. It loads or buys nothing.
function RivalCompare({
  target,
  base,
  picked,
  shown,
  clear,
}: {
  target: Target
  base: string[]
  picked: string[]
  shown: string[]
  clear: () => void
}) {
  const { t, site, search, openSite } = usePage()
  const group = comparisonGroup([...base, ...picked].join(','), site.domain)
  const hidden = hiddenPicks(picked, shown)
  const saved = (id: string | undefined) => (DocumentId.safeParse(id).success ? id : undefined)
  return (
    <div className="feature-toolbar">
      <div className="stack compact" aria-live="polite">
        <strong>
          {t('mrGroupCount', { count: group?.length ?? base.length, limit: rivalLimit })}
          {hidden > 0 && ' · ' + t('doPickedHidden', { n: hidden })}
        </strong>
        <span className="sub">{t('dmRivalLink')}</span>
      </div>
      <div className="feature-row">
        {picked.length > 0 && (
          <Button variant="ghost" icon="close" onClick={clear}>
            {t('kwClear')}
          </Button>
        )}
        <Button
          icon="layers"
          disabled={!picked.length || !group}
          onClick={() => {
            if (!group) return
            openSite(site, '/domains', {
              ...regionParams(target.market),
              kwLocation: target.market.location ?? undefined,
              zeit: search.zeit ?? '30',
              term: target.domain === site.domain ? undefined : target.domain,
              marketDoc: saved(search.marketDoc),
              linkDoc: saved(search.linkDoc),
              rivals: group.join(','),
            })
          }}
        >
          {t('dmRivalCompare')} · {picked.length}
        </Button>
      </div>
    </div>
  )
}

function Rivals({
  report,
  target,
  analyze,
  compare,
}: {
  report: Only<'rivals'>
  target: Target
  analyze: (domain: string) => void
  compare: (domain: string) => void
}) {
  const { t, locale, site, search } = usePage()
  type Row = Only<'rivals'>['rows'][number]
  const [picked, pick] = useState<string[]>([])
  const comparing = !!site.modules?.includes('competition')
  const base = comparisonBase(site.domain, target.domain, search.rivals)
  const room = rivalLimit - base.length
  function choice(domain: string) {
    if (!comparing || !joinable(domain, site.domain, [])) return null
    const fixed = !joinable(domain, site.domain, base)
    const checked = fixed || picked.includes(domain)
    const full = picked.length >= room || !joinable(domain, site.domain, [...base, ...picked])
    return (
      <Check
        hiddenLabel
        label={fixed ? t('mrInGroup', { domain }) : t('kwPick', { item: domain })}
        checked={checked}
        disabled={fixed || (!checked && full)}
        change={(on) => pick(on ? [...picked, domain] : picked.filter((item) => item !== domain))}
      />
    )
  }
  const own = (r: Row) => sharedSide(r.ownShared?.organic, r.intersections)
  const other = (r: Row) => sharedSide(r.shared?.organic, r.intersections)
  const columns: Column<Row>[] = [
    {
      id: 'domain',
      title: t('doDomain'),
      mobile: true,
      display: (r) => (
        <div className="kwr-term">
          {choice(r.domain)}
          <Button
            variant="link"
            aria-label={t('mrAnalyze', { domain: r.domain })}
            onClick={() => analyze(r.domain)}
          >
            <bdi>{r.domain}</bdi>
          </Button>
        </div>
      ),
      sort: (r) => r.domain,
    },
    {
      id: 'overlap',
      title: t('mrOverlap'),
      numeric: true,
      mobile: true,
      display: (r) => count(r.intersections, locale),
      sort: (r) => r.intersections ?? '',
    },
    {
      id: 'share',
      title: t('mrShare'),
      numeric: true,
      mobile: true,
      display: (r) => {
        const share = rivalShare(r)
        return share ? (
          <div className="cell-label">
            <span>
              {share.ratio.toLocaleString(locale, { style: 'percent', maximumSignificantDigits: 2 })}
            </span>
            <span className="sub">{t('mrShareOf', { shared: share.shared, base: share.base })}</span>
          </div>
        ) : (
          '–'
        )
      },
      sort: (r) => rivalShare(r)?.ratio ?? '',
    },
    {
      id: 'base',
      title: t('mrBase'),
      numeric: true,
      display: (r) => count(r.full?.organic?.keywords, locale),
      sort: (r) => r.full?.organic?.keywords ?? '',
    },
    {
      id: 'ownTraffic',
      title: t('mrOwnTraffic', { domain: target.domain }),
      numeric: true,
      display: (r) => count(own(r).traffic, locale),
      sort: (r) => own(r).traffic ?? '',
    },
    {
      id: 'rivalTraffic',
      title: t('mrRivalTraffic'),
      numeric: true,
      display: (r) => count(other(r).traffic, locale),
      sort: (r) => other(r).traffic ?? '',
    },
    {
      id: 'ownTop',
      title: t('mrOwnTop', { domain: target.domain }),
      numeric: true,
      display: (r) => count(own(r).top10, locale),
      sort: (r) => own(r).top10 ?? '',
    },
    {
      id: 'rivalTop',
      title: t('mrRivalTop'),
      numeric: true,
      display: (r) => count(other(r).top10, locale),
      sort: (r) => other(r).top10 ?? '',
    },
    {
      id: 'position',
      title: t('mrAvgPosition'),
      numeric: true,
      display: (r) =>
        r.averagePosition === undefined
          ? '–'
          : r.averagePosition.toLocaleString(locale, { maximumFractionDigits: 1 }),
      sort: (r) => r.averagePosition ?? '',
    },
    {
      id: 'gap',
      title: t('mrGap'),
      mobile: true,
      display: (r) => (
        <Button variant="link" onClick={() => compare(r.domain)}>
          {t('mrCheckGap', { domain: r.domain })}
        </Button>
      ),
    },
  ]
  return (
    <>
      <Rows
        caption={t('mrRivals')}
        rows={report.rows}
        id={(r) => r.domain}
        columns={columns}
        find={{ label: 'mrtSearchDomain', text: (r) => [r.domain] }}
        selection={
          comparing
            ? (shown) => (
                <RivalCompare
                  target={target}
                  base={base}
                  picked={picked}
                  shown={shown.map(({ domain }) => domain)}
                  clear={() => pick([])}
                />
              )
            : undefined
        }
      />
      <p className="sub">{t('mrSharedNote', { domain: target.domain })}</p>
    </>
  )
}

function Gap({
  report,
  rival,
  market,
}: {
  report: Only<'gap'>
  rival: string | undefined
  market: Market
}) {
  const { t, locale, site } = usePage()
  type Row = Only<'gap'>['rows'][number]
  // Terms go into this website's keyword dialog with the report's market. Nothing is bought.
  const writable = site.canStart && !!site.modules?.includes('keywords')
  const picks = usePicks(JSON.stringify([site.workspaceId, site.accessRevision, report.rival, market]))
  const columns: Column<Row>[] = [
    {
      id: 'phrase',
      title: t('mrKeywords'),
      mobile: true,
      display: (r) =>
        writable ? (
          <div className="kwr-term">
            <PickCheck picks={picks} phrase={r.phrase} />
            <bdi>{r.phrase}</bdi>
          </div>
        ) : (
          <bdi>{r.phrase}</bdi>
        ),
      sort: (r) => r.phrase,
    },
    {
      id: 'position',
      title: t('mrRivalPosition'),
      numeric: true,
      mobile: true,
      display: (r) => r.position + (r.absolute === undefined ? '' : ' (' + r.absolute + ')'),
      sort: (r) => r.position,
    },
    {
      id: 'url',
      title: t('doLanding'),
      display: (r) => <Address url={r.url} />,
      sort: (r) => r.url,
    },
    {
      id: 'volume',
      title: t('kwVolume'),
      numeric: true,
      display: (r) => count(r.stats?.volume ?? undefined, locale),
      sort: (r) => r.stats?.volume ?? '',
    },
    {
      id: 'traffic',
      title: t('doTraffic'),
      numeric: true,
      display: (r) => count(r.traffic, locale),
      sort: (r) => r.traffic ?? '',
    },
  ]
  return (
    <>
      <strong>{t('mrGapFor', { rival: report.rival })}</strong>
      {rival && rival !== report.rival && (
        <Notice tone="amber" title={t('mrGapOther', { shown: report.rival, rival })} />
      )}
      <Rows
        caption={t('mrGap')}
        rows={report.rows}
        id={(r) => r.phrase}
        columns={columns}
        find={{ label: 'mrtSearchKeyword', text: (r) => [r.phrase, r.url] }}
        selection={
          writable && report.rows.length > 0
            ? (shown) => (
                <KeywordTransfer
                  picks={picks}
                  visible={shown.map(({ phrase }) => phrase)}
                  market={market}
                />
              )
            : undefined
        }
      />
    </>
  )
}

function GapSection({ target, initial }: { target: Target; initial: string | undefined }) {
  const { t } = usePage()
  const [text, edit] = useState(initial ?? '')
  const [rival, choose] = useState(initial)
  const [invalid, warn] = useState<'domainHint' | 'dmDuplicate'>()
  const tools = (
    <>
      <form
        className="feature-row mr-rival"
        onSubmit={(event) => {
          event.preventDefault()
          const result = candidate(text, [target.domain])
          if ('error' in result) return warn(result.error)
          warn(undefined)
          choose(result.domain)
        }}
      >
        <Field
          type="text"
          optional
          label={t('mrRival')}
          value={text}
          maxLength={262}
          autoComplete="off"
          change={(value) => {
            edit(value)
            warn(undefined)
          }}
        />
        <Button type="submit">{t('mrShowGap')}</Button>
      </form>
      {invalid && <Notice alert tone="amber" title={t(invalid)} />}
      <p className="sub">{t('mrRivalHint', { domain: target.domain })}</p>
    </>
  )
  return (
    <Section
      type="gap"
      lazy={!initial}
      target={target}
      request={rival ? { type: 'gap', rival } : null}
      tools={tools}
    >
      {(report, body) =>
        report.type === 'gap' && <Gap report={report} rival={rival} market={body.market} />
      }
    </Section>
  )
}

function PaidSection({ target }: { target: Target }) {
  const { t, site, go, path, search } = usePage()
  const [ordering, order] = useState(false)
  const name = t('mrPaid')
  if (!site.canStart) return null
  return (
    <Panel
      className="mr-report"
      title={name}
      tools={
        <Button icon="plus" aria-label={t('mrAddLabel', { name })} onClick={() => order(true)}>
          {t('mrAdd')}
        </Button>
      }
    >
      <p className="feature-pad sub">
        {t('mrPaidSaved')} {t('mrFree')}
      </p>
      {ordering && (
        <ReportOrder
          request={{ type: 'paid' }}
          target={target}
          close={() => order(false)}
          done={(id) =>
            go(path, {
              ...search,
              marketDoc: id,
              ansicht: 'daten',
              status: 'paid',
              filter: 'hits',
              page: undefined,
              kwPage: undefined,
            })
          }
        />
      )}
    </Panel>
  )
}

export function DomainReports({
  domain,
  market,
  view,
  pages,
  more,
  analyze,
}: Target & {
  view: 'overview' | 'pages'
  pages: boolean
  more?: ((filter: string) => void) | undefined
  analyze: (domain: string) => void
}) {
  const target = { domain, market }
  const [rival, compare] = useState<string>()
  const gap = useRef<HTMLDivElement>(null)
  const topPages = (
    <Section type="pages" lazy={view !== 'pages'} target={target}>
      {(report) => report.type === 'pages' && <TopPages report={report} />}
    </Section>
  )
  if (view === 'pages') return topPages
  return (
    <div className="stack mr-reports">
      <Section type="totals" target={target}>
        {(report) => report.type === 'totals' && <Totals report={report} more={more} />}
      </Section>
      <Section type="history" target={target}>
        {(report) => report.type === 'history' && <History report={report} />}
      </Section>
      <Section type="rivals" lazy target={target}>
        {(report) =>
          report.type === 'rivals' && (
            <Rivals
              report={report}
              target={target}
              analyze={analyze}
              compare={(value) => {
                compare(value)
                gap.current?.scrollIntoView({ block: 'start' })
                gap.current?.focus({ preventScroll: true })
              }}
            />
          )
        }
      </Section>
      <div ref={gap} tabIndex={-1}>
        <GapSection key={rival} target={target} initial={rival} />
      </div>
      {pages && topPages}
      <PaidSection target={target} />
    </div>
  )
}

function Bars({ title, rows }: { title: string; rows: { name: string; count: number }[] | undefined }) {
  const { t, locale } = usePage()
  if (!rows?.length) return null
  const top = Math.max(1, ...rows.map((row) => row.count))
  return (
    <section aria-label={title}>
      <strong>{title}</strong>
      <ul className="mr-bars">
        {rows.map((row) => (
          <li key={row.name}>
            <bdi>{row.name}</bdi>
            <progress max={top} value={row.count} aria-hidden="true" />
            <strong>{count(row.count, locale)}</strong>
          </li>
        ))}
      </ul>
      <p className="sub">{t('mrTopTen')}</p>
    </section>
  )
}

function LinkTotals({ report }: { report: Only<'linkTotals'> }) {
  const { t, locale } = usePage()
  const row = report.rows[0]
  if (!row) return <p className="sub">{t('mlEmpty')}</p>
  const ratio = row.rank === undefined ? undefined : row.rank / 1000
  return (
    <>
      <Values
        items={[
          { label: t('mrBacklinks'), icon: 'link', value: count(row.links, locale) },
          {
            label: t('blDomains'),
            icon: 'globe',
            tone: 'blue',
            value: count(row.domains, locale),
            note: t('blNoFollow') + ' · ' + count(row.nofollowDomains, locale),
          },
          {
            label: t('doAuthority'),
            icon: 'shield',
            tone: 'purple',
            value: row.rank === undefined ? '–' : t('mrScale', { value: row.rank }),
            note:
              ratio === undefined
                ? t('doFeatureUnknown')
                : t(ratio < 1 / 3 ? 'blScaleLow' : ratio > 2 / 3 ? 'blScaleHigh' : 'blScaleMiddle'),
          },
          {
            label: t('mrBrokenLinks'),
            icon: 'warning',
            tone: 'amber',
            value: count(row.broken, locale),
            note: t('mrBrokenPages') + ' · ' + count(row.brokenPages, locale),
          },
        ]}
      />
      {row.rank !== undefined && <p className="sub">{t('mrRankAdvice')}</p>}
      <div className="do-pair">
        <Bars title={t('blTlds')} rows={row.tlds} />
        <Bars title={t('blPlatforms')} rows={row.platforms} />
      </div>
    </>
  )
}

function LinkHistory({ report }: { report: Only<'linkHistory'> }) {
  const { t, locale } = usePage()
  type Row = Only<'linkHistory'>['rows'][number]
  const series = monthly(report.rows, (row) => row.date)
  return (
    <>
      <MonthBars name={t('blDomains')} series={series} read={(row) => [row.domains]} />
      <Rows
        caption={t('mrLinkHistory')}
        rows={series.toReversed()}
        id={(row) => row.month}
        columns={[
          monthColumn<Row>(t, locale),
          value<Row>('links', t('mrBacklinks'), (r) => r.links, locale, true),
          value<Row>('domains', t('blDomains'), (r) => r.domains, locale, true),
          value<Row>('rank', t('doAuthority'), (r) => r.rank, locale),
        ]}
      />
    </>
  )
}

type Live = {
  links: number
  domains?: number | undefined
  first?: string | undefined
  nofollow?: number | undefined
}
function liveColumns<T extends Live>(t: Translate, locale: Locale): Column<T>[] {
  return [
    {
      id: 'links',
      title: t('mrBacklinks'),
      numeric: true,
      mobile: true,
      display: (r) => count(r.links, locale),
      sort: (r) => r.links,
    },
    {
      id: 'domains',
      title: t('blDomains'),
      numeric: true,
      display: (r) => count(r.domains, locale),
      sort: (r) => r.domains ?? '',
    },
    {
      id: 'nofollow',
      title: t('blNoFollow'),
      numeric: true,
      display: (r) => count(r.nofollow, locale),
      sort: (r) => r.nofollow ?? '',
    },
    {
      id: 'first',
      title: t('blFirst'),
      display: (r) => (r.first ? formatDay(r.first, locale) : '–'),
      sort: (r) => r.first ?? '',
    },
  ]
}

function Anchors({ report }: { report: Only<'anchors'> }) {
  const { t, locale } = usePage()
  type Row = Only<'anchors'>['rows'][number]
  return (
    <Rows
      caption={t('mrAnchors')}
      rows={report.rows}
      id={(r) => 'a:' + (r.anchor ?? '')}
      find={{ label: 'mrtSearchAnchor', text: (r) => [r.anchor] }}
      columns={[
        {
          id: 'anchor',
          title: t('blAnchor'),
          mobile: true,
          display: (r: Row) => (r.anchor === null ? t('blNoAnchor') : <bdi>{r.anchor}</bdi>),
          sort: (r: Row) => r.anchor ?? '',
        },
        ...liveColumns<Row>(t, locale),
      ]}
    />
  )
}

function Referrers({
  report,
  analyze,
}: {
  report: Only<'referrers'>
  analyze: (domain: string) => void
}) {
  const { t, locale } = usePage()
  type Row = Only<'referrers'>['rows'][number]
  return (
    <Rows
      caption={t('mrReferrers')}
      rows={report.rows}
      id={(r) => r.domain}
      find={{ label: 'mrtSearchDomain', text: (r) => [r.domain] }}
      columns={[
        {
          id: 'domain',
          title: t('doDomain'),
          mobile: true,
          display: (r: Row) => (
            <Button
              variant="link"
              aria-label={t('mrAnalyze', { domain: r.domain })}
              onClick={() => analyze(r.domain)}
            >
              <bdi>{r.domain}</bdi>
            </Button>
          ),
          sort: (r: Row) => r.domain,
        },
        {
          id: 'rank',
          title: t('doAuthority'),
          numeric: true,
          display: (r: Row) => count(r.rank, locale),
          sort: (r: Row) => r.rank ?? '',
        },
        ...liveColumns<Row>(t, locale),
      ]}
    />
  )
}

function LinkPages({ report }: { report: Only<'linkPages'> }) {
  const { t, locale } = usePage()
  type Row = Only<'linkPages'>['rows'][number]
  return (
    <Rows
      caption={t('mrLinkPages')}
      rows={report.rows}
      id={(r) => r.url}
      find={{ label: 'mrtSearchUrl', text: (r) => [r.url] }}
      columns={[
        {
          id: 'url',
          title: t('blDestination'),
          mobile: true,
          display: (r: Row) => <Address url={r.url} />,
          sort: (r: Row) => r.url,
        },
        {
          id: 'status',
          title: t('mrStatus'),
          display: (r: Row) => r.status ?? '–',
          sort: (r: Row) => r.status ?? '',
        },
        ...liveColumns<Row>(t, locale),
      ]}
    />
  )
}

export function LinkReports({
  domain,
  market,
  analyze,
}: Target & { analyze: (domain: string) => void }) {
  const target = { domain, market }
  return (
    <div className="stack mr-reports">
      <Section type="linkTotals" target={target}>
        {(report) => report.type === 'linkTotals' && <LinkTotals report={report} />}
      </Section>
      <Section type="linkHistory" target={target}>
        {(report) => report.type === 'linkHistory' && <LinkHistory report={report} />}
      </Section>
      <Section type="referrers" lazy target={target}>
        {(report) => report.type === 'referrers' && <Referrers report={report} analyze={analyze} />}
      </Section>
      <Section type="anchors" lazy target={target}>
        {(report) => report.type === 'anchors' && <Anchors report={report} />}
      </Section>
      <Section type="linkPages" lazy target={target}>
        {(report) => report.type === 'linkPages' && <LinkPages report={report} />}
      </Section>
    </div>
  )
}
