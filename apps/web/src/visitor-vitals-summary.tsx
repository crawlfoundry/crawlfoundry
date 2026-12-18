import { useState, type ReactNode } from 'react'
import { Button, Panel, Values } from '@crawlfoundry/ui'
import { VitalMetric, type Vitals } from '@crawlfoundry/contracts/monitoring'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { usePage } from './context.ts'
import { displayVital, rateVital } from './audit-vitals.ts'
import {
  coreMetrics,
  extraMetrics,
  vitalLabels,
  vitalReading,
  visitorScore,
} from './visitor-vitals-data.ts'
import { VitalDetailView, VitalStatus } from './visitor-vitals.tsx'

export function VisitorVitals({
  vitals,
  period,
  page,
  tools,
}: {
  vitals: Vitals
  period: Window
  page?: string | undefined
  // The page choice of the overview sits in the card's own head.
  tools?: ReactNode
}) {
  const { t, locale } = usePage()
  const title = page ? (
    <>
      {t('msSpeed')} · <bdi>{page}</bdi>
    </>
  ) : (
    t('msSpeed')
  )
  const [selected, select] = useState<VitalMetric>(
    () => VitalMetric.options.find((key) => vitalReading(vitals, key).p75 !== null) ?? 'lcp',
  )
  if (!vitals.details) {
    const icons = { lcp: 'clock', inp: 'activity', cls: 'panel' } as const
    return (
      <Panel
        title={title}
        tools={
          <>
            {vitals.count !== null && (
              <span className="sub">{t('auVitQuantity', { count: vitals.count })}</span>
            )}
            {tools}
          </>
        }
      >
        <Values
          items={coreMetrics.map((metric) => {
            const { p75 } = vitalReading(vitals, metric)
            return {
              label: t(vitalLabels[metric]) + ' · ' + metric.toUpperCase(),
              icon: icons[metric],
              value: p75 === null ? '–' : displayVital(metric, p75, locale),
            }
          })}
        />
      </Panel>
    )
  }
  return (
    <>
      <Panel
        className="vv-summary"
        title={title}
        tools={
          <>
            <span className="sub" title={t('vvP75') + '\n' + t('vvScore')}>
              {t('auVitTitle')}
            </span>
            {tools}
          </>
        }
      >
        <div className="vv-core" role="group" aria-label={t('auVitTitle')}>
          {coreMetrics.map((metric) => {
            const { p75, count } = vitalReading(vitals, metric)
            const score = p75 === null ? null : visitorScore(metric, p75)
            const rating = p75 === null ? null : rateVital(metric, p75)
            return (
              <Button
                key={metric}
                variant="row"
                aria-pressed={selected === metric}
                onClick={() => select(metric)}
              >
                <span className="feature-row split">
                  <strong>
                    {t(vitalLabels[metric])} · {metric.toUpperCase()}
                  </strong>
                  {p75 !== null && <VitalStatus metric={metric} value={p75} />}
                </span>
                {score !== null && p75 !== null ? (
                  <>
                    <span className="feature-row split">
                      <span>
                        <strong className="figure">{score}</strong>
                        <span className="sub"> / 100</span>
                      </span>
                      <span>P75 · {displayVital(metric, p75, locale)}</span>
                    </span>
                    <meter
                      className={rating === 'good' ? 'teal' : rating === 'medium' ? 'amber' : 'red'}
                      aria-hidden="true"
                      min={0}
                      max={100}
                      value={score}
                    />
                  </>
                ) : (
                  <strong>{t(count === 0 ? 'vvNone' : 'vvNoValue')}</strong>
                )}
                <span className="sub">
                  {count === null ? t('vvCountUnknown') : t('vvCount', { count })}
                </span>
              </Button>
            )
          })}
        </div>
        <div className="feature-row vv-extra" role="group" aria-label={t('vvExtra')}>
          <span className="sub">{t('vvExtra')}</span>
          {extraMetrics.map((metric) => {
            const { p75 } = vitalReading(vitals, metric)
            return (
              <Button
                key={metric}
                active={selected === metric}
                aria-pressed={selected === metric}
                onClick={() => select(metric)}
              >
                {metric.toUpperCase()} · {p75 === null ? '–' : displayVital(metric, p75, locale)}
              </Button>
            )
          })}
        </div>
      </Panel>
      <VitalDetailView metric={selected} vitals={vitals} period={period} page={page} />
    </>
  )
}
