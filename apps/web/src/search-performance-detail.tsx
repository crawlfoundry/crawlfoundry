import { searchSummary, type SearchRowItem } from '@crawlfoundry/contracts/analytics'
import { Phrase } from '@crawlfoundry/contracts/keywords'
import { publicInspectionPage } from '@crawlfoundry/contracts/google'
import type { GoogleReport, SavedPeriod } from '@crawlfoundry/contracts/monitoring'
import { Badge, Button, Dialog, Icon, Loading } from '@crawlfoundry/ui'
import { searchMetrics } from './analytics-data.ts'
import { metrics, range } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import type { Locale } from './messages.ts'
import { comparison, measuredWindow } from './monitor-report-data.ts'
import { Difference } from './monitor-report-trends.tsx'
import { MeasurementHistory } from './measurement-history.tsx'
import { SearchAudit } from './search-audit-link.tsx'
import { CreateSearchWork } from './search-work.tsx'
import { useInspectionDraft } from './search-audit-inspection.ts'
import { previousAccount } from './source-measurement.ts'
import type { Connection } from '@crawlfoundry/contracts/sources'
import {
  matchesFocus,
  searchRows,
  searchSelection,
  type Pivot,
  type SearchRow,
} from './search-performance-data.ts'

export type DetailedSearchRow = SearchRow & { overlap?: boolean }

export function toSearchRow(item: SearchRowItem): DetailedSearchRow {
  return {
    id: item.id,
    name: item.name,
    ...(item.query !== undefined ? { query: item.query } : {}),
    ...(item.page !== undefined ? { page: item.page } : {}),
    clicks: item.clicks,
    impressions: item.impressions,
    ctr: item.ctr,
    position: item.position,
    prior: item.previous ? searchSummary([item.previous]) : null,
    clicksChange: item.clicksChange,
    impressionsChange: item.impressionsChange,
    positionChange: item.positionChange,
    ...(item.overlap ? { overlap: true } : {}),
  }
}

export function searchValue(metric: (typeof searchMetrics)[number], n: number | null, locale: Locale) {
  if (n === null) return '–'
  // A positive CTR must not look like a measured zero, nor should a rate
  // below the opportunity threshold round up to one percent.
  if (metric === 'ctr' && n > 0 && (n < 0.05 || (n >= 0.95 && n < 1))) {
    const upper = n < 0.05 ? 0.001 : 0.01
    return '< ' + upper.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
  }
  if (metric === 'ctr' || metric === 'position')
    return (metric === 'ctr' ? n / 100 : n).toLocaleString(locale, {
      style: metric === 'ctr' ? 'percent' : 'decimal',
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })
  return n.toLocaleString(locale)
}

function RelatedRows({
  data,
  row,
  saved,
  historyKey,
  serverMode,
  open,
}: {
  data: GoogleReport
  row: SearchRow
  saved: SavedPeriod | undefined
  historyKey: string | undefined
  serverMode: boolean
  open: (pin: Pivot) => void
}) {
  const { t, locale, client } = usePage()
  const singleAxis = !!(row.page || row.query) && !(row.page && row.query)
  const pin: Pivot | null = singleAxis
    ? row.page
      ? { field: 'page', value: row.page }
      : { field: 'query', value: row.name }
    : null
  const query = useSiteQuery(
    ['search-related', pin, saved?.span ?? 0, data.current.period.from, data.current.period.to],
    (signal) =>
      client.googleSearchRows(
        {
          dimension: 'queryPage',
          ...(pin ? { pivot: pin } : {}),
          ...(saved ? { span: saved.span, ...(historyKey ? { periodKey: historyKey } : {}) } : {}),
          period: data.current.period,
          sort: 'clicks',
          direction: 'desc',
          page: 1,
          pageSize: 3,
        },
        signal,
      ),
    serverMode && !!pin,
  )
  if (!row.page && !row.query) return null
  if (row.page && row.query) {
    const { page, query: term } = row
    return (
      <div className="gp-pivots">
        <Button variant="link" onClick={() => open({ field: 'query', value: term })}>
          {t('gpPagesForQuery')} <Icon name="next" />
        </Button>
        <Button variant="link" onClick={() => open({ field: 'page', value: page })}>
          {t('gpQueriesForPage')} <Icon name="next" />
        </Button>
      </div>
    )
  }
  if (!pin) return null
  if (serverMode) {
    if (query.isError)
      return (
        <LoadProblem
          error={query.error}
          retry={() => {
            query.refetch().catch(() => undefined)
          }}
        />
      )
    if (!query.data) return <Loading label={t('loading')} />
    const items = query.data.items.map(toSearchRow)
    const total = query.data.total
    const missingPairs =
      query.data.unavailable || !query.data.availableDimensions.includes('queryPage')
    return (
      <section className="gp-related">
        <div className="feature-row split">
          <h3>{t(row.page ? 'gpQueriesForPage' : 'gpPagesForQuery')}</h3>
          {total > 0 && (
            <Button variant="link" onClick={() => open(pin)}>
              {total === 1 ? t('gpSeeOne') : t('gpSeeAll', { count: total })} <Icon name="next" />
            </Button>
          )}
        </div>
        {items.length > 0 ? (
          <>
            {items.map((item) => (
              <div className="gp-match" key={item.id}>
                <bdi>{item.name}</bdi>
                <div className="feature-row sub">
                  {searchMetrics.map((metric) => (
                    <span key={metric}>
                      {t(metrics[metric])} {searchValue(metric, item[metric], locale)}
                    </span>
                  ))}
                </div>
              </div>
            ))}
            <p className="sub">{t('gpSelection')}</p>
          </>
        ) : (
          <p className="sub">{t(missingPairs ? 'gpMissingPairs' : 'gpNoMatch')}</p>
        )}
      </section>
    )
  }
  const list = searchRows(data, 'queryPage', pin).sort(
    (a, b) => b.clicks - a.clicks || b.impressions - a.impressions,
  )
  return (
    <section className="gp-related">
      <div className="feature-row split">
        <h3>{t(row.page ? 'gpQueriesForPage' : 'gpPagesForQuery')}</h3>
        {list.length > 0 && (
          <Button variant="link" onClick={() => open(pin)}>
            {list.length === 1 ? t('gpSeeOne') : t('gpSeeAll', { count: list.length })}{' '}
            <Icon name="next" />
          </Button>
        )}
      </div>
      {list.length > 0 ? (
        <>
          {list.slice(0, 3).map((item) => (
            <div className="gp-match" key={item.id}>
              <bdi>{item.name}</bdi>
              <div className="feature-row sub">
                {searchMetrics.map((metric) => (
                  <span key={metric}>
                    {t(metrics[metric])} {searchValue(metric, item[metric], locale)}
                  </span>
                ))}
              </div>
            </div>
          ))}
          <p className="sub">{t('gpSelection')}</p>
        </>
      ) : (
        <p className="sub">{t(data.queryPages ? 'gpNoMatch' : 'gpMissingPairs')}</p>
      )}
    </section>
  )
}

