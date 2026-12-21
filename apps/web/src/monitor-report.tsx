import {
  VisitorEvents,
  VisitorLive,
  VisitorPages,
  VisitorShares,
  VisitorStand,
} from './visitor-breakdown.tsx'
import { useVisitorLive } from './visitor-live.ts'
import { Notice } from '@crawlfoundry/ui'
import type { ReportData, SavedPeriod } from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
import type { Connection } from '@crawlfoundry/contracts/sources'
import { GoogleTables } from './search-performance.tsx'
import { SearchDimensions } from './search-dimensions.tsx'
import { VisitorMeasurements } from './visitor-vitals-page.tsx'
import { Trends } from './monitor-report-trends.tsx'

export { Trends }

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
          <VisitorPages key={'pages' + scope} data={data} />
          <VisitorShares key={'shares' + scope} data={data} />
          {(current || traffic?.events?.length) && (
            <div className="mv-grid mv-rows">
              {current && (
                <VisitorLive
                  key={'live' + scope}
                  live={current}
                  utcDay={
                    source?.provider === 'tracking' || source?.provider === 'umami'
                      ? data.current.period.to
                      : undefined
                  }
                  reading={reading}
                />
              )}
              {traffic && <VisitorEvents key={'events' + scope} data={traffic} />}
            </div>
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
              stamp={reading?.data?.checkedAt ?? source?.fetchedAt ?? undefined}
            />
          )}
        </>
      )}
    </>
  )
}
