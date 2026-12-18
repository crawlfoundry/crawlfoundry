import { useState } from 'react'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { Badge, Button, DataTable, Notice, Panel, Segments, type Column } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { useMarketWindow } from './market-picker.tsx'
import { ReportOrder } from './market-report.tsx'
import {
  historyRows,
  newestHistory,
  trendDomains,
  trendLimit,
  trendRuns,
  trendTable,
  type TrendEntry,
  type TrendMetric,
} from './domains-trend-data.ts'

// Colours of the ranking chart palette. Dashes keep the lines apart without colour.
const tones = ['rn-top3', 'rn-top10', 'rn-top20', 'rn-further', 'rn-outside'] as const
const dashes = [undefined, '8 4', '2 4', '10 4 2 4', '4 4'] as const
const width = 600
const height = 180
const pad = 8

function Line({ index }: { index: number }) {
  return (
    <svg className={tones[index]} width="24" height="8" aria-hidden="true">
      <line
        x1="1"
        x2="23"
        y1="4"
        y2="4"
        strokeWidth="2.5"
        stroke="currentColor"
        strokeDasharray={dashes[index]}
      />
    </svg>
  )
}

function Chart({ entries, metric }: { entries: TrendEntry[]; metric: TrendMetric }) {
  const { t, locale } = usePage()
  const table = trendTable(entries, metric)
  const first = table[0]
  const last = table.at(-1)
  if (!first || !last) return null
  const top = Math.max(1, ...table.flatMap(({ values }) => values.map((value) => value ?? 0)))
  const x = (i: number) =>
    table.length > 1 ? pad + ((width - 2 * pad) * i) / (table.length - 1) : width / 2
  const y = (value: number) => height - pad - ((height - 2 * pad) * value) / top
  const month = (value: string) =>
    new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
      Date.parse(value + '-01'),
    )
  const name = t(metric === 'traffic' ? 'doOrganicTraffic' : 'mrKeywords')
  const number = (value: number | null) =>
    value === null ? '–' : value.toLocaleString(locale, { maximumFractionDigits: 0 })
  const columns: Column<(typeof table)[number]>[] = [
    {
      id: 'month',
      title: t('mrMonth'),
      mobile: true,
      display: (row) => month(row.month),
    },
    ...entries.map(({ domain }, index): Column<(typeof table)[number]> => ({
      id: domain,
      title: domain,
      numeric: true,
      mobile: index === 0,
      display: (row) => number(row.values[index] ?? null),
    })),
  ]
  return (
    <>
      <svg
        viewBox={'0 0 ' + width + ' ' + height}
        width="100%"
        role="img"
        aria-label={
          t('mrTrend', { name }) +
          ' · ' +
          month(first.month) +
          ' – ' +
          month(last.month) +
          ' · ' +
          entries.map(({ domain }) => domain).join(', ')
        }
      >
        <g className="sub" stroke="currentColor" strokeOpacity="0.3">
          {[0, 0.5, 1].map((share) => (
            <line key={share} x1={pad} x2={width - pad} y1={y(top * share)} y2={y(top * share)} />
          ))}
        </g>
        {entries.map((_, index) => (
          <g key={index} className={tones[index]} stroke="currentColor">
            {trendRuns(table.map(({ values }) => values[index] ?? null)).map(({ start, values }) =>
              values.length === 1 ? (
                <circle key={start} cx={x(start)} cy={y(values[0] ?? 0)} r="3.5" />
              ) : (
                <polyline
                  key={start}
                  fill="none"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  strokeDasharray={dashes[index]}
                  points={values.map((value, i) => x(start + i) + ',' + y(value)).join(' ')}
                />
              ),
            )}
          </g>
        ))}
      </svg>
      <div className="feature-row split sub">
        <span>{month(first.month)}</span>
        <span>
          {name} · 0 – {number(top)}
        </span>
        <span>{month(last.month)}</span>
      </div>
      <details>
        <summary>{t('dmTrendTable')}</summary>
        <div className="feature-data mr-table">
          <DataTable
            caption={t('mrTrend', { name })}
            rows={table.toReversed()}
            columns={columns}
            identify={(row) => row.month}
            empty={<p className="sub">{t('mlEmpty')}</p>}
          />
        </div>
      </details>
    </>
  )
}

// Monthly organic traffic and keywords of the website and its competitors in one chart.
// Saved histories open for free. A missing one is requested through the module's own order.
export function DomainTrend({
  own,
  rivals,
  market,
}: {
  own: string
  rivals: readonly string[]
  market: Market
}) {
  const { t, locale, site, client } = usePage()
  const { from, to } = useMarketWindow()
  const { shown, omitted } = trendDomains(own, rivals)
  const [metric, choose] = useState<TrendMetric>('traffic')
  const [ordering, order] = useState<string>()
  const query = useSiteQuery(['domain-trend', shown, market, from, to], (signal) =>
    Promise.all(
      shown.map(async (domain): Promise<TrendEntry> => {
        const index = await client.browse(
          { kind: 'domainReport', reportType: 'history', domain, market, from, to, page: 1 },
          signal,
        )
        const item = newestHistory(index, site.workspaceId, domain, market)
        if (item === undefined) throw new RequestError('proxy')
        if (!item) return { domain, history: null }
        const doc = await client.document('domainReport', item.id, signal)
        const history = historyRows(doc, site.workspaceId, item.id, { domain, market, from, to })
        if (!history) throw new RequestError('proxy')
        return { domain, history }
      }),
    ),
  )
  const name = t('mrHistory')
  return (
    <Panel
      title={name}
      tools={
        <Segments
          label={t('dmTrendMetric')}
          value={metric}
          options={[
            { value: 'traffic', label: t('doOrganicTraffic') },
            { value: 'keywords', label: t('mrKeywords') },
          ]}
          change={choose}
        />
      }
    >
      <div className="feature-pad stack compact">
        <ResultPanel query={query}>
          {(entries) => (
            <>
              <ul className="stack compact dm-legend" aria-label={name}>
                {entries.map(({ domain, history }, index) => (
                  <li key={domain} className="feature-row">
                    <Line index={index} />
                    <strong>
                      <bdi>{domain}</bdi>
                    </strong>
                    {history ? (
                      <>
                        <span className="sub">
                          {t('mrAsOf', { date: formatDay(history.date, locale) })}
                        </span>
                        {history.partial && <Badge tone="amber">{t('mkPartial')}</Badge>}
                      </>
                    ) : (
                      <>
                        <Badge tone="amber">{t('dmTrendMissing')}</Badge>
                        {site.canStart && (
                          <Button
                            variant="link"
                            icon="plus"
                            aria-label={t('dmTrendAdd', { domain })}
                            onClick={() => order(domain)}
                          >
                            {t('mrAdd')}
                          </Button>
                        )}
                      </>
                    )}
                  </li>
                ))}
              </ul>
              {entries.some(({ history }) => history?.rows.length) ? (
                <Chart entries={entries} metric={metric} />
              ) : (
                <Notice icon="search" title={t('mrMissing')} description={t('mrFree')} />
              )}
            </>
          )}
        </ResultPanel>
        {omitted.length > 0 && (
          <p className="sub">
            {t('dmTrendOmitted', { count: trendLimit, domains: omitted.join(', ') })}
          </p>
        )}
      </div>
      {ordering && (
        <ReportOrder
          request={{ type: 'history' }}
          target={{ domain: ordering, market }}
          close={() => order(undefined)}
          done={() => {
            query.refetch().catch(() => undefined)
          }}
        />
      )}
    </Panel>
  )
}
