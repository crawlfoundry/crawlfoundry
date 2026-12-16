import { useState } from 'react'
import { Button, DataTable, Panel } from '@crawlfoundry/ui'
import type { TrafficReport } from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
import { metrics, metricValue, range } from './analytics-labels.ts'
import { measuredWindow } from './monitor-report-data.ts'
import { visitorMetrics } from './analytics-data.ts'

export function VisitorActivity({ data }: { data: TrafficReport }) {
  const { t, locale } = usePage()
  const [expanded, toggle] = useState(false)
  const { events, byPage } = data
  const period = range(t, locale, measuredWindow(data.current))
  return (
    <>
      {!!byPage?.length && (
        <Panel
          className="table-panel rank-card"
          title={t('vsPageStats')}
          tools={<span className="sub">{period}</span>}
        >
          <DataTable
            caption={t('vsPageStats')}
            rows={byPage}
            identify={(r) => r.path}
            empty={null}
            columns={[
              {
                id: 'path',
                title: t('msPageOne'),
                sort: (r) => r.path,
                mobile: true,
                display: (r) => <span className="visitor-path">{r.path}</span>,
              },
              ...visitorMetrics.map((key) => ({
                id: key,
                title: t(metrics[key]),
                mobile: key === 'views' || key === 'visits',
                numeric: true,
                sort: (row: (typeof byPage)[number]) => row[key] ?? -1,
                display: (row: (typeof byPage)[number]) => metricValue(key, row[key], locale, t),
              })),
            ]}
          />
          <p className="data-summary sub">{t('vsTopPages')}</p>
        </Panel>
      )}
      {!!events?.length && (
        <Panel
          className="table-panel rank-card"
          title={t('vsEvents')}
          tools={<span className="sub">{period}</span>}
        >
          <DataTable
            caption={t('vsEvents')}
            rows={expanded ? events : events.slice(0, 6)}
            identify={(row) => row.name}
            empty={null}
            columns={[
              {
                id: 'name',
                title: t('vsEvent'),
                mobile: true,
                display: (r) => <span className="visitor-path">{r.name}</span>,
              },
              {
                id: 'count',
                title: t('vsEventCount'),
                mobile: true,
                numeric: true,
                display: (r) => r.value.toLocaleString(locale),
              },
              {
                id: 'previous',
                title: t('msPrevious'),
                numeric: true,
                display: (r) => r.before?.toLocaleString(locale) ?? '–',
              },
              {
                id: 'share',
                title: t('msShare'),
                numeric: true,
                display: (r) =>
                  r.share == null ? (
                    '–'
                  ) : (
                    <span className="data-line">
                      <progress max={100} value={r.share} aria-label={t('msShare') + ' · ' + r.name} />
                      {metricValue('bounce', r.share, locale, t)}
                    </span>
                  ),
              },
            ]}
          />
          <div className="toolbar">
            <span className="sub">{t('vsEventHint')}</span>
            {events.length > 6 && (
              <Button variant="link" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
                {t(expanded ? 'msLess' : 'msExpand')}
              </Button>
            )}
          </div>
        </Panel>
      )}
    </>
  )
}
