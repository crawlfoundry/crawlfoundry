import type { SourceState } from '@crawlfoundry/contracts/sources'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { VitalMetric, type Vitals } from '@crawlfoundry/contracts/monitoring'
import { displayVital, vitalLimits, vitalRating } from './audit-vitals.ts'
import { VitalDetailView, VitalStatus } from './visitor-vitals.tsx'
import { coreMetrics, vitalLabels } from './visitor-vitals-data.ts'
import { AuditSearch, AuditPages, useAuditSearch, useInsights } from './audit-state.tsx'
import { Badge, Button, Notice, Panel, DataTable } from '@crawlfoundry/ui'
import { usePage, displayDate } from './context.ts'
import { range } from './analytics-labels.ts'
import { SampleInventory } from './audit-examples.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { RequestError } from './api.ts'
import { PerformanceGroups } from './audit-performance-groups.tsx'
import { previousAccount } from './source-measurement.ts'
import { measuredWindow } from './monitor-report-data.ts'

export function useAuditMonitoring(active: boolean) {
  const { site, client } = usePage()
  const enabled = site.modules?.includes('monitoring') === true
  return useSiteQuery(
    ['source', 'monitoring'],
    async (signal) => {
      const value = await client.source('monitoring', signal)
      if (value.workspaceId !== site.workspaceId || value.feature !== 'monitoring')
        throw new RequestError('not_found')
      return value
    },
    active && enabled,
  )
}

