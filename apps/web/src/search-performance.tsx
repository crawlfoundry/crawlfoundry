import { useMemo, useState } from 'react'
import type {
  SearchRowDimension,
  SearchRowFailure,
  SearchRowQuery,
  SearchRowSort,
} from '@crawlfoundry/contracts/analytics'
import {
  Button,
  DataTable,
  Field,
  Loading,
  Notice,
  Panel,
  Segments,
  Select,
  type Column,
} from '@crawlfoundry/ui'
import type { GoogleReport, SavedPeriod } from '@crawlfoundry/contracts/monitoring'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { sitePath } from './content-data.ts'
import { searchMetrics } from './analytics-data.ts'
import { dimensions, metrics } from './analytics-labels.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { Difference } from './monitor-report-trends.tsx'
import { previousAccount } from './source-measurement.ts'
import { SourceError } from './source-info.tsx'
import {
  bands,
  matchesFocus,
  overlappingQueries,
  searchRows,
  localizeRows,
  selectRows,
  type Band,
  type Focus,
  type Group,
  type Pivot,
} from './search-performance-data.ts'
import {
  SearchDetail,
  searchValue,
  toSearchRow,
  type DetailedSearchRow,
} from './search-performance-detail.tsx'
import { SearchExport } from './search-performance-export.tsx'

const PAGE_SIZE = 50
const isRowDimension = (group: Group): group is SearchRowDimension =>
  group === 'query' || group === 'page' || group === 'queryPage'

const initial = { column: 'clicks', descending: true }
const all = { text: '', focus: 'all' as Focus, band: 'all' as Band }
const groups: Group[] = ['query', 'page', 'queryPage', 'country', 'device', 'type', 'appearance']
const bandLabels = {
  all: 'gpAny',
  top: 'gpTop',
  first: 'gpFirst',
  second: 'gpSecond',
  beyond: 'gpBeyond',
  unranked: 'gpUnranked',
} as const
const focusLabels = {
  all: 'msAll',
  near: 'msNear',
  lowCtr: 'msLowCtr',
  overlap: 'gpOverlap',
  growth: 'msGrowth',
  decline: 'msDecline',
} as const

function GroupChoice<T extends string>(props: {
  label: string
  value: T
  options: { value: T; label: string }[]
  change: (value: T) => void
}) {
  if (props.options.length < 3) return <Segments {...props} />
  return (
    <div className="gp-switch">
      <Segments {...props} />
      <Select {...props} />
    </div>
  )
}

