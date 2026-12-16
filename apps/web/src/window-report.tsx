import { useLayoutEffect, useRef, useState } from 'react'
import { Button, Notice } from '@crawlfoundry/ui'
import {
  dashboardStart,
  type ReportData,
  type SavedPeriods,
  type PeriodSeries,
} from '@crawlfoundry/contracts/monitoring'
import type {
  PeriodRequest,
  SourceFailure,
  SourceFeature,
  Connection,
} from '@crawlfoundry/contracts/sources'
import { displayDate, usePage } from './context.ts'
import { selectedSpan, showsOverviewPeriod } from './period.ts'
import { useSiteQuery } from './feature-state.tsx'
import { LoadProblem } from './evidence.tsx'
import { SourceError } from './source-info.tsx'
import { localPeriod } from './dashboard-data.ts'
import { previousAccount } from './source-measurement.ts'

export function useStoredPeriod(request: PeriodRequest | undefined, allowed: boolean, local = false) {
  const { t, locale, feed, client, generation } = usePage()
  const controller = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [issue, setIssue] = useState<SourceFailure>()
  const saved = useSiteQuery(
    ['measurement-period', request],
    (signal) => (request ? client.sourcePeriod(request, signal) : Promise.resolve(null)),
    !!request,
  )
  useLayoutEffect(() => {
    setBusy(false)
    setIssue(undefined)
    setError(undefined)
    return () => {
      controller.current?.abort()
      controller.current = null
    }
  }, [
    generation,
    request?.feature,
    request?.key,
    request?.span,
    request?.selection?.snapshotAt,
    request?.selection?.saved?.at,
    request?.selection?.group,
    request?.selection?.index,
  ])
  const current = saved.isSuccess ? saved.data : undefined
  function refresh() {
    if (!request || !allowed || controller.current || feed.getSnapshot().generation !== generation)
      return
    const run = new AbortController()
    controller.current = run
    const active = () => !run.signal.aborted && feed.getSnapshot().generation === generation
    setBusy(true)
    setError(undefined)
    setIssue(undefined)
    client
      .sourcePeriod({ ...request, refresh: true }, run.signal)
      .then(async (response) => {
        if (!active()) return
        if (response.issue) setIssue(response.issue)
        // Publishing a source-wide report advances the workspace revision. Wait for
        // its query instead of briefly opening the result under the old revision.
        if (!request.selection && response.series && !response.issue) feed.refresh()
        else await saved.refetch()
      })
      .catch((cause: unknown) => {
        if (active()) {
          setError(cause)
          feed.refresh()
        }
      })
      .finally(() => {
        if (active()) {
          controller.current = null
          setBusy(false)
        }
      })
  }
  if (!request) return { current: undefined, controls: null, loading: false }
  const failure = issue ?? current?.issue
  const controls = saved.isError ? (
    <LoadProblem
      error={saved.error}
      retry={() => {
        saved.refetch().catch(() => undefined)
      }}
    />
  ) : (
    <>
      <div className="feature-row split gp-trend-status">
        <span className="sub" role="status">
          {busy
            ? t('gpMeasuring')
            : !current
              ? t('loading')
              : current.fetchedAt
                ? t('dbData', { date: displayDate(current.fetchedAt, locale) })
                : local
                  ? t('gpLocal')
                  : request.selection && allowed
                    ? t('gpDetailsHint')
                    : t('gpNoSaved')}
        </span>
        {current && allowed && (!current.series || current.stale || failure) && (
          <Button icon={busy ? 'loading' : 'chart'} disabled={busy} onClick={refresh}>
            {t('gpMeasure')}
          </Button>
        )}
      </div>
      {!!error && <LoadProblem error={error} />}
      {failure ? (
        <SourceError issue={failure} stale={!!current?.series} />
      ) : current?.stale ? (
        <span className="sub">{t('dbOlder')}</span>
      ) : null}
    </>
  )
  return { current, controls, loading: saved.isLoading || busy }
}

export function asReport(series: PeriodSeries): ReportData {
  if (series.kind === 'search')
    return {
      kind: 'search',
      current: series.current,
      previous: series.previous,
      ...(series.breakdown ?? { groups: {}, partial: true }),
    }
  return {
    kind: 'traffic',
    current: series.current,
    previous: series.previous,
    measuredThrough: series.measuredThrough,
    live: null,
    vitals: null,
    ...(series.breakdown ?? { groups: {}, groupMetric: 'views' }),
  }
}

export function useWindowReport(
  feature: SourceFeature,
  native: ReportData | undefined,
  periods: SavedPeriods | undefined,
) {
  const { search, t, path, site } = usePage()
  const span = selectedSpan(search.zeit) ?? 30
  const period = native?.current.period
  // A read-only legacy connection without a selector can only show its dated snapshot.
  const nativeOnly =
    path === '/uebersicht' && !showsOverviewPeriod({ search, site }) && !periods && !search.zeit
  const alternate =
    !nativeOnly && !!period && Date.parse(period.from) !== dashboardStart(Date.parse(period.to), span)
  const request =
    alternate && periods && !periods.previousAccount
      ? { feature, key: periods.key, span, refresh: false }
      : undefined
  const local = request ? localPeriod(native, span) : undefined
  const { current, controls, loading } = useStoredPeriod(request, !!periods?.canRefresh, !!local)
  const series = current?.series ?? (current ? local : undefined)
  const report = !alternate ? native : series ? asReport(series) : undefined
  return {
    report,
    loading,
    local: !!series && !current?.series,
    span,
    alternate,
    stale: !!(current?.issue || current?.stale),
    fetchedAt: current?.fetchedAt ?? undefined,
    saved: current?.series && current.fetchedAt ? { span, at: current.fetchedAt } : undefined,
    controls: alternate && !periods ? <Notice title={t('gpUnsupported')} /> : controls,
  }
}

export function useSourceWindow(
  feature: SourceFeature,
  source: Connection | null | undefined,
  canRefresh: boolean,
) {
  const { site } = usePage()
  const indicator = feature === 'googleSearch' ? site.indicators?.search : site.indicators?.traffic
  const history = indicator?.history
  const periods =
    history &&
    source &&
    !history.previousAccount &&
    !source.restored &&
    !previousAccount(source) &&
    source.fetchedAt === indicator.fetchedAt
      ? { ...history, canRefresh: canRefresh && history.canRefresh }
      : undefined
  const window = useWindowReport(feature, source?.snapshot ?? undefined, periods)
  return {
    ...window,
    source: source && window.alternate ? { ...source, snapshot: window.report ?? null } : source,
  }
}
