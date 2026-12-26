import type { SourceState } from '@crawlfoundry/contracts/sources'
import { VitalMetric, type Vitals } from '@crawlfoundry/contracts/monitoring'
import { Badge, Button, Notice, Panel } from '@crawlfoundry/ui'
import { displayVital, vitalRating } from './audit-vitals.ts'
import { VitalDetailView, VitalStatus } from './visitor-vitals.tsx'
import { coreMetrics, vitalLabels } from './visitor-vitals-data.ts'
import { useAuditSearch } from './audit-state.tsx'
import { usePage, displayDate } from './context.ts'
import { range } from './analytics-labels.ts'
import { PerformanceGroups } from './audit-performance-groups.tsx'
import { previousAccount } from './source-measurement.ts'
import { measuredWindow } from './monitor-report-data.ts'

// Whether the connected website measures its own visitors already.
export const measuresVisitors = (source: SourceState['source'] | undefined) => {
  const data = source?.snapshot?.kind === 'traffic' ? source.snapshot : null
  return (
    !!data?.vitals &&
    !source?.restored &&
    !previousAccount(source) &&
    VitalMetric.options.some((metric) => recorded(data.vitals as Vitals, metric))
  )
}

function recorded(vitals: Vitals, metric: VitalMetric) {
  if (vitalRating(vitals, metric)) return true
  const samples = vitals.details?.[metric]
  return (
    samples &&
    samples.count !== 0 &&
    (samples.devices?.length || samples.daily?.some((day) => day.p75 !== null))
  )
}

// Visitor field data is optional. It appears only when the connected monitoring has samples.
export function FieldData({
  source,
  canRefresh,
}: {
  source: SourceState['source']
  canRefresh: boolean
}) {
  const { site, openSite, t, locale, search } = usePage()
  const change = useAuditSearch()
  const data = source?.snapshot?.kind === 'traffic' ? source.snapshot : null
  const vitals = data?.vitals
  const metrics = vitals?.details ? VitalMetric.options : coreMetrics
  const first = vitals ? metrics.find((metric) => recorded(vitals, metric)) : undefined
  if (!data || !vitals || !first || source?.restored || previousAccount(source)) {
    if (!site.modules?.includes('monitoring')) return null
    // Three states: no source, a source without Web Vitals yet, measurements (below).
    const connected = !!source && !source.restored && !previousAccount(source)
    return (
      <Panel
        className="pf-quiet"
        title={t('auBrowserData')}
        tools={
          <Badge tone={connected ? 'blue' : 'neutral'}>
            {t(connected ? 'pfFieldConnected' : 'pfFieldDisconnected')}
          </Badge>
        }
      >
        <p className="sub">
          {t(connected ? 'auVitNoSamples' : 'auVitNoneHint')}{' '}
          <Button variant="link" onClick={() => openSite(site, '/uebersicht', { tab: 'besucher' })}>
            {t(connected ? 'auVitShow' : 'msMonitorSetup')}
          </Button>
        </p>
      </Panel>
    )
  }
  const selected = VitalMetric.safeParse(search.filter).data ?? first
  const period = measuredWindow(data.current)
  return (
    // A plain panel: a link inside a summary would nest two controls.
    <section className="panel pf-field">
      <header className="panel-title">
        <h2>{t('pfField')}</h2>
        <span className="sub">
          {range(t, locale, period)}
          {source?.fetchedAt && ' · ' + t('auUpdated', { date: displayDate(source.fetchedAt, locale) })}
        </span>
        <Button
          variant="link"
          icon="right"
          onClick={() => openSite(site, '/uebersicht', { tab: 'besucher' })}
        >
          {t('auVitShow')}
        </Button>
      </header>
      <div className="stack compact pf-field-body">
        {source?.failure && <Notice tone="amber" icon="warning" title={t('auVitStale')} />}
        <div
          className={'audit-vitals' + (vitals.details ? ' detailed' : '')}
          role="group"
          aria-label={t('auVitMetric')}
        >
          {metrics.map((metric) => {
            const value = vitals[metric]
            const measured = vitalRating(vitals, metric) !== null && value != null
            return (
              <Button
                key={metric}
                variant="row"
                className="audit-measure"
                aria-pressed={selected === metric}
                onClick={() => change({ filter: metric, page: search.page })}
              >
                <span className="audit-measure-head">
                  <strong>{metric.toUpperCase()}</strong>
                  {measured && <VitalStatus metric={metric} value={value} />}
                </span>
                <span className="sub">{t(vitalLabels[metric])}</span>
                <strong className="figure">
                  {measured ? displayVital(metric, value, locale) : t('vvNoValue')}
                </strong>
              </Button>
            )
          })}
        </div>
        <VitalDetailView metric={selected} vitals={vitals} period={period} />
        {source && <PerformanceGroups source={source} canRefresh={canRefresh} metric={selected} />}
      </div>
    </section>
  )
}
