import { useState } from 'react'
import { DataTable, type Column } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { formatDay, range, metrics, metricValue } from './analytics-labels.ts'
import { days, measuredWindow, measurementTime } from './monitor-report-data.ts'
import { reports, type OverviewData } from './overview-data.ts'

export function SharedDays({ data }: { data: OverviewData }) {
  const { t, locale } = usePage()
  const [expanded, setExpanded] = useState(false)
  const { search, traffic } = reports(data)
  if (!search || !traffic || !search.current.days.length || !traffic.current.days.length) return null
  const g = measuredWindow(search.current)
  const v = measuredWindow(traffic.current)
  const from = g.from > v.from ? g.from : v.from
  const closed = measurementTime(traffic)
    ? new Date(Date.parse(v.to) - 86400000).toISOString().slice(0, 10)
    : v.to
  const to = g.to < closed ? g.to : closed
  if (from > to) return null
  const utc = data.traffic?.provider === 'tracking' || data.traffic?.provider === 'umami'
  const byDate = new Map(traffic.current.days.map((d) => [d.date, d]))
  const rows = expanded
    ? days(search.current)
        .filter((d) => d.date >= from && d.date <= to)
        .reverse()
        .map(({ date, values }) => ({ date, ...byDate.get(date), ...values }))
    : []
  const fields = ['clicks', 'impressions', 'ctr', 'position', 'visitors', 'visits', 'views'] as const
  return (
    <details className="panel monitor-days" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        {t('ovSharedDays')} · {range(t, locale, { from, to })}
      </summary>
      {expanded && (
        <>
          <p className="data-summary sub">{t(utc ? 'ovSharedScope' : 'ovSharedOther')}</p>
          <DataTable
            caption={t('ovSharedDays')}
            rows={rows}
            identify={(r) => r.date}
            empty={null}
            columns={[
              {
                id: 'date',
                title: t('msDay'),
                mobile: true,
                display: (r) => formatDay(r.date, locale),
                sort: (r) => r.date,
              },
              ...fields.map((key): Column<(typeof rows)[number]> => ({
                id: key,
                title: t(metrics[key]),
                numeric: true,
                mobile: key === 'clicks' || key === 'visitors',
                display: (r) => metricValue(key, r[key], locale, t),
                sort: (r) => r[key] ?? -1,
              })),
            ]}
          />
        </>
      )}
    </details>
  )
}