export function SearchDetail({
  data,
  source,
  saved,
  canRefresh,
  sample,
  serverMode = false,
  historyKey,
  row,
  field,
  overlap,
  open,
  close,
}: {
  data: GoogleReport
  sample: boolean
  serverMode?: boolean
  historyKey?: string | undefined
  source: Connection | undefined
  saved: SavedPeriod | undefined
  canRefresh: boolean
  row: DetailedSearchRow
  field: string
  overlap: Set<string>
  open: (pin: Pivot) => void
  close: () => void
}) {
  const { t, locale, site, openSite, setFilterText } = usePage()
  const draft = useInspectionDraft()
  const phrase =
    !sample && site.modules?.includes('keywords') ? Phrase.safeParse(row.query).data : undefined
  const page =
    !sample &&
    site.modules?.includes('googleSearch') &&
    source?.provider === 'gsc' &&
    source.fetchedAt &&
    !source.restored &&
    !previousAccount(source) &&
    row.page
      ? publicInspectionPage(row.page, site.domain, source.target)
      : null
  const inspect = canRefresh && site.indicators?.search?.management?.permitted && page
  const prior = comparison(data)
  const selection = sample ? undefined : searchSelection(data, source, row, saved)
  return (
    <Dialog
      dismissible
      title={row.query && row.page ? t('msQueryPage') : field}
      closeLabel={t('close')}
      close={close}
    >
      <div className="stack gp-detail">
        {sample && <Badge tone="blue">{t('msExampleSite')}</Badge>}
        <div className="stack compact">
          <strong>
            <bdi>{row.query ?? row.name}</bdi>
          </strong>
          {row.query && row.page && <bdi>{row.page}</bdi>}
          <div className="sub">
            {t('msCurrent')} · {range(t, locale, measuredWindow(data.current))}
          </div>
          {prior && (
            <div className="sub">
              {t('msPrevious')} · {range(t, locale, prior.period)}
            </div>
          )}
        </div>
        <dl className="facts monitor-detail">
          {searchMetrics.flatMap((metric) => [
            <dt key={metric}>{t(metrics[metric])}</dt>,
            <dd key={metric + '-value'}>
              <strong>{searchValue(metric, row[metric], locale)}</strong>
              <Difference metric={metric} now={row[metric]} previous={row.prior?.[metric]} />
              <small className="sub">
                {row.prior?.[metric] == null
                  ? t('msNoComparison')
                  : t('msPrevious') + ' · ' + searchValue(metric, row.prior[metric], locale)}
              </small>
            </dd>,
          ])}
        </dl>
        {page && selection && selection.group !== 'query' && source && !source.failure && (
          <CreateSearchWork
            report={data}
            row={
              selection.group === 'page'
                ? data.groups.page?.[selection.index]
                : data.queryPages?.[selection.index]
            }
            group={selection.group}
            saved={saved}
          />
        )}
        {page && source && <SearchAudit page={page} source={source} />}
        {(phrase || inspect) && (
          <div className="feature-row">
            {phrase && (
              <Button
                icon="search"
                onClick={() => {
                  setFilterText(phrase, '/keywords')
                  openSite(site, '/keywords')
                }}
              >
                {t('gpResearch')}
              </Button>
            )}
            {inspect && source && (
              <Button icon="check" onClick={() => draft.open(source, inspect)}>
                {t('gpInspect')}
              </Button>
            )}
          </div>
        )}
        {selection && source && (
          <section className="gp-history stack compact">
            <MeasurementHistory
              key={row.id}
              source={source}
              canRefresh={canRefresh}
              selection={selection}
            />
          </section>
        )}
        {!sample && (
          <RelatedRows
            data={data}
            row={row}
            saved={saved}
            historyKey={historyKey}
            serverMode={serverMode}
            open={open}
          />
        )}
        {!sample && (row.query || row.page) && (
          <>
            {(row.overlap || matchesFocus(row, 'overlap', overlap)) && (
              <p className="sub">{t('gpOverlapHint')}</p>
            )}
            {matchesFocus(row, 'lowCtr', overlap) && <p className="sub">{t('msCtrDetail')}</p>}
            {matchesFocus(row, 'near', overlap) && <p className="sub">{t('msNearDetail')}</p>}
          </>
        )}
      </div>
    </Dialog>
  )
}
