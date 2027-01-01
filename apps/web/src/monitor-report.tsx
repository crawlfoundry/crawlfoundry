import { VisitorLive, VisitorShares, VisitorStand } from './visitor-breakdown.tsx'
import { useVisitorLive } from './visitor-live.ts'
import { VisitorTables } from './visitor-tables.tsx'
import { Notice } from '@crawlfoundry/ui'
import type { ReportData, SavedPeriod } from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { GoogleTables } from './search-performance.tsx'
import { SearchDimensions } from './search-dimensions.tsx'
import { VisitorMeasurements } from './visitor-vitals-page.tsx'
import { Trends } from './monitor-report-trends.tsx'

export { Trends }

// These two count days in UTC.
const countsInUtc = (source?: Connection) =>
  source?.provider === 'tracking' || source?.provider === 'umami'

export function MonitorReport({
  data,
  source,
  saved,
  canRefresh = false,
  partial = false,
}: {
  data: ReportData
  source?: Connection
  saved?: SavedPeriod | undefined
  canRefresh?: boolean
  // The source's own report inside a longer window that is still loading.
  partial?: boolean
}) {
  const { t, site, generation } = usePage()
  const { alternate, dailyOnly, scope } = reportScope()
  function reportScope() {
    const alternate = !!source && data !== source.snapshot
    // Daily values cut to a shorter window carry no breakdown of their own.
    const dailyOnly = alternate && !saved && !partial
    const scope = [
      generation,
      site.workspaceId,
      site.accessRevision,
      site.revision,
      source?.id,
      source?.fetchedAt,
      source?.provider,
      source?.target,
      source?.restored,
      saved?.at,
      saved?.span,
      data.kind === 'traffic' && data.measuredThrough,
      canRefresh,
    ].join('/')
    return { alternate, dailyOnly, scope }
  }
  const traffic = data.kind === 'traffic' ? data : null
  const reading = useVisitorLive(scope, source, !!traffic && canRefresh && (!alternate || partial))
  const current = reading?.status === 'revoked' ? null : (reading?.data?.live ?? traffic?.live)
  if (dailyOnly) return <Trends key={data.kind} data={data} plain />
  return (
    <>
      <Trends key={data.kind} data={data} plain />
      {data.kind === 'search' ? (
        <>
          <GoogleTables key={scope} saved={saved} data={data} source={source} canRefresh={canRefresh} />
          <SearchDimensions key={'dimensions' + scope} data={data} />
        </>
      ) : (
        <>
          {!Object.keys(data.groups).length && <Notice title={t('msNoBreakdowns')} />}
          <VisitorTables
            source={source}
            saved={saved}
            key={'tables' + scope}
            data={data}
            google={source?.provider === 'ga4'}
          />
          <VisitorShares key={'shares' + scope} data={data} />
          {current && (
            <VisitorLive
              key={'live' + scope}
              live={current}
              stamp={reading?.data?.checkedAt ?? data.measuredThrough ?? source?.fetchedAt}
              utc={!reading?.data && countsInUtc(source)}
              reading={reading}
            />
          )}
          {!current && reading?.status === 'error' && <Notice title={t('vsFailed')} />}
          {traffic && (!alternate || partial) && (
            <VisitorMeasurements
              key={'vitals' + scope}
              data={traffic}
              source={source}
              canRefresh={canRefresh}
            />
          )}
          {current && (
            <VisitorStand
              reading={reading}
              stamp={reading?.data?.checkedAt ?? data.measuredThrough ?? source?.fetchedAt ?? undefined}
            />
          )}
        </>
      )}
    </>
  )
}
