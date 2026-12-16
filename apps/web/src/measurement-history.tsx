import type { Connection, PeriodSelection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { selectedSpan } from './period.ts'
import { useStoredPeriod } from './window-report.tsx'
import { Trends } from './monitor-report-trends.tsx'
import { previousAccount } from './source-measurement.ts'

export function MeasurementHistory({
  source,
  canRefresh,
  selection,
}: {
  source: Connection
  canRefresh: boolean
  selection: PeriodSelection
}) {
  const { site, t, search } = usePage()
  const span = selectedSpan(search.zeit) ?? 30
  const indicator = site.indicators?.search
  const history = indicator?.history
  const request =
    history &&
    indicator.fetchedAt === source.fetchedAt &&
    !source.restored &&
    !previousAccount(source) &&
    !history.previousAccount &&
    (!selection.saved || selection.saved.span === span)
      ? { feature: 'googleSearch' as const, key: history.key, span, refresh: false, selection }
      : undefined
  const { current, controls } = useStoredPeriod(request, canRefresh && !!history?.canRefresh)
  if (!request) return null
  return (
    <>
      <h3>{t('gpHeadline')}</h3>
      {controls}
      {current?.series && <Trends key={current.fetchedAt} data={current.series} sample={false} />}
    </>
  )
}
