import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, Notice } from '@crawlfoundry/ui'
import {
  dashboardStart,
  seriesReport,
  type ReportData,
  type SavedPeriods,
} from '@crawlfoundry/contracts/monitoring'
import type {
  PeriodRequest,
  SourceFailure,
  SourceFeature,
  Connection,
} from '@crawlfoundry/contracts/sources'
import { comparedReport } from './compared-report.ts'
import type { Against } from './comparison.ts'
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

// The figures of a period stay while another comparison of the same period loads.
export const periodKey = (request: PeriodRequest | undefined) => [
  'measurement-period',
  request && {
    ...request,
    part: JSON.stringify([request.feature, request.key, request.span, request.selection]),
  },
]

export function useStoredPeriod(
  request: PeriodRequest | undefined,
  allowed: boolean,
  local = false,
  // The newest day of the source's own report. Set, the period loads itself.
  auto?: string,
  // The source behind the period, for the shared older-data rule.
  source: { stale: boolean; to: string | undefined } = { stale: false, to: auto },
  // What a page misses in a stored period, such as the goals of a new choice.
  open?: string,
) {
  const { t, locale, feed, client, generation } = usePage()
  const controller = useRef<AbortController | null>(null)
  const occupied = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [issue, setIssue] = useState<SourceFailure>()
  const saved = useSiteQuery(
    periodKey(request),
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
    request?.compare,
    request?.selection?.snapshotAt,
    request?.selection?.saved?.at,
    request?.selection?.group,
    request?.selection?.index,
  ])
  const current = saved.isSuccess ? saved.data : undefined
  const mark =
    auto && request && allowed && current && (open || needsFetch(current, auto))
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
          open,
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

export function useWindowReport(
  feature: SourceFeature,
  native: ReportData | undefined,
  periods: SavedPeriods | undefined,
  // Load a missing or outdated period without asking and show what is there meanwhile.
  auto = false,
  sourceStale = false,
  against: Against = 'previous',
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
  const year = against === 'year'
  const { request, longest } = requests()
  function requests(): { request?: PeriodRequest; longest?: PeriodRequest } {
    if (!periods || periods.previousAccount || !(alternate || year)) return {}
    const own = { feature, key: periods.key, span, refresh: false }
    return year
      ? { request: { ...own, compare: 'year' }, longest: { ...own, span: 480 } }
      : { request: own }
  }
  const local = request && alternate ? localPeriod(native, span) : undefined
  const partial = auto && alternate && native ? partialReport(native, span) : undefined
  const stored = useStoredPeriod(
    request,
    !!periods?.canRefresh,
    !!local,
    auto ? period?.to : undefined,
    { stale: sourceStale, to: period?.to },
  )
  // The year before lies in the longest period. It loads itself once and lends its days.
  const long = useStoredPeriod(
    longest,
    // One load at a time, a source answers no second one meanwhile.
    !!periods?.canRefresh && !stored.loading,
    false,
    period?.to,
  )
  const { current, loading, old, controls, series } = chosen()
  function chosen() {
    const controls = stored.controls ?? long.controls
    // The source's own report stays on screen, whatever is stored for the comparison.
    if (!alternate) return { loading: false, old: false, controls }
    const { current, loading, old } = stored
    return {
      current,
      loading,
      old,
      controls,
      series: current?.series ?? (current || auto ? local : undefined),
    }
  }
  const shown = !alternate ? native : series ? seriesReport(series) : partial
  const before = stored.current?.comparison
  const days = long.current?.series
  const report = useMemo(
    () => shown && comparedReport(shown, against, before, days),
    [alternate ? series : native, partial?.current, against, before, days],
  )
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
  against: Against = 'previous',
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
    against,
  )
  return {
    ...window,
    source:
      source && (window.alternate || against !== 'previous')
        ? { ...source, snapshot: window.report ?? null }
        : source,
  }
}
