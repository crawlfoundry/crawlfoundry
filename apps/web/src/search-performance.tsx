import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type {
  SearchRowBeside,
  SearchRowDimension,
  SearchRowFailure,
  SearchRowQuery,
  SearchRowSort,
} from '@crawlfoundry/contracts/analytics'
import {
  Badge,
  Button,
  DataTable,
  Field,
  Loading,
  Notice,
  Pager,
  Panel,
  Segments,
  Select,
  UrlLink,
  type Column,
} from '@crawlfoundry/ui'
import { nearestStep, type GoogleReport, type SavedPeriod } from '@crawlfoundry/contracts/monitoring'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { overviewAgainst } from './comparison.ts'
import { usePage } from './context.ts'
import { pagerText } from './overview-pager.ts'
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
  searchValue,
  selectRows,
  toSearchRow,
  type Band,
  type DetailedSearchRow,
  type Focus,
  type Group,
  type Pivot,
} from './search-performance-data.ts'
import { SearchDetail } from './search-performance-detail.tsx'
import { SearchExport } from './search-performance-export.tsx'
import { explainedShare, GoneRows } from './search-gone.tsx'
import { besideColumns, besideHeads, BesideSides, type BesideMode } from './search-beside-table.tsx'
import { selectedSpan } from './period.ts'

const isRowDimension = (group: Group): group is SearchRowDimension =>
  group === 'query' || group === 'page' || group === 'queryPage'

// gone: rows of the period before that are missing now. They come with the report.
type View = Focus | 'gone'
const all = { text: '', focus: 'all' as View, band: 'all' as Band }
// These views only exist beside earlier figures.
const moved: readonly View[] = ['growth', 'decline', 'gone']
// One load of the year before per stored state and visit, like every other period.
const attempted = new Set<string>()
// Queries, pages and their pairs share one table. Countries, devices, search
// types and appearances are shown as their own cards (search-dimensions.tsx).
const groups: Group[] = ['query', 'page', 'queryPage']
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
  gone: 'gpGone',
} as const

function GroupChoice<T extends string>(props: {
  label: string
  value: T
  options: { value: T; label: string }[]
  // Choices that keep their place in the row until they are possible again.
  blocked?: { value: T; label: string; title: string }[]
  change: (value: T) => void
}) {
  if (props.options.length < 3) return <Segments {...props} />
  const blocked = props.blocked?.map((option) => ({ ...option, blocked: true })) ?? []
  return (
    <div className="gp-switch">
      <Segments {...props} options={[...props.options, ...blocked]} />
      <Select {...props} />
    </div>
  )
}

