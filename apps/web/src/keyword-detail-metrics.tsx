import type { ReactNode } from 'react'
import { Button, Panel, TimeChart } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import {
  clickRates,
  currency,
  estimateClicks,
  recentDemand,
  type Entry,
} from './keyword-library-data.ts'
import { intentName, Movement, Score, scoreName } from './keyword-library-view.tsx'

export function KeywordMetrics({ row, footer }: { row: Entry; footer?: ReactNode }) {
  const { t, locale } = usePage()
  const { metrics, change } = row
  const volume = metrics?.volume
  const difficulty = metrics?.difficulty
  const intent = metrics?.intent
  const explanation = {
    informational: 'klInformation',
    commercial: 'klComparison',
    transactional: 'klTransaction',
    navigational: 'klNavigation',
  } as const
  function item(label: string, value: ReactNode, context?: string, detail?: ReactNode) {
    return (
      <div>
        <span className="sub">{label}</span>
        <div>
          <strong>{value}</strong>
          {context && <span className="sub">{context}</span>}
        </div>
        {detail && <div className="kl-note sub">{detail}</div>}
      </div>
    )
  }
  return (
    <Panel className="kl-metrics">
      {item(
        t('kwVolume'),
        volume?.toLocaleString(locale) ?? '–',
        volume != null ? t('klMonthly') : undefined,
        change !== null && (
          <>
            <Movement value={change} percent />
            {t('klMonthPrior')}
          </>
        ),
      )}
      {item(
        t('kwDifficulty'),
        difficulty ?? '–',
        difficulty != null ? scoreName(difficulty, t) : undefined,
        difficulty != null && <Score value={difficulty} compact />,
      )}
      {item(
        t('kwIntent'),
        intentName(intent, t),
        undefined,
        intent ? t(explanation[intent]) : undefined,
      )}
      {item(
        t('klCost'),
        currency(metrics?.cpc, locale),
        undefined,
        metrics?.cpc && (row.saved ? t('kwCpc') : t('klAds')),
      )}
      {footer && <div className="kl-meta kl-metrics-foot">{footer}</div>}
    </Panel>
  )
}

function Demand({ row }: { row: Entry }) {
  const { t, locale } = usePage()
  const points = recentDemand(row.metrics?.trend ?? [])
  const month = (stamp: string, year = false) =>
    new Intl.DateTimeFormat(locale, {
      month: 'short',
      ...(year ? { year: 'numeric' } : {}),
      timeZone: 'UTC',
    }).format(new Date(stamp))
  return (
    <Panel className="kl-demand" title={t('klDemand')}>
      {points.length ? (
        <TimeChart
          area
          title={t('klDemand')}
          series={{ label: t('kwVolume'), points }}
          display={(n) => n.toLocaleString(locale)}
          tick={(stamp) => month(stamp)}
          date={(stamp) => month(stamp, true)}
        />
      ) : (
        <div className="kl-empty sub">{t('klDemandMissing')}</div>
      )}
    </Panel>
  )
}

function Potential({ volume }: { volume: number | null }) {
  const { t, locale, go, search } = usePage()
  const goal = search.kwGoal ?? 3
  const estimate = estimateClicks(volume, goal)
  return (
    <Panel className="kl-potential" title={t('klSimulation')}>
      {estimate === null ? (
        <div className="kl-empty sub">{t('klSimulationHint')}</div>
      ) : (
        <div className="kl-scenario">
          <div className="kl-target" aria-live="polite">
            <span>
              {t('klTarget')} <b>{goal}</b>
            </span>
            <span>
              <strong>{t('klEstimate', { count: estimate.toLocaleString(locale) })}</strong>{' '}
              {t('klClicks')}
            </span>
          </div>
          <div role="group" aria-label={t('klTargetChoice')} className="kl-bars">
            {clickRates.map((rate, i) => {
              const rank = i + 1
              const label = t('klPosition', { rank })
              const clicks = estimateClicks(volume, rank)
              const height = rate * 4.4
              return (
                <Button
                  key={rank}
                  variant="ghost"
                  aria-pressed={rank === goal}
                  aria-label={label}
                  title={[
                    label,
                    rate.toLocaleString(locale) + ' %',
                    t('klEstimate', { count: clicks?.toLocaleString(locale) ?? '–' }) +
                      ' ' +
                      t('klClicks'),
                  ].join(' · ')}
                  onClick={() => go('/keyword', { ...search, kwGoal: rank }, true)}
                >
                  <svg aria-hidden="true" viewBox="0 0 42 122" preserveAspectRatio="none">
                    <rect x={0} y={122 - height} width={42} height={height} rx={4} fill="currentColor" />
                  </svg>
                  {rank}
                </Button>
              )
            })}
          </div>
          <p>{t('klScenario')}</p>
        </div>
      )}
    </Panel>
  )
}
export function Scenarios({ row }: { row: Entry }) {
  const { t } = usePage()
  if (row.saved && row.metrics?.volume == null && !row.metrics?.trend.length) {
    return (
      <Panel>
        <div className="feature-pad sub">
          {row.metrics ? t('klSimulationHint') : t('kwNoMeasurement') + ' · ' + t('klSimulationHint')}
        </div>
      </Panel>
    )
  }
  return (
    <div className="kl-scenarios">
      <Demand row={row} />
      <Potential volume={row.metrics?.volume ?? null} />
    </div>
  )
}