export function AuditPerformance({
  run,
  canRefresh = false,
  ...mode
}: {
  source: SourceState['source']
  sample: boolean
  canRefresh?: boolean
  run?: AuditSummary | null
}) {
  const { search } = usePage()
  const data = mode.source?.snapshot
  const vitals = data?.kind === 'traffic' && data.vitals
  const first = vitals
    ? (vitals.details ? VitalMetric.options : coreMetrics).find((metric) => recorded(vitals, metric))
    : undefined
  const selected = VitalMetric.safeParse(search.filter).data ?? first ?? 'lcp'
  return (
    <>
      <BrowserMeasurements {...mode} selected={selected} hasData={!!first} />
      {!mode.sample && mode.source && (
        <PerformanceGroups source={mode.source} canRefresh={canRefresh} metric={selected} />
      )}
      {!mode.sample && run && <HtmlResources run={run} />}
    </>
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

function BrowserMeasurements({
  source,
  sample,
  selected,
  hasData,
}: {
  source: SourceState['source']
  sample: boolean
  selected: VitalMetric
  hasData: boolean
}) {
  const { site, openSite, t, locale, search } = usePage()
  const change = useAuditSearch()
  const available = site.modules?.includes('monitoring')
  const open = available ? (
    <Button
      variant="link"
      icon="right"
      onClick={() => openSite(site, '/uebersicht', { tab: 'besucher' })}
    >
      {t('auVitShow')}
    </Button>
  ) : null
  if (sample)
    return (
      <>
        <Panel title={t('auVitTitle')} tools={open}>
          <p className="audit-foot">{t('auVitSample')}</p>
        </Panel>
        <SampleInventory mode="performance" />
      </>
    )
  const data = source?.snapshot?.kind === 'traffic' ? source.snapshot : null
  const vitals = data?.vitals
  const metrics = vitals?.details ? VitalMetric.options : coreMetrics
  if (!data || !vitals || !hasData || source?.restored || previousAccount(source)) {
    return (
      <Panel>
        <Notice
          title={t('auVitNone')}
          icon="chart"
          description={t(
            !available
              ? 'auVitDisabled'
              : source?.restored
                ? 'auVitRestore'
                : previousAccount(source)
                  ? 'gcAwaitingReport'
                  : source
                    ? 'auVitNoSamples'
                    : 'auVitNoneHint',
          )}
          action={open}
        />
      </Panel>
    )
  }
  const period = measuredWindow(data.current)
  return (
    <>
      {/* Period and freshness stay one quiet line. The figures come first. */}
      <div className="ap-meta">
        <Badge tone="teal">{t('auBrowserData')}</Badge>
        <span>{range(t, locale, period)}</span>
        {source?.fetchedAt && (
          <span className="sub">{t('auUpdated', { date: displayDate(source.fetchedAt, locale) })}</span>
        )}
        <span className="ap-meta-end">{open}</span>
      </div>
      {source?.failure && <Notice tone="amber" icon="warning" title={t('auVitStale')} />}
      <div
        className={'audit-vitals' + (vitals.details ? ' detailed' : '')}
        role="group"
        aria-label={t('auVitMetric')}
      >
        {metrics.map((metric) => {
          const value = vitals[metric]
          const measured = vitalRating(vitals, metric) !== null && value != null
          const detail = vitals.details?.[metric]
          const [good, poor] = vitalLimits[metric]
          const content = (
            <>
              <span className="audit-measure-head">
                <strong>{metric.toUpperCase()}</strong>
                {measured && <VitalStatus metric={metric} value={value} />}
              </span>
              <span className="sub">{t(vitalLabels[metric])}</span>
              {measured ? (
                <strong className="figure">{displayVital(metric, value, locale)}</strong>
              ) : (
                <strong>{t('vvNoValue')}</strong>
              )}
            </>
          )
          return detail ? (
            <Button
              key={metric}
              variant="row"
              className="audit-measure"
              aria-pressed={selected === metric}
              onClick={() => change({ filter: metric, page: search.page })}
            >
              {content}
              <span className="sub">
                {detail.count === null ? t('vvCountUnknown') : t('vvCount', { count: detail.count })}
              </span>
            </Button>
          ) : (
            <Panel key={metric}>
              <div className="audit-body stack compact">
                {content}
                {measured && (
                  <span className="sub">
                    {t('auVitTarget', {
                      good: displayVital(metric, good, locale),
                      poor: displayVital(metric, poor, locale),
                    })}
                  </span>
                )}
              </div>
            </Panel>
          )
        })}
      </div>
      <VitalDetailView metric={selected} vitals={vitals} period={period} />
    </>
  )
}

function HtmlResources({ run }: { run: AuditSummary }) {
  const { t, search, site, openSite, locale } = usePage()
  const update = useAuditSearch()
  const { term, page = 1 } = search
  const query = useInsights(run.auditId, { part: 'inventory', page: String(page), term })
  if (!query.data)
    return (
      <>
        {query.status}
        {page > 1 && <Button onClick={() => update({ page: 1 })}>{t('firstPage')}</Button>}
      </>
    )
  const total = query.data.total
  const stats = query.data.stats
  if (!term && !stats?.technical) return null
  const figures = stats
    ? ([
        ['auImages', stats.images, 'neutral'],
        ['auLazyShort', stats.lazyImages, 'teal'],
        ['auSizeShort', stats.unsizedImages, stats.unsizedImages ? 'amber' : 'teal'],
        ['auAltMissing', stats.missingAlt, stats.missingAlt ? 'amber' : 'teal'],
      ] as const)
    : []
  return (
    <Panel
      className="audit-table audit-resource-hints ax-fit"
      title={t('auCaptureHtml')}
      tools={
        <Button
          variant="link"
          onClick={() =>
            openSite(site, '/audit', {
              ansicht: 'urls',
              report: run.auditId,
              auditLens: 'technical',
              term,
            })
          }
        >
          {t('auOpenTech')}
        </Button>
      }
    >
      {figures.length > 0 && (
        <dl className="ap-figures">
          {figures.map(([label, value, tone]) => (
            <div key={label} className={tone}>
              <dt>{t(label)}</dt>
              <dd>{value.toLocaleString(locale)}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="toolbar audit-controls">
        <AuditSearch key={term ?? ''} label={t('auPathSearch')} />
        <span className="sub">{t('auTechCrawlTime', { date: displayDate(run.checkedAt, locale) })}</span>
      </div>
      <DataTable
        caption={t('auCaptureHtml')}
        rows={query.data.rows}
        identify={(row) => row.urlId}
        empty={<Notice title={t('noHits')} />}
        columns={[
          {
            id: 'path',
            title: 'URL',
            mobile: true,
            display: (row) => (
              <Button
                variant="link"
                className="audit-url"
                aria-label={t('inspectPage') + ' · ' + row.path}
                onClick={() =>
                  openSite(site, '/audit', {
                    ansicht: 'urls',
                    report: run.auditId,
                    url: row.urlId,
                    auditLens: 'technical',
                    term,
                    page,
                  })
                }
              >
                <bdi>{row.path}</bdi>
              </Button>
            ),
          },
          {
            id: 'images',
            title: t('auImages'),
            numeric: true,
            mobile: true,
            display: (row) => row.facts?.technical?.images ?? '–',
          },
          {
            id: 'unsized',
            title: t('auSizeShort'),
            mobile: true,
            numeric: true,
            display: (row) => row.facts?.technical?.unsizedImages ?? '–',
          },
          {
            id: 'lazy',
            title: t('auLazyShort'),
            numeric: true,
            display: (row) => row.facts?.technical?.lazyImages ?? '–',
          },
          {
            id: 'scripts',
            title: t('auScripts'),
            numeric: true,
            display: (row) => row.facts?.technical?.scripts ?? '–',
          },
          {
            id: 'css',
            title: t('auStylesShort'),
            numeric: true,
            display: (row) => row.facts?.technical?.stylesheets ?? '–',
          },
        ]}
      />
      <AuditPages total={total} />
    </Panel>
  )
}