export function GoogleTables({
  data,
  source,
  saved,
  canRefresh,
  beside,
  weeks,
}: {
  weeks?: (period: GoogleReport['current']['period']) => ReactNode
  // Bing stands next to Google, or alone while Google has no report.
  beside?: BesideMode | undefined
  saved: SavedPeriod | undefined
  canRefresh: boolean
  data: GoogleReport
  source: Connection | undefined
}) {
  const place = usePage()
  const { t, locale, site, client, search, go, path, generation } = place
  const against = overviewAgainst(place)
  const [selected, set] = useState<Group>('query')
  const [pivot, pin] = useState<Pivot>()
  const [held, filter] = useState(all)
  const [pageSize, setSize] = useState(10)
  const page = search.page ?? 1
  const setPage = (next: number) => {
    if (next !== page) go(path, { ...search, page: next > 1 ? next : undefined }, true)
  }
  const [id, show] = useState<string>()
  const alone = beside === 'alone'
  const initial = { column: alone ? 'bingClicks' : 'clicks', descending: true }
  const [order, sort] = useState(initial)
  const [side, choose] = useState<SearchRowBeside>('all')
  const filters = held.focus !== all.focus ? visible() : held
  function visible() {
    return against !== 'previous' && moved.includes(held.focus) ? { ...held, focus: all.focus } : held
  }
  const [syncIssue, setSyncIssue] = useState<SearchRowFailure>()
  const sync = useCommand('search-rows-sync')

  const { hasInline, canQueryServer, historyKey } = searchAvailability()
  function searchAvailability() {
    const hasInline =
      data.groups.query !== undefined || data.groups.page !== undefined || data.queryPages !== undefined
    const canQueryServer =
      !!source &&
      source.provider === 'gsc' &&
      !previousAccount(source) &&
      !!site.modules?.includes('googleSearch')
    const historyKey =
      site.indicators?.search?.history && !site.indicators.search.history.previousAccount
        ? site.indicators.search.history.key
        : undefined
    return { hasInline, canQueryServer, historyKey }
  }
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
      return group === 'queryPage' ? data.queryPages !== undefined : data.groups[group] !== undefined
    }
    return data.groups[group] !== undefined
  })
  const active = options.includes(selected) ? selected : options[0]
  const { compared, serverActive } = rowMode()
  function rowMode() {
    // Combinations of query and page are known from Google only.
    const compared = beside && active !== 'queryPage' ? beside : undefined
    const server = useServerForRows || !!compared
    return { compared, serverActive: server && active !== undefined && isRowDimension(active) }
  }
  const { yearly, earlier } = earlierRows()
  function earlierRows() {
    // Beside Bing the rows only know the period before.
    const yearly = against === 'year' && !compared
    return { yearly, earlier: against === 'previous' || yearly }
  }
  const needle = filters.text.trim().slice(0, 200)
  const { goneRows, gone, rowFocus } = goneChoice()
  function goneChoice() {
    const goneRows =
      !alone && (active === 'query' || active === 'page') ? data.gone?.[active] : undefined
    const rowFocus: Focus = filters.focus === 'gone' ? 'all' : filters.focus
    return { goneRows, rowFocus, gone: filters.focus === 'gone' ? goneRows : undefined }
  }
  const { serverQueryParams, serverReq } = rowRequest()
  function rowRequest() {
    const serverQueryParams: Omit<SearchRowQuery, 'page' | 'pageSize'> | null =
      active && isRowDimension(active)
        ? {
            dimension: active,
            ...(alone
              ? { span: nearestStep(selectedSpan(search.zeit) ?? 30) }
              : {
                  ...(saved && { span: saved.span, ...(historyKey && { periodKey: historyKey }) }),
                  ...((saved || hasInline) && { period: data.current.period }),
                }),
            ...(compared && { beside: side }),
            ...(yearly && { compare: 'year' as const }),
            ...(needle ? { search: needle } : {}),
            focus: rowFocus,
            band: filters.band,
            ...(pivot ? { pivot } : {}),
            sort: order.column as SearchRowSort,
            direction: order.descending ? 'desc' : 'asc',
          }
        : null
    const serverReq: SearchRowQuery | null = serverQueryParams
      ? { ...serverQueryParams, page, pageSize }
      : null
    return { serverQueryParams, serverReq }
  }
  const serverResult = useSiteQuery(
    // The rows stay while the next choice of the same kind loads (feature-state.tsx).
    [
      'search-rows',
      source?.id,
      serverReq && { ...serverReq, part: JSON.stringify([active, pivot, compared]) },
    ],
    (signal) => client.googleSearchRows(serverReq!, signal),
    serverActive && !!serverReq,
  )

  const overlap = useMemo(() => overlappingQueries(data), [data])
  const inlineRows = useMemo(
    () =>
      active && !serverActive ? localizeRows(searchRows(data, active, pivot), active, locale, t) : [],
    [data, active, pivot, locale, t, serverActive],
  )
  const serverData = serverActive ? serverResult.data : undefined
  const serverRows = useMemo(
    () => serverData?.items.map((item) => toSearchRow(item, earlier)) ?? [],
    [serverData, earlier],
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
    source?.provider === 'gsc' &&
    !previousAccount(source) &&
    !!site.indicators?.search?.management?.permitted

  // The rows of the year before load themselves once, free of charge like the rest of a period.
  const wanted = missingYear()
  function missingYear() {
    return yearly && canManageSync && serverData?.comparisonReason && !serverResult.isPlaceholderData
      ? [generation, source.id, saved?.span, serverData.fetchedAt].join('/')
      : undefined
  }
  useEffect(() => {
    if (!wanted || attempted.has(wanted)) return
    attempted.add(wanted)
    load('year')
  }, [wanted])
  function load(compare?: 'year') {
    if (!source) return
    setSyncIssue(undefined)
    sync.run(
      () =>
        client.googleSyncSearchRows({
          source: source.id,
          ...(saved ? { span: saved.span } : {}),
          ...(compare && { compare }),
        }),
      (res) => {
        if (!res.ok) setSyncIssue(res.issue)
      },
    )
  }

  if (!active || missingRows())
    return <Notice icon="search" title={t('docNoData')} action={syncButton()} />
  function missingRows() {
    return (
      !hasInline &&
      serverActive &&
      serverData?.source === 'none' &&
      effectiveOptions.every((g) => isRowDimension(g))
    )
  }
  function bingWeeks() {
    return compared && serverData?.beside?.period && weeks?.(serverData.beside.period)
  }
  function syncButton(variant?: 'ghost') {
    if (!canManageSync || !source) return null
    return (
      <Button
        {...(variant ? { variant } : {})}
        icon={sync.pending ? 'loading' : 'refresh'}
        disabled={sync.pending}
        onClick={() => load(yearly ? 'year' : undefined)}
      >
        {t(sync.pending ? 'ruWorking' : 'ruOpen')}
      </Button>
    )
  }

  function select(group: Group, value?: Pivot) {
    set(group)
    pin(value)
    setPage(1)
    filter(all)
    choose('all')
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
    setPage(1)
  }

  const label = (group: Group) =>
    t(group === 'type' ? 'msSourceType' : group === 'queryPage' ? 'gpPairs' : dimensions[group])
  const {
    field,
    counts,
    list,
    pairs,
    actionable,
    filtered,
    focuses,
    localPage,
    visibleRows,
    detail,
    totalCount,
    unfilteredCount,
  } = displayRows(active)
  function displayRows(active: Group) {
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
      : selectRows(inlineRows, overlap, { ...filters, focus: rowFocus }, order, locale, pivot)
    const pairs = active === 'queryPage'
    const actionable = active === 'query' || active === 'page' || pairs
    const filtered =
      !!filters.text || filters.focus !== 'all' || filters.band !== 'all' || side !== 'all'
    const focuses: View[] = ['all', 'near', 'lowCtr']
    if (serverActive) {
      if (serverData?.hasOverlap) focuses.push('overlap')
      if (earlier && serverData?.hasComparison) focuses.push('growth', 'decline')
    } else {
      if (overlap.size && inlineRows.some((row) => matchesFocus(row, 'overlap', overlap)))
        focuses.push('overlap')
      if (inlineRows.some((entry) => entry.prior)) focuses.push('growth', 'decline')
    }
    if (goneRows) focuses.push('gone')
    const localPage = Math.min(page, Math.max(1, Math.ceil(list.length / pageSize)))
    const visibleRows: DetailedSearchRow[] = serverActive
      ? serverRows
      : list.slice((localPage - 1) * pageSize, localPage * pageSize)
    const detail = visibleRows.find((r) => r.id === id)
    const totalCount = serverActive ? (serverData?.total ?? 0) : list.length
    const unfilteredCount = serverActive ? (serverData?.unfilteredTotal ?? 0) : inlineRows.length
    return {
      field,
      counts,
      list,
      pairs,
      actionable,
      filtered,
      focuses,
      localPage,
      visibleRows,
      detail,
      totalCount,
      unfilteredCount,
    }
  }
  const pageTitle = (row: DetailedSearchRow) =>
    pairs && !pivot ? row.query + ' · ' + row.page : row.name
  const rowTitle = pageTitle
  const explained = explains(active) ? explainedShare(data) : null
  function explains(active: Group) {
    // More rows were stored since than the report holds.
    const more = (serverData?.unfilteredTotal ?? 0) > (data.groups.query?.length ?? 0)
    return active === 'query' && !pivot && !filtered && (!serverActive || !!compared || !more)
  }
  const notes = coverageNotes(active)
  function coverageNotes(active: Group) {
    // Why the rows may add up to less than the totals above.
    const notes = [
      data.unavailable?.length
        ? t('gpUnavailable', {
            groups: data.unavailable
              .map((key) =>
                key === 'date'
                  ? t('msDayTable')
                  : key === 'previous'
                    ? t('msPrevious')
                    : key === 'type'
                      ? t('msSourceType')
                      : key === 'queryPage'
                        ? t('gpPairs')
                        : t(dimensions[key]),
              )
              .join(', '),
          })
        : '',
      (serverActive ? serverData?.limited : data.limited?.includes(active))
        ? t(serverActive && !alone ? 'gpGoogleLimit' : 'gpLimited')
        : '',
      data.partial && explained === null ? t('msSearchSummary') : '',
      pairs ? t('gpPairHint') : '',
    ].filter(Boolean)
    return notes
  }
  const nameColumn: Column<DetailedSearchRow> = {
    id: 'name',
    title: field,
    mobile: true,
    sort: (r) => r.name,
    display: (r) =>
      r.page && r.name === r.page && /^https?:\/\//.test(r.page) ? (
        <span className="gp-address">
          <UrlLink url={r.page} />
          <Button
            className="gp-open"
            icon="expand"
            variant="ghost"
            title={t('mvOpenDetail')}
            aria-label={r.page}
            onClick={() => show(r.id)}
          />
        </span>
      ) : (
        <span className="gp-address">
          <Button variant="link" title={rowTitle(r)} onClick={() => show(r.id)}>
            <bdi>{r.name}</bdi>
          </Button>
          {pairs && !pivot && r.page && /^https?:\/\//.test(r.page) && <UrlLink url={r.page} />}
        </span>
      ),
  }
  const columns = compared
    ? besideColumns({ t, locale }, compared, nameColumn)
    : [nameColumn, ...ownColumns()]
  function ownColumns() {
    const list: Column<DetailedSearchRow>[] = []
    for (const metric of searchMetrics) {
      list.push({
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
        list.push({
          id: key,
          title: t('msMovement'),
          sortLabel: t('msMovement') + ' · ' + t(metrics[metric]),
          display: (r) => <Difference metric={metric} now={r[metric]} previous={r.prior?.[metric]} />,
          sort: (r) => r[key] ?? -1,
        })
      }
    }
    return list
  }
  function turn(next: { page: number; pageSize: number }) {
    setSize(next.pageSize)
    setPage(next.page)
  }
  function results(active: Group) {
    if (gone && (active === 'query' || active === 'page'))
      return (
        <GoneRows
          key={active}
          {...{ rows: gone, by: active, field, needle }}
          measuredAt={saved?.at ?? source?.fetchedAt}
          paging={{ page, size: pageSize, change: turn }}
        />
      )
    const pages = (serverActive ? !!serverData : true) && totalCount > 10
    return (
      <>
        {serverActive && serverResult.isError ? (
          <LoadProblem query={serverResult} />
        ) : serverActive && !serverData ? (
          <Loading label={t('loading')} />
        ) : (
          <DataTable
            caption={pivot ? field + ' · ' + pivot.value : label(active)}
            rows={visibleRows}
            columns={columns}
            heads={compared && besideHeads(compared, field, t('sbScale'))}
            serverSort={{
              ...order,
              change: (column, descending) => {
                sort({ column, descending })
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
        {(pages || (explained !== null && totalCount > 0)) && (
          <div className="gp-list-foot">
            {explained !== null && (
              <span className="gp-explained" title={t('gpExplainedWhy')} tabIndex={0}>
                {t('gpExplained', { share: explained.toLocaleString(locale) })}
              </span>
            )}
            {pages && (
              <Pager
                page={serverActive ? page : localPage}
                pageSize={pageSize}
                total={totalCount}
                sizes={[10, 25, 50, 100]}
                text={pagerText(t, locale)}
                change={turn}
              />
            )}
          </div>
        )}
      </>
    )
  }

  const searchField = (
    <Field
      label={t('msFilter')}
      {...(beside ? { placeholder: t('kwSearch') } : {})}
      value={filters.text}
      maxLength={serverActive ? 200 : 1024}
      autoComplete="off"
      change={(text) => apply({ text })}
    />
  )
  const bandChoice = (
    <Select<Band>
      label={t('gpBand')}
      value={filters.band}
      options={(['all', ...bands] as const)
        .filter((key) => key !== 'unranked' || counts.unranked || filters.band === key)
        .map((key) => ({
          value: key,
          label: t(bandLabels[key]) + ' · ' + counts[key].toLocaleString(locale),
        }))}
      // Places and Bing belong to the rows of now, so choosing them leaves the lost ones.
      change={(band) => apply({ band, focus: rowFocus })}
    />
  )
  const focusChoice = {
    label: t('gpFilter'),
    value: filters.focus,
    change: (focus: View) => apply({ focus, ...(focus === 'gone' && { band: 'all' }) }),
    options: focuses.map((value) => ({ value, label: t(focusLabels[value]) })),
  }
  function reset() {
    choose('all')
    apply(all)
  }
  // Another comparison takes nothing out of the row, so the fields beside it stand still.
  function withoutEarlier() {
    if (against === 'previous') return []
    return moved
      .filter((value) => !focuses.includes(value) && (value !== 'gone' || !pairs))
      .map((value) => ({ value, label: t(focusLabels[value]), title: t('gpNoEarlier') }))
  }
  function ownFilters() {
    if (!unfilteredCount && !(serverActive && filtered)) return null
    return (
      <div className="gp-filters">
        <div className="feature-row">
          {searchField}
          {actionable && bandChoice}
          {filtered && (
            <Button variant="link" onClick={reset}>
              {t('gpReset')}
            </Button>
          )}
        </div>
        {actionable && <GroupChoice<View> {...focusChoice} blocked={withoutEarlier()} />}
      </div>
    )
  }
  // Next to Bing everything keeps its place, whatever is chosen.
  function besideFilters() {
    return (
      <div className="sb-filters">
        {compared === 'both' && (
          <BesideSides
            value={side}
            counts={serverData?.beside?.counts}
            total={serverData?.unfilteredTotal}
            change={(next) => {
              choose(next)
              if (gone) apply({ focus: 'all' })
              else setPage(1)
            }}
          />
        )}
        <div className="sb-fields">
          {searchField}
          {!alone && bandChoice}
          {!alone && <Select<View> {...focusChoice} />}
          <Button
            className={'icon-only' + (filtered ? '' : ' sb-hold')}
            variant="ghost"
            icon="close"
            title={t('gpReset')}
            aria-label={t('gpReset')}
            onClick={reset}
          />
        </div>
      </div>
    )
  }

  function tableTools(active: Group) {
    return (
      <div className="toolbar">
        <GroupChoice
          label={t('msGroup')}
          value={active}
          options={effectiveOptions.map((value) => ({ value, label: label(value) }))}
          change={(group) => select(group)}
        />
        <div className="actions">
          {notes.length > 0 && (
            <span className="gp-partial" title={notes.join('\n')}>
              <Badge icon="help">{t('mvPartial')}</Badge>
            </span>
          )}
          {syncButton('ghost')}
          {/* It writes the queries of the period. The ones that are gone are not among them. */}
          <span className={gone ? 'sb-hold' : undefined}>
            <SearchExport
              saved={saved}
              key={JSON.stringify([
                active,
                pivot,
                filters,
                order,
                locale,
                serverQueryParams,
                serverData?.fetchedAt,
              ])}
              data={data}
              source={source}
              group={active}
              field={field}
              rows={serverActive ? (serverResult.isPlaceholderData ? [] : serverRows) : list}
              serverQuery={serverActive && serverQueryParams ? serverQueryParams : undefined}
              shown={serverData}
              earlier={earlier}
              beside={
                compared && serverData?.beside?.period
                  ? { period: serverData.beside.period, alone }
                  : undefined
              }
            />
          </span>
        </div>
      </div>
    )
  }

  function pinned() {
    if (!pivot) return null
    return (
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
    )
  }

  return (
    <Panel
      className={
        'table-panel measure-table' + (beside ? ' sb-table' : '') + (compared ? ' sb-both' : '')
      }
    >
      {tableTools(active)}
      {sync.problem}
      {syncIssue && <SourceError issue={syncIssue} />}
      {pinned()}
      {beside ? besideFilters() : ownFilters()}
      {results(active)}
      {bingWeeks()}
      {detail && (
        <SearchDetail
          saved={saved}
          data={data}
          source={source}
          canRefresh={canRefresh}
          serverMode={useServerForRows}
          beside={compared && { period: serverData?.beside?.period ?? null }}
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
