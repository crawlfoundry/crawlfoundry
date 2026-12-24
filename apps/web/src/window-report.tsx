import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
import { useSourceRenewal } from './source-renewal.ts'
import { needsFetch, olderData, partialReport } from './window-report-data.ts'

// One automatic fetch per stored state and session. The server bounds the rest:
// a fresh period answers from its store, a running one refuses a second lease.
const attempted = new Set<string>()

export function useStoredPeriod(
  request: PeriodRequest | undefined,
  allowed: boolean,
  local = false,
  // The newest day of the source's own report. Set, the period loads itself.
  auto?: string,
  // The source behind the period, for the shared older-data rule.
  source: { stale: boolean; to: string | undefined } = { stale: false, to: auto },
) {
  const { t, locale, feed, client, generation } = usePage()
  const controller = useRef<AbortController | null>(null)
  const occupied = useRef(false)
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
  const mark =
    auto && request && allowed && current && needsFetch(current, auto)
      ? [
          generation,
          request.feature,
          request.key,
          request.span,
          request.selection?.group,
          request.selection?.index,
          request.selection?.snapshotAt,
          current.fetchedAt,
          auto,
        ].join('/')
      : undefined
  useEffect(() => {
    if (!mark || attempted.has(mark)) return
    attempted.add(mark)
    refresh()
    // A source refresh or a second window holds the lease for a moment: try again
    // afterwards, three times at most.
    let left = 3
    const again = setInterval(() => {
      if (!occupied.current || !left--) clearInterval(again)
      else refresh()
    }, 20000)
    return () => clearInterval(again)
  }, [mark])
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
        occupied.current = !!auto && response.issue === 'quota'
        if (response.issue && !occupied.current) setIssue(response.issue)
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
  if (!request) return { current: undefined, controls: null, loading: false, old: false }
  const failure = issue ?? current?.issue
  const old =
    !!current?.series && olderData({ failed: !!failure, to: current.series.current.period.to }, source)
  // A page that loads its periods itself only speaks up when something failed.
  const quiet = !!auto
  const controls = periodControls()
  function periodControls() {
    return saved.isError ? (
      <LoadProblem query={saved} />
    ) : quiet ? (
      error || failure ? (
        <>
          {!!error && <LoadProblem error={error} {...(allowed ? { retry: () => refresh() } : {})} />}
          {failure && <SourceError issue={failure} stale={!!current?.series} />}
        </>
      ) : null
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
                    : request?.selection && allowed
                      ? t('gpDetailsHint')
                      : t('gpNoSaved')}
          </span>
          {current && allowed && (!current.series || current.stale || failure) && (
            <Button icon={busy ? 'loading' : 'chart'} disabled={busy} onClick={() => refresh()}>
              {t('gpMeasure')}
            </Button>
          )}
        </div>
        {!!error && <LoadProblem error={error} />}
        {failure ? (
          <SourceError issue={failure} stale={!!current?.series} />
        ) : old ? (
          <span className="sub">{t('dbOlder')}</span>
        ) : null}
      </>
    )
  }
  return { current, controls, loading: saved.isLoading || busy, old }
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
  // Load a missing or outdated period without asking and show what is there meanwhile.
  auto = false,
  sourceStale = false,
) {
  const { search, t, path, site } = usePage()
  const span = selectedSpan(search.zeit) ?? 30
  const period = native?.current.period
  // A read-only legacy connection without a selector can only show its dated snapshot.
  const alternate = usesAlternatePeriod()
  function usesAlternatePeriod() {
    const nativeOnly =
      path === '/uebersicht' && !showsOverviewPeriod({ search, site }) && !periods && !search.zeit
    return (
      !nativeOnly && !!period && Date.parse(period.from) !== dashboardStart(Date.parse(period.to), span)
    )
  }
  const request =
    alternate && periods && !periods.previousAccount
      ? { feature, key: periods.key, span, refresh: false }
      : undefined
  const local = request ? localPeriod(native, span) : undefined
  const partial = auto && alternate && native ? partialReport(native, span) : undefined
  const { current, controls, loading, old } = useStoredPeriod(
    request,
    !!periods?.canRefresh,
    !!local,
    auto ? period?.to : undefined,
    { stale: sourceStale, to: period?.to },
  )
  const series = current?.series ?? (current || auto ? local : undefined)
  const report = !alternate ? native : series ? asReport(series) : partial
  return {
    report,
    loading,
    local: !!series && !current?.series,
    // The longer window holds the source's own days and breakdown until it is loaded.
    partial: alternate && !series && !!partial,
    span,
    alternate,
    stale: !!current?.issue || old,
    // Work based on a specific saved measurement also needs its own freshness.
    savedStale: !!current?.series && current.stale,
    fetchedAt: current?.fetchedAt ?? undefined,
    saved: current?.series && current.fetchedAt ? { span, at: current.fetchedAt } : undefined,
    controls: alternate && !periods ? auto ? null : <Notice title={t('gpUnsupported')} /> : controls,
  }
}

// The stored periods of a source, while its last report still belongs to the same account.
export function sourcePeriods(
  indicator: { history?: SavedPeriods | undefined; fetchedAt?: number | null | undefined } | undefined,
  source: Connection | null | undefined,
  canRefresh: boolean,
): SavedPeriods | undefined {
  const history = indicator?.history
  return history &&
    source &&
    !history.previousAccount &&
    !source.restored &&
    !previousAccount(source) &&
    source.fetchedAt === indicator.fetchedAt
    ? { ...history, canRefresh: canRefresh && history.canRefresh }
    : undefined
}

export function useSourceWindow(
  feature: SourceFeature,
  source: Connection | null | undefined,
  canRefresh: boolean,
  auto = false,
) {
  const page = usePage()
  const { site } = page
  // A page that loads its periods itself also replaces a source report of an older day.
  useSourceRenewal(page, auto ? [site] : [])
  const indicator = feature === 'googleSearch' ? site.indicators?.search : site.indicators?.traffic
  const periods = sourcePeriods(indicator, source, canRefresh)
  const window = useWindowReport(
    feature,
    source?.snapshot ?? undefined,
    periods,
    auto,
    !!indicator?.stale,
  )
  return {
    ...window,
    source: source && window.alternate ? { ...source, snapshot: window.report ?? null } : source,
  }
}