export function GoogleTables({
  data,
  sample,
  source,
  saved,
  canRefresh,
}: {
  saved: SavedPeriod | undefined
  canRefresh: boolean
  data: GoogleReport
  sample: boolean
  source: Connection | undefined
}) {
  const { t, locale, site, client } = usePage()
  const [selected, set] = useState<Group>('query')
  const [pivot, pin] = useState<Pivot>()
  const [filters, filter] = useState(all)
  const [limit, more] = useState(10)
  const [page, setPage] = useState(1)
  const [id, show] = useState<string>()
  const [order, sort] = useState(initial)
  const [syncIssue, setSyncIssue] = useState<SearchRowFailure>()
  const sync = useCommand('search-rows-sync')

  const hasInline =
    data.groups.query !== undefined ||
    data.groups.page !== undefined ||
    data.queryPages !== undefined
  const canQueryServer =
    !sample && !!source && source.provider === 'gsc' && !previousAccount(source) && !!site.modules?.includes('googleSearch')
  const historyKey =
    site.indicators?.search?.history && !site.indicators.search.history.previousAccount
      ? site.indicators.search.history.key
      : undefined
  const probe = useSiteQuery(
    [
      'search-rows-probe',
      source?.id,
      saved?.span ?? 0,
      data.current.period.from,
      data.current.period.to,
    ],
    (signal) =>
      client.googleSearchRows(
        {
          dimension: 'query',
          ...(saved ? { span: saved.span, ...(historyKey ? { periodKey: historyKey } : {}) } : {}),
          period: data.current.period,
          page: 1,
          pageSize: 1,
        },
        signal,
      ),
    canQueryServer && hasInline,
  )
  const useServerForRows = canQueryServer && (!hasInline || probe.data?.source === 'rows')
  const serverDims = probe.data?.source === 'rows' ? probe.data.availableDimensions : undefined
  const options = groups.filter((group) => {
    if (isRowDimension(group)) {
      if (serverDims) return serverDims.includes(group)
      if (!hasInline && canQueryServer) return true
      return group === 'queryPage' ? !sample && data.queryPages !== undefined : data.groups[group] !== undefined
    }
    return data.groups[group] !== undefined
  })
  const active = options.includes(selected) ? selected : options[0]
  const serverActive = useServerForRows && active !== undefined && isRowDimension(active)
  const needle = filters.text.trim().slice(0, 200)
  const serverQueryParams: Omit<SearchRowQuery, 'page' | 'pageSize'> | null =
    active && isRowDimension(active)
      ? {
          dimension: active,
          ...(saved ? { span: saved.span, ...(historyKey ? { periodKey: historyKey } : {}) } : {}),
          ...(saved || hasInline ? { period: data.current.period } : {}),
          ...(needle ? { search: needle } : {}),
          focus: filters.focus,
          band: filters.band,
          ...(pivot ? { pivot } : {}),
          sort: order.column as SearchRowSort,
          direction: order.descending ? 'desc' : 'asc',
        }
      : null
  const serverReq: SearchRowQuery | null = serverQueryParams
    ? { ...serverQueryParams, page, pageSize: PAGE_SIZE }
    : null
  const serverResult = useSiteQuery(
    ['search-rows', source?.id, serverReq],
    (signal) => client.googleSearchRows(serverReq!, signal),
    serverActive && !!serverReq,
  )

  const overlap = useMemo(() => overlappingQueries(data), [data])
  const inlineRows = useMemo(
    () =>
      active && !serverActive
        ? localizeRows(searchRows(data, active, pivot), active, locale, t)
        : [],
    [data, active, pivot, locale, t, serverActive],
  )
  const serverData = serverActive ? serverResult.data : undefined
  const serverRows = useMemo(
    () => (serverData ? serverData.items.map(toSearchRow) : []),
    [serverData],
  )
  const effectiveOptions = useMemo(() => {
    if (!hasInline && serverData) {
      return groups.filter((group) =>
        isRowDimension(group)
          ? serverData.availableDimensions.includes(group)
          : data.groups[group] !== undefined,
      )
    }
    return options
  }, [hasInline, serverData, data.groups, options])

  const canManageSync =
    canRefresh &&
    !sample &&
    source?.provider === 'gsc' &&
    !previousAccount(source) &&
    !!site.indicators?.search?.management?.permitted

  if (!active || (!hasInline && serverActive && serverData?.source === 'none' && effectiveOptions.every((g) => isRowDimension(g)))) {
    return (
      <Notice
        icon="search"
        title={t('docNoData')}
        action={
          canManageSync && source ? (
            <Button
              icon={sync.pending ? 'loading' : 'refresh'}
              disabled={sync.pending}
              onClick={() => {
                setSyncIssue(undefined)
                sync.run(
                  () =>
                    client.googleSyncSearchRows({
                      source: source.id,
                      ...(saved ? { span: saved.span } : {}),
                    }),
                  (res) => {
                    if (!res.ok) setSyncIssue(res.issue)
                  },
                )
              }}
            >
              {t(sync.pending ? 'ruWorking' : 'ruOpen')}
            </Button>
          ) : null
        }
      />
    )
  }

  function select(group: Group, value?: Pivot) {
    set(group)
    pin(value)
    more(10)
    setPage(1)
    filter(all)
    show(undefined)
    sort(initial)
  }
  function apply(next: Partial<typeof all>) {
    if (next.focus) {
      sort(
        next.focus === 'near' || next.focus === 'lowCtr' || next.focus === 'overlap'
          ? { column: 'impressions', descending: true }
          : initial,
      )
    }
    filter({ ...filters, ...next })
    more(10)
    setPage(1)
  }

  const label = (group: Group) =>
    t(group === 'type' ? 'msSourceType' : group === 'queryPage' ? 'gpPairs' : dimensions[group])
  const field =
    active === 'query' || pivot?.field === 'page'
      ? t('msQueryOne')
      : active === 'page' || pivot?.field === 'query'
        ? t('msPageOne')
        : active === 'queryPage'
          ? t('msQueryPage')
          : label(active)
  const { counts, list } = serverActive
    ? {
        counts: serverData?.counts ?? { all: 0, top: 0, first: 0, second: 0, beyond: 0, unranked: 0 },
        list: serverRows,
      }
    : selectRows(inlineRows, overlap, filters, order, locale, pivot)
  const pairs = active === 'queryPage'
  const actionable = active === 'query' || active === 'page' || pairs
  const filtered = !!filters.text || filters.focus !== 'all' || filters.band !== 'all'
  const focuses: Focus[] = ['all', 'near', 'lowCtr']
  if (serverActive) {
    if (serverData?.hasOverlap) focuses.push('overlap')
    if (serverData?.hasComparison) focuses.push('growth', 'decline')
  } else {
    if (overlap.size && inlineRows.some((row) => matchesFocus(row, 'overlap', overlap)))
      focuses.push('overlap')
    if (inlineRows.some((entry) => entry.prior)) focuses.push('growth', 'decline')
  }
  const visibleRows: DetailedSearchRow[] = serverActive ? serverRows : list.slice(0, limit)
  const detail = visibleRows.find((r) => r.id === id)
  const totalCount = serverActive ? (serverData?.total ?? 0) : list.length
  const unfilteredCount = serverActive ? (serverData?.unfilteredTotal ?? 0) : inlineRows.length
  const pageTitle = (row: DetailedSearchRow) => (pairs && !pivot ? row.query + ' · ' + row.page : row.name)
  // Keep the address for identity, evidence and CSV. On narrow screens the
  // repeated site prefix would otherwise obscure the distinguishing path.
  const pageLabel = (url: string) => sitePath(url, site.domain, 'https://' + site.domain) ?? url
  const rowTitle = pageTitle
  const columns: Column<DetailedSearchRow>[] = [
    {
      id: 'name',
      title: field,
      mobile: true,
      sort: (r) => r.name,
      display: (r) => (
        <Button
          variant="link"
          title={rowTitle(r)}
          aria-label={r.page === r.name ? r.page : undefined}
          onClick={() => show(r.id)}
        >
          <bdi>{r.page && r.name === r.page ? pageLabel(r.page) : r.name}</bdi>
          {pairs && !pivot && r.page && <bdi className="sub gp-page">{pageLabel(r.page)}</bdi>}
        </Button>
      ),
    },
  ]
  for (const metric of searchMetrics) {
    columns.push({
      id: metric,
      title: metric === 'position' ? t('msRanking') : t(metrics[metric]),
      numeric: true,
      mobile: metric === 'clicks',
      display: (r) => (
        <>
          {searchValue(metric, r[metric], locale)}
          {metric === 'clicks' && (
            <span className="monitor-narrow">
              <Difference metric={metric} now={r[metric]} previous={r.prior?.[metric]} />
              <Button
                className="monitor-open"
                icon="expand"
                variant="ghost"
                aria-label={t('msViewEntry') + ' · ' + rowTitle(r)}
                onClick={() => show(r.id)}
              />
            </span>
          )}
        </>
      ),
      sort: (r) => r[metric] ?? -1,
    })
    if (metric !== 'ctr') {
      const key = `${metric}Change` as const
      columns.push({
        id: key,
        title: t('msMovement'),
        sortLabel: t('msMovement') + ' · ' + t(metrics[metric]),
        display: (r) => <Difference metric={metric} now={r[metric]} previous={r.prior?.[metric]} />,
        sort: (r) => r[key] ?? -1,
      })
    }
  }
  return (
    <Panel className="table-panel measure-table">
      <div className="toolbar">
        <GroupChoice
          label={t('msGroup')}
          value={active}
          options={effectiveOptions.map((value) => ({ value, label: label(value) }))}
          change={(group) => select(group)}
        />
        <div className="actions">
          {canManageSync && source && (
            <Button
              variant="ghost"
              icon={sync.pending ? 'loading' : 'refresh'}
              disabled={sync.pending}
              onClick={() => {
                setSyncIssue(undefined)
                sync.run(
                  () =>
                    client.googleSyncSearchRows({
                      source: source.id,
                      ...(saved ? { span: saved.span } : {}),
                    }),
                  (res) => {
                    if (!res.ok) setSyncIssue(res.issue)
                  },
                )
              }}
            >
              {t(sync.pending ? 'ruWorking' : 'ruOpen')}
            </Button>
          )}
          <SearchExport
            saved={saved}
            key={JSON.stringify([active, pivot, filters, order, locale, serverActive])}
            data={data}
            sample={sample}
            source={source}
            group={active}
            field={field}
            rows={serverActive ? serverRows : list}
            serverQuery={serverActive && serverQueryParams ? serverQueryParams : undefined}
            serverUnfilteredTotal={serverData?.unfilteredTotal}
            serverLimited={serverData?.limited}
          />
        </div>
      </div>
      {sync.problem}
      {syncIssue && <SourceError issue={syncIssue} />}
      {pivot && (
        <div className="toolbar gp-pin">
          <div>
            <span className="sub">
              {t(pivot.field === 'query' ? 'gpPagesForQuery' : 'gpQueriesForPage')}
            </span>
            <strong>
              <bdi>{pivot.value}</bdi>
            </strong>
          </div>
          <Button variant="ghost" icon="close" onClick={() => select('queryPage')}>
            {t('gpAllPairs')}
          </Button>
        </div>
      )}
      {!sample && (unfilteredCount > 0 || (serverActive && filtered)) && (
        <div className="gp-filters">
          <div className="feature-row">
            <Field
              label={t('msFilter')}
              value={filters.text}
              maxLength={serverActive ? 200 : 1024}
              autoComplete="off"
              change={(text) => apply({ text })}
            />
            {actionable && (
              <Select<Band>
                label={t('gpBand')}
                value={filters.band}
                options={(['all', ...bands] as const)
                  .filter((key) => key !== 'unranked' || counts.unranked || filters.band === key)
                  .map((key) => ({
                    value: key,
                    label: t(bandLabels[key]) + ' · ' + counts[key].toLocaleString(locale),
                  }))}
                change={(band) => apply({ band })}
              />
            )}
            {filtered && (
              <Button variant="link" onClick={() => apply(all)}>
                {t('gpReset')}
              </Button>
            )}
          </div>
          {actionable && (
            <GroupChoice<Focus>
              label={t('gpFilter')}
              value={filters.focus}
              change={(focus) => apply({ focus })}
              options={focuses.map((value) => ({ value, label: t(focusLabels[value]) }))}
            />
          )}
          {filters.focus === 'near' && <p className="sub">{t('gpNear')}</p>}
          {filters.focus === 'lowCtr' && <p className="sub">{t('msCtrDetail')}</p>}
          {filters.focus === 'overlap' && <p className="sub">{t('gpOverlapHint')}</p>}
        </div>
      )}
      {pairs && <p className="sub gp-note">{t('gpPairHint')}</p>}
      {serverActive && serverResult.isError ? (
        <LoadProblem
          error={serverResult.error}
          retry={() => {
            serverResult.refetch().catch(() => undefined)
          }}
        />
      ) : serverActive && !serverData ? (
        <Loading label={t('loading')} />
      ) : (
        <DataTable
          caption={pivot ? field + ' · ' + pivot.value : label(active)}
          rows={visibleRows}
          columns={columns}
          serverSort={{
            ...order,
            change: (column, descending) => {
              sort({ column, descending })
              more(10)
              setPage(1)
            },
          }}
          identify={(r) => r.id}
          empty={
            <Notice
              title={t(unfilteredCount ? 'docEmptyFilter' : pairs ? 'gpNoMatch' : 'msEmptyGroup')}
            />
          }
        />
      )}
      {serverActive ? (
        serverData && (totalCount > 0 || unfilteredCount > 0) ? (
          <div className="toolbar">
            <span className="sub">
              {filtered && totalCount <= PAGE_SIZE && page === 1
                ? t('gpTotal', { shown: visibleRows.length, total: unfilteredCount })
                : t('msRowCount', { shown: visibleRows.length, total: totalCount })}
            </span>
            {totalCount > PAGE_SIZE && (
              <div className="actions">
                <Button variant="link" disabled={page <= 1} onClick={() => setPage(1)}>
                  {t('firstPage')}
                </Button>
                <Button
                  icon="left"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  {t('back')}
                </Button>
                <Button
                  disabled={page * PAGE_SIZE >= totalCount}
                  onClick={() => setPage((p) => p + 1)}
                >
                  {t('next')}
                </Button>
              </div>
            )}
          </div>
        ) : null
      ) : (
        (list.length > 10 || (!sample && inlineRows.length > 0)) && (
          <div className="toolbar">
            <span className="sub">
              {filtered && limit >= list.length
                ? t('gpTotal', { shown: list.length, total: inlineRows.length })
                : t('msRowCount', { shown: Math.min(limit, list.length), total: list.length })}
            </span>
            {list.length > 10 && (
              <Button variant="link" onClick={() => more(limit < list.length ? limit + 50 : 10)}>
                {t(limit < list.length ? 'docNext' : 'msLess')}
              </Button>
            )}
          </div>
        )
      )}
      {data.unavailable?.length ? (
        <div className="data-summary sub">
          {t('gpUnavailable', {
            groups: data.unavailable
              .map((key) =>
                key === 'date' ? t('msDayTable') : key === 'previous' ? t('msPrevious') : label(key),
              )
              .join(', '),
          })}
        </div>
      ) : null}
      {(serverActive ? serverData?.limited : data.limited?.includes(active)) && (
        <div className="data-summary sub">{t('gpLimited')}</div>
      )}
      {data.partial && <div className="data-summary sub">{t('msSearchSummary')}</div>}
      {detail && (
        <SearchDetail
          saved={saved}
          data={data}
          source={source}
          canRefresh={canRefresh}
          sample={sample}
          serverMode={serverActive}
          historyKey={historyKey}
          row={detail}
          field={field}
          overlap={overlap}
          open={(target) => select('queryPage', target)}
          close={() => show(undefined)}
        />
      )}
    </Panel>
  )
}
