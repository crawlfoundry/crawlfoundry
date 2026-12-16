import { useState } from 'react'
import { Badge, DataTable, Panel, Segments, TimeChart } from '@crawlfoundry/ui'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { VitalDetail, VitalMetric, Vitals } from '@crawlfoundry/contracts/monitoring'
import { usePage } from './context.ts'
import { formatDay, range } from './analytics-labels.ts'
import { displayVital, rateVital, vitalDevices, vitalLimits } from './audit-vitals.ts'
import {
  vitalDays,
  vitalDevicesFor,
  vitalLabels,
  vitalNotes,
  vitalReading,
} from './visitor-vitals-data.ts'

export function VitalStatus({ metric, value }: { metric: VitalMetric; value: number }) {
  const { t } = usePage()
  const rating = rateVital(metric, value)
  return (
    <Badge tone={rating === 'good' ? 'teal' : rating === 'medium' ? 'amber' : 'red'}>
      {t(rating === 'good' ? 'auVitExcellent' : rating === 'medium' ? 'auVitMedium' : 'auVitPoor')}
    </Badge>
  )
}

function DeviceBreakdown({ metric, detail }: { metric: VitalMetric; detail: VitalDetail }) {
  const { t, locale } = usePage()
  const rows = vitalDevicesFor(detail)
  if (!rows?.length)
    return <p className="vv-empty sub">{t(rows ? 'vvDevicesEmpty' : 'vvDevicesMissing')}</p>
  return (
    <>
      <DataTable
        caption={t('vvDevices', { metric: metric.toUpperCase() })}
        rows={rows}
        identify={(row) => row.device}
        empty={null}
        columns={[
          {
            id: 'device',
            title: t('msDeviceOne'),
            mobile: true,
            sort: (r) => t(vitalDevices[r.device]),
            display: (r) => (
              <div>
                {t(vitalDevices[r.device])}
                <div className="vv-mobile">
                  <VitalStatus metric={metric} value={r.p75} />
                </div>
              </div>
            ),
          },
          {
            id: 'p75',
            title: 'P75',
            numeric: true,
            mobile: true,
            sort: (r) => r.p75,
            display: (r) => displayVital(metric, r.p75, locale),
          },
          {
            id: 'count',
            title: t('vvSample'),
            numeric: true,
            mobile: true,
            sort: (r) => r.count ?? -1,
            display: (r) => r.count?.toLocaleString(locale) ?? '–',
          },
          {
            id: 'rating',
            title: t('vvStatus'),
            display: (r) => <VitalStatus metric={metric} value={r.p75} />,
          },
        ]}
      />
      <p className="data-summary sub">{t('vvDeviceHint')}</p>
    </>
  )
}

function DailyTrend({
  metric,
  detail,
  period,
}: {
  metric: VitalMetric
  detail: VitalDetail
  period: Window
}) {
  const { t, locale } = usePage()
  const points = vitalDays(period, detail)
  if (!points?.some(({ value }) => value !== null))
    return <p className="vv-empty sub">{t(points ? 'vvDaysEmpty' : 'vvDaysMissing')}</p>
  const missing = points.filter(({ value }) => value === null).length
  const title = t('vvDays', { metric: metric.toUpperCase() })
  return (
    <>
      <TimeChart
        key={metric}
        title={title}
        series={{ label: range(t, locale, period), points }}
        tick={(day) => formatDay(day, locale, false)}
        date={(day) => formatDay(day, locale)}
        unavailable={t('msUnavailable')}
        fractional={metric === 'cls'}
        display={(value) => displayVital(metric, value, locale)}
      />
      <p className="data-summary sub">
        {missing > 0 && t('msIncomplete', { count: missing }) + ' '}
        {t('vvDayHint')}
      </p>
      <details className="monitor-days">
        <summary>{title}</summary>
        <DataTable
          rows={points}
          caption={title}
          identify={(r) => r.date}
          empty={null}
          columns={[
            {
              id: 'date',
              title: t('msDay'),
              mobile: true,
              sort: (r) => r.date,
              display: (r) => formatDay(r.date, locale),
            },
            {
              id: 'p75',
              title: 'P75',
              mobile: true,
              numeric: true,
              display: (r) => (r.value === null ? '–' : displayVital(metric, r.value, locale)),
            },
            {
              id: 'rating',
              title: t('vvStatus'),
              display: (r) => (r.value === null ? '–' : <VitalStatus metric={metric} value={r.value} />),
            },
          ]}
        />
      </details>
    </>
  )
}

export function VitalDetailView({
  metric,
  vitals,
  period,
  page,
}: {
  metric: VitalMetric
  vitals: Vitals
  period: Window
  page?: string | undefined
}) {
  const { t, locale } = usePage()
  const detail = vitals.details?.[metric]
  const [view, change] = useState<'days' | 'devices'>('days')
  if (!detail) return <p className="sub">{t(page ? 'vvPageLegacy' : 'vvLegacy')}</p>
  const { p75, count } = vitalReading(vitals, metric)
  const [good, poor] = vitalLimits[metric]
  return (
    <Panel
      className="vv-detail"
      title={metric.toUpperCase() + ' · ' + t(vitalLabels[metric])}
      tools={
        <Segments
          label={t('vvView')}
          value={view}
          change={change}
          options={[
            { value: 'days', label: t('vvTrend') },
            { value: 'devices', label: t('msDevice') },
          ]}
        />
      }
    >
      <div className="vv-context">
        <div className="feature-row split">
          <div className="feature-row">
            <span className="sub">{page ? <bdi>{page}</bdi> : t('vvAll')} · P75</span>
            {p75 !== null ? (
              <>
                <strong className="figure">{displayVital(metric, p75, locale)}</strong>
                <VitalStatus metric={metric} value={p75} />
              </>
            ) : (
              <strong>{t(count === 0 ? 'vvNone' : 'vvNoValue')}</strong>
            )}
          </div>
          <div className="sub">
            {range(t, locale, period)} · {count === null ? t('vvCountUnknown') : t('vvCount', { count })}
          </div>
        </div>
        <div className="sub">
          {t('auVitTarget', {
            good: displayVital(metric, good, locale),
            poor: displayVital(metric, poor, locale),
          })}
          {' · '}
          {t(vitalNotes[metric])}
        </div>
      </div>
      {view === 'days' ? (
        <DailyTrend metric={metric} detail={detail} period={period} />
      ) : (
        <DeviceBreakdown key={metric} metric={metric} detail={detail} />
      )}
    </Panel>
  )
}
