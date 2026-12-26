import { calendarDay, dashboardStart, dayCoverage } from '@crawlfoundry/contracts/monitoring'
import { awaitingTracking, periodLabel } from '@crawlfoundry/contracts/shared-reports'
import type { SourceFeature } from '@crawlfoundry/contracts/sources'
import { formatDay } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { useSource } from './overview-sources.ts'
import { previousAccount } from './source-measurement.ts'
import { useSourceWindow } from './window-report.tsx'

// Coverage and drafts must use the same snapshot, including its actual retrieval date.
export function useReportSource(feature: SourceFeature) {
  const { site, t, locale } = usePage()
  const query = useSource(feature)
  const state = query.isSuccess && query.isEnabled ? query.data : undefined
  const source = state?.source
  const eligible = source && !previousAccount(source) && !awaitingTracking(source)
  const window = useSourceWindow(feature, eligible ? source : undefined, state?.canRefresh === true)
  const report = window.report
  const end = (report ?? source?.snapshot)?.current.period.to
  const requested = end
    ? { from: calendarDay(dashboardStart(Date.parse(end), window.span)), to: end }
    : undefined
  const indicator = feature === 'googleSearch' ? site.indicators?.search : site.indicators?.traffic
  const stale = window.stale || (!!report && !window.saved && !!indicator?.stale)
  const reading = state &&
    source &&
    report && {
      ...state,
      original: source,
      local: window.local,
      stale,
      source: { ...source, snapshot: report, fetchedAt: window.fetchedAt ?? source.fetchedAt },
    }
  const coverage = report ?? source?.snapshot
  const days = eligible && coverage && requested && dayCoverage(requested, coverage)
  const limited = !!days && days.available < days.total
  const start = report?.current.availableFrom
  const note = coverageNote()
  function coverageNote() {
    return (
      <>
        {start && (
          <span className="sub">{t('gpAvailableFrom', { date: formatDay(start, locale) })}</span>
        )}
        {limited && <span className="sub">{t('rpNoDayValues', days)}</span>}
        {stale && !window.stale && <span className="sub">{t('dbOlder')}</span>}
        {window.controls}
      </>
    )
  }
  return {
    feature,
    query,
    reading: reading ?? undefined,
    limited,
    requested,
    hasSnapshot: !!eligible && !!source?.snapshot,
    loading: query.isLoading || window.loading,
    note,
    hint: (window.controls || limited || start || stale) && (
      <div className="stack compact" key={feature}>
        <strong>
          {t(feature)}
          {requested && ' · ' + periodLabel(requested, locale)}
        </strong>
        {note}
      </div>
    ),
  }
}
