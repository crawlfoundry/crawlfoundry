import type { ReactNode } from 'react'
import type { Connection, PeriodSelection } from '@crawlfoundry/contracts/sources'
import { Loading } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { selectedSpan } from './period.ts'
import { useStoredPeriod } from './window-report.tsx'
import { Trends } from './monitor-report-trends.tsx'
import { previousAccount } from './source-measurement.ts'

export function MeasurementHistory({
  source,
  canRefresh,
  selection,
  engine,
  none = null,
}: {
  source: Connection
  canRefresh: boolean
  selection: PeriodSelection
  // One of two search engines side by side: the chart alone, its metric is chosen outside.
  engine?: Parameters<typeof Trends>[0]['engine']
  // What stands there without a stored course.
  none?: ReactNode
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
  // The history of one row loads itself, like the page around it.
  const { current, controls, loading } = useStoredPeriod(
    request,
    canRefresh && !!history?.canRefresh,
    false,
    source.snapshot?.current.period.to,
    { stale: !!indicator?.stale, to: source.snapshot?.current.period.to },
  )
  // Nothing stored and nothing on its way: no heading over an empty space.
  if (!request || (!current?.series && !loading && !controls)) return none
  return (
    <>
      {!engine && <h3>{t('gpHeadline')}</h3>}
      {controls}
      {current?.series ? (
        <Trends key={current.fetchedAt} data={current.series} plain engine={engine} tiles={!engine} />
      ) : (
        loading && <Loading label={t('gpMeasuring')} />
      )}
    </>
  )
}
