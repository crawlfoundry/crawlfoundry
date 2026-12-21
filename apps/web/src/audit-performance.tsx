import { useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import { VitalMetric, type Vitals } from '@crawlfoundry/contracts/monitoring'
import {
  labPages,
  performancePageSize,
  type LabMeasurement,
  type PerformanceRow,
  type PerformanceSummary,
} from '@crawlfoundry/contracts/audit-performance'
import { Badge, Button, DataTable, Notice, Panel, Segments, Select, State } from '@crawlfoundry/ui'
import { displayVital, vitalRating } from './audit-vitals.ts'
import { VitalDetailView, VitalStatus } from './visitor-vitals.tsx'
import { coreMetrics, vitalLabels } from './visitor-vitals-data.ts'
import { useAuditSearch } from './audit-state.tsx'
import { usePage, displayDate } from './context.ts'
import { range } from './analytics-labels.ts'
import { errorLabel, RequestError } from './api.ts'
import { useSiteQuery } from './feature-state.tsx'
import { PerformanceGroups } from './audit-performance-groups.tsx'
import { previousAccount } from './source-measurement.ts'
import { measuredWindow } from './monitor-report-data.ts'
import { Columns, Meter, type Slice, type Tone } from './audit-statistics-charts.tsx'
import {
  distributionColumns,
  duration,
  Scatter,
  size,
  SplitBar,
  Timeline,
} from './audit-performance-charts.tsx'
import {
  cls,
  metricTone,
  phaseRows,
  QueryState,
  scoreTone,
  TransferRows,
  usePerformance,
  type Perf,
} from './audit-performance-lab.tsx'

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

type Sort = 'elapsed' | 'html' | 'blocking' | 'resources' | 'score' | 'lcp' | 'path'
type Table = { lab: boolean; sort: Sort; page: number }
const view = 25

export function AuditPerformance({
  run,
  source,
  canRefresh = false,
}: {
  source: SourceState['source']
  canRefresh?: boolean
  run?: AuditSummary | null
}) {
  const { t } = usePage()
  const summary = usePerformance(run?.auditId as AuditId, { part: 'summary' }, !!run)
  const [table, setTable] = useState<Table>({ lab: false, sort: 'elapsed', page: 1 })
  // Field data of the connected website needs no crawl, so it shows before the first run.
  if (!run)
    return (
      <div className="stack as-root pf-root">
        <FieldData source={source} canRefresh={canRefresh} />
      </div>
    )
  const missing = summary.error instanceof RequestError && summary.error.code === 'not_found'
  const data = summary.data?.summary
  return (
    <div className="stack as-root pf-root">
      {missing || (data && !data.recorded && !data.lab.measured) ? (
        <>
          <Quiet text={t('pfNoData')} />
          <FieldData source={source} canRefresh={canRefresh} />
        </>
      ) : !data ? (
        <QueryState query={summary} />
      ) : (
        <>
          <Lab auditId={run.auditId} summary={data} show={setTable} />
          <FieldData source={source} canRefresh={canRefresh} />
          <AllPages summary={data} />
          <PageTable auditId={run.auditId} summary={data} table={table} change={setTable} />
        </>
      )}
    </div>
  )
}

function Quiet({ text, badge }: { text: string; badge?: { label: string; tone: Tone } }) {
  return (
    <Panel className="pf-quiet">
      <p className="sub">
        {badge && <Badge tone={badge.tone}>{badge.label}</Badge>} {text}
      </p>
    </Panel>
  )
}

function SampleSize() {
  const { t, client, site } = usePage()
  const settings = useSiteQuery(['audit-performance-settings'], (signal) =>
    client.performanceSettings(signal),
  )
  const [failure, setFailure] = useState<unknown>()
  const [saving, setSaving] = useState(false)
  const value = settings.data?.labPages
  if (!value || settings.data?.workspaceId !== site.workspaceId) return null
  const choices = [...new Set([1, 5, 10, 20, 50, labPages.maximum, value])].sort((a, b) => a - b)
  return (
    <span className="pf-sample">
      <span className="sub">{t('pfSampleSize')}</span>
      <Select
        label={t('pfSampleSize')}
        disabled={saving || !site.canStart}
        value={String(value)}
        options={choices.map((n) => ({ value: String(n), label: t('pfSamplePages', { count: n }) }))}
        change={(next) => {
          setSaving(true)
          setFailure(undefined)
          client
            .savePerformanceSettings(Number(next))
            .then(() => settings.refetch())
            .catch((error: unknown) => setFailure(error))
            .finally(() => setSaving(false))
        }}
      />
      {failure !== undefined && <span className="sub">{t(errorLabel(failure))}</span>}
    </span>
  )
}

const labMetrics = [
  ['lcp', 'LCP'],
  ['tbt', 'TBT'],
  ['cls', 'CLS'],
  ['fcp', 'FCP'],
  ['ttfb', 'TTFB'],
] as const

function Lab({
  auditId,
  summary,
  show,
}: {
  auditId: AuditId
  summary: PerformanceSummary
  show: (table: Table) => void
}) {
  const { t, locale } = usePage()
  const lab = summary.lab
  // Sample and profile belong to the score card, the browser only to its hover text.
  // Until the first page is measured the lab cards keep their place and show the progress.
  const working = lab.state === 'pending' || lab.state === 'queued' || lab.state === 'running'
  if (!lab.measured)
    return (
      <div className="ax-figures ax-page-figures pf-kpis pf-waiting">
        <div
          className={'ax-figure ' + (working ? 'blue' : lab.state === 'disabled' ? 'neutral' : 'amber')}
        >
          <strong>
            {working
              ? (lab.measured + lab.failed).toLocaleString(locale) +
                ' / ' +
                lab.pages.toLocaleString(locale)
              : '–'}
          </strong>
          <span>{t(working ? 'pfLabProgress' : `pfState_${lab.state}`)}</span>
          {working && <Meter value={lab.measured + lab.failed} total={lab.pages} tone="blue" />}
        </div>
        {labMetrics.map(([key, label]) => (
          <div key={key} className="ax-figure neutral">
            <strong>–</strong>
            <span>
              {label} · {t('pfMedian')}
            </span>
          </div>
        ))}
      </div>
    )
  const format = (key: (typeof labMetrics)[number][0], value: number | null) =>
    key === 'cls' ? cls(value, locale) : duration(value, locale)
  return (
    <>
      <div className="ax-figures ax-page-figures pf-kpis">
        <Button
          variant="ghost"
          className={'ax-figure ' + scoreTone(lab.score)}
          title={[
            t('pfMeasured', { measured: lab.measured, total: lab.pages, failed: lab.failed }),
            t('pfProfile'),
            lab.browser,
          ]
            .filter(Boolean)
            .join(' · ')}
          onClick={() => show({ lab: true, sort: 'score', page: 1 })}
        >
          <strong>{lab.score ?? '–'}</strong>
          <span>{t('pfScore')}</span>
          {lab.status && <small className="pf-rating">{t(`pfRating_${lab.status}`)}</small>}
          <small className="sub">
            {t('pfSampleShort', { measured: lab.measured, total: lab.pages })}
          </small>
        </Button>
        {labMetrics.map(([key, label]) => {
          const d = lab[key]
          return (
            <Button
              key={key}
              variant="ghost"
              className={'ax-figure ' + metricTone(key, d.median)}
              onClick={() => show({ lab: true, sort: key === 'lcp' ? 'lcp' : 'score', page: 1 })}
            >
              <strong>{format(key, d.median)}</strong>
              <span>
                {label} · {t('pfMedian')}
              </span>
              <SplitBar
                data={d}
                names={{
                  title: label,
                  good: t('pfRating_good'),
                  improve: t('pfRating_improve'),
                  poor: t('pfRating_poor'),
                }}
                label={t('pfSplit', {
                  good: d.counts[0] ?? 0,
                  improve: d.counts[1] ?? 0,
                  poor: d.measured - (d.counts[0] ?? 0) - (d.counts[1] ?? 0),
                })}
              />
            </Button>
          )
        })}
      </div>
      <LabCharts auditId={auditId} />
    </>
  )
}

const scoreBuckets = [
  { key: 'poor', label: '0–49', min: 0, max: 49, tone: 'red' },
  { key: 'low', label: '50–69', min: 50, max: 69, tone: 'amber' },
  { key: 'mid', label: '70–89', min: 70, max: 89, tone: 'amber' },
  { key: 'good', label: '90–100', min: 90, max: 100, tone: 'teal' },
] as const

function useLabDetails(auditId: AuditId, rows: PerformanceRow[]) {
  const { client, site, generation, search } = usePage()
  const device = search.device === 'desktop' ? { device: 'desktop' as const } : {}
  return useQueries({
    queries: rows.map((row) => ({
      queryKey: [
        'feature',
        generation,
        site.workspaceId,
        site.accessRevision,
        site.revision,
        'audit-performance',
        auditId,
        { part: 'page', urlId: row.urlId, ...device },
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        client.performance(auditId, { part: 'page', urlId: row.urlId, ...device }, signal),
      gcTime: 0,
      retry: false,
    })),
  })
}

function LabCharts({ auditId }: { auditId: AuditId }) {
  const { t, locale, site, openSite, search } = usePage()
  const pages = usePerformance(auditId, { part: 'pages', lab: '1', sort: 'score' })
  const summary = usePerformance(auditId, { part: 'summary' })
  const rows = (pages.data?.rows ?? []).filter((row) => row.lab?.state === 'measured')
  const details = useLabDetails(auditId, rows)
  if (!pages.data) return <QueryState query={pages} />
  const measured = details.flatMap((query) =>
    query.data?.part === 'page' && query.data.detail?.state === 'measured'
      ? [{ row: query.data.row, detail: query.data.detail }]
      : [],
  )
  const loading = details.some((query) => query.isPending)
  const open = (urlId: UrlId) => () =>
    openSite(site, '/audit', {
      ansicht: 'urls',
      report: auditId,
      url: urlId,
      auditDetail: 'performance',
    })
  const scores: Slice[] = scoreBuckets.map((bucket) => ({
    key: bucket.key,
    label: bucket.label,
    short: bucket.label,
    tone: bucket.tone,
    value: rows.filter((row) => {
      const score = row.lab?.score
      return score != null && score >= bucket.min && score <= bucket.max
    }).length,
  }))
  // LCP against the page weight, every byte the lab transferred for the page.
  const dots = rows.flatMap((row) =>
    row.lab?.lcp != null && row.lab.weight != null
      ? [
          {
            key: row.urlId,
            x: row.lab.weight / 1024,
            y: row.lab.lcp / 1000,
            tone: scoreTone(row.lab.score),
            tip: {
              title: row.path,
              rows: [
                { label: 'LCP', value: duration(row.lab.lcp, locale), tone: scoreTone(row.lab.score) },
                { label: t('pfTransfer'), value: size(row.lab.weight, locale) },
                { label: t('pfScore'), value: String(row.lab.score ?? '–') },
              ],
            },
            open: open(row.urlId),
          },
        ]
      : [],
  )
  const phased = measured.flatMap(({ detail }) => (detail.lcpPhases ? [detail.lcpPhases] : []))
  const mean = (pick: (p: NonNullable<LabMeasurement['lcpPhases']>) => number) =>
    phased.length ? Math.round(phased.reduce((sum, p) => sum + pick(p), 0) / phased.length) : 0
  const phases = phaseRows(
    {
      ttfb: mean((p) => p.ttfb),
      loadDelay: mean((p) => p.loadDelay),
      loadDuration: mean((p) => p.loadDuration),
      renderDelay: mean((p) => p.renderDelay),
    },
    t,
  )
  // Mean bytes per measured page by resource type, from the run summary.
  const average = summary.data?.summary.lab.transfer ?? null
  const meanOf = (pick: (detail: LabMeasurement) => number) =>
    measured.length
      ? Math.round(measured.reduce((sum, { detail }) => sum + pick(detail), 0) / measured.length)
      : null
  const bytes = average
    ? Object.entries(average)
        .filter(([key, value]) => key !== 'total' && value > 0)
        .map(([key, value]) => ({
          key: key as Exclude<keyof LabMeasurement['transfer'], 'total'>,
          value,
          tone: typeTone[key] ?? 'neutral',
        }))
        .sort((a, b) => b.value - a.value)
    : []
  // Rule set 13. A desktop view without a full desktop pass says so once.
  const desktopState = search.device === 'desktop' ? summary.data?.summary.lab.desktop : undefined
  return (
    <>
      {desktopState && desktopState !== 'measured' && (
        <Notice icon="audit" tone="blue" title={t(`dvLabDesktop_${desktopState}`)} />
      )}
      <div className="as-grid three">
        <Panel className="as-distribution" title={t('pfScoreSpread')}>
          <Columns rows={scores} total={rows.length} label={t('pfScoreSpread')} />
        </Panel>
        <Panel
          className="as-distribution"
          title={t('pfScatter')}
          tools={<span className="as-tools sub">{t('pfScatterAxes')}</span>}
        >
          <Scatter
            dots={dots}
            label={t('pfScatter')}
            x={{ label: t('pfWeightKb'), format: (v) => v.toLocaleString(locale) }}
            y={{ label: 'LCP s', format: (v) => v.toLocaleString(locale) }}
          />
        </Panel>
        <Panel
          className="as-distribution"
          title={t('pfBytesMean')}
          tools={average && <span className="as-tools sub">{size(average.total, locale)}</span>}
        >
          {average ? (
            <TransferRows rows={bytes} total={average.total} />
          ) : (
            <p className="as-empty sub">{t(summary.data ? 'pfNoTransfer' : 'loading')}</p>
          )}
        </Panel>
      </div>
      <div className="as-grid wide">
        <Blocking measured={measured} open={open} />
        <Panel
          className="as-distribution"
          title={t('pfPhases')}
          tools={<span className="as-tools sub">{t('pfMeanOf', { count: phased.length })}</span>}
        >
          {phased.length ? (
            <Timeline phases={phases} label={t('pfPhases')} />
          ) : (
            <p className="as-empty sub">{t(loading ? 'loading' : 'pfNoPhases')}</p>
          )}
          <h3 className="as-label-head">{t('pfMainMean')}</h3>
          <div className="ax-figures pf-figures pf-mini">
            {(
              [
                [
                  t('pfMainThread'),
                  duration(
                    meanOf((d) => d.mainThread.total),
                    locale,
                  ),
                ],
                [
                  t('pfMainScriptShort'),
                  duration(
                    meanOf((d) => d.mainThread.script),
                    locale,
                  ),
                ],
                [
                  t('pfMainLayoutShort'),
                  duration(
                    meanOf((d) => d.mainThread.layout + d.mainThread.style),
                    locale,
                  ),
                ],
                [t('pfLongTasks'), (meanOf((d) => d.longTasks) ?? '–').toLocaleString(locale)],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="ax-figure">
                <strong>{value}</strong>
                <span>{label}</span>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </>
  )
}

const typeTone: Record<string, Tone> = {
  document: 'blue',
  script: 'amber',
  stylesheet: 'purple',
  image: 'teal',
  font: 'red',
}

function Blocking({
  measured,
  open,
}: {
  measured: { row: PerformanceRow; detail: LabMeasurement }[]
  open: (urlId: UrlId) => () => void
}) {
  const { t, locale } = usePage()
  const byPath = new Map<
    string,
    { path: string; type: string; pages: number; ms: number[]; bytes: number; first: UrlId }
  >()
  for (const { row, detail } of measured)
    for (const item of detail.diagnostics.renderBlocking) {
      if (!item.path) continue
      const entry = byPath.get(item.path) ?? {
        path: item.path,
        type: item.type,
        pages: 0,
        ms: [],
        bytes: item.bytes,
        first: row.urlId,
      }
      entry.pages++
      entry.ms.push(item.ms)
      byPath.set(item.path, entry)
    }
  const rows = [...byPath.values()]
    .map((entry) => ({
      ...entry,
      median: entry.ms.toSorted((a, b) => a - b)[Math.floor((entry.ms.length - 1) / 2)] ?? 0,
    }))
    .sort((a, b) => b.pages - a.pages || b.median - a.median)
    .slice(0, 6)
  return (
    <Panel
      className="as-distribution audit-table pf-blocking"
      title={t('pfBlockingTitle')}
      tools={<span className="as-tools sub">{t('pfOfSample', { count: measured.length })}</span>}
    >
      <DataTable
        caption={t('pfBlockingTitle')}
        rows={rows}
        identify={(row) => row.path}
        empty={<p className="as-empty sub">{t('pfNoBlocking')}</p>}
        columns={[
          {
            id: 'path',
            title: t('pfResource'),
            mobile: true,
            display: (row) => (
              <Button
                variant="link"
                className="audit-url"
                title={row.path + ' · ' + t(`pfKind_${row.type as 'script'}`)}
                onClick={open(row.first)}
              >
                <bdi>{row.path}</bdi>
              </Button>
            ),
          },
          {
            id: 'pages',
            title: t('auditPages'),
            numeric: true,
            mobile: true,
            display: (row) => row.pages,
          },
          {
            id: 'ms',
            title: t('pfDelay'),
            numeric: true,
            display: (row) => duration(row.median, locale),
          },
          { id: 'bytes', title: t('pfSize'), numeric: true, display: (row) => size(row.bytes, locale) },
        ]}
      />
    </Panel>
  )
}

function AllPages({ summary }: { summary: PerformanceSummary }) {
  const { t, locale } = usePage()
  if (!summary.recorded) return null
  const resources = summary.resources
  const resourceRows: Slice[] = (
    [
      ['scripts', 'JS', 'amber'],
      ['inlineScripts', 'Inline JS', 'amber'],
      ['stylesheets', 'CSS', 'purple'],
      ['images', 'IMG', 'teal'],
      ['fonts', 'Font', 'red'],
      ['thirdParty', '3P', 'blue'],
      ['preloads', 'Preload', 'neutral'],
    ] as const
  ).map(([key, short, tone]) => ({
    key,
    label: t(`pfRes_${key}`),
    short,
    tone,
    value: Math.round((resources[key] ?? 0) * 10) / 10,
  }))
  const templateTop = Math.max(1, ...summary.templates.map((row) => row.elapsed ?? 0))
  return (
    <>
      <div className="as-grid three">
        <Panel
          className="as-distribution"
          title={t('pfResponse')}
          tools={
            <span className="as-tools sub">
              {t('pfMedianP75', {
                median: duration(summary.elapsed.median, locale),
                p75: duration(summary.elapsed.p75, locale),
              })}
            </span>
          }
        >
          <Columns
            label={t('pfResponse')}
            total={summary.elapsed.measured}
            rows={distributionColumns(summary.elapsed, (v) => duration(v, locale), [
              'teal',
              'blue',
              'amber',
              'red',
              'red',
            ])}
          />
        </Panel>
        <Panel
          className="as-distribution"
          title={t('pfHtml')}
          tools={
            <span className="as-tools sub">
              {t('pfMedianP75', {
                median: size(summary.htmlBytes.median, locale),
                p75: size(summary.htmlBytes.p75, locale),
              })}
            </span>
          }
        >
          <Columns
            label={t('pfHtml')}
            total={summary.htmlBytes.measured}
            rows={distributionColumns(summary.htmlBytes, (v) => Math.round(v / 1000) + ' KB', [
              'teal',
              'teal',
              'blue',
              'amber',
              'red',
            ])}
          />
        </Panel>
        <Panel
          className="as-distribution"
          title={t('pfBlockingPages')}
          tools={
            <span className="as-tools sub">
              {t('pfMedianValue', { value: summary.blocking.median ?? '–' })}
            </span>
          }
        >
          <Columns
            label={t('pfBlockingPages')}
            total={summary.blocking.measured}
            rows={distributionColumns(summary.blocking, (v) => v.toLocaleString(locale), [
              'teal',
              'teal',
              'amber',
              'amber',
              'red',
            ])}
          />
        </Panel>
      </div>
      <div className="as-grid split">
        <Panel className="as-distribution" title={t('pfResourcesMean')}>
          <Columns rows={resourceRows} total={0} label={t('pfResourcesMean')} />
        </Panel>
        <Panel className="as-distribution audit-table" title={t('pfTemplates')}>
          <ul className="as-breakdown bars pf-templates">
            {summary.templates.slice(0, 8).map((row) => (
              <li key={row.template}>
                <span className="as-label" title={row.template}>
                  <bdi>{row.template}</bdi>
                </span>
                <svg
                  className="as-meter blue"
                  viewBox="0 0 100 6"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <rect className="track" width="100" height="6" rx="3" />
                  <rect
                    width={Math.max(2, (100 * (row.elapsed ?? 0)) / templateTop)}
                    height="6"
                    rx="3"
                  />
                </svg>
                <span className="as-share">{t('pfPagesCount', { count: row.pages })}</span>
                <span className="as-count">{duration(row.elapsed, locale)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </>
  )
}

function PageTable({
  auditId,
  summary,
  table,
  change,
}: {
  auditId: AuditId
  summary: PerformanceSummary
  table: Table
  change: (table: Table) => void
}) {
  const { t, locale, site, openSite } = usePage()
  const query = usePerformance(auditId, {
    part: 'pages',
    sort: table.sort,
    page: String(Math.floor(((table.page - 1) * view) / performancePageSize) + 1),
    ...(table.lab ? { lab: '1' as const } : {}),
  })
  const data: Perf<'pages'> | undefined = query.data
  // The server pages by 100. The view shows 25 rows, so the pager stays on screen.
  const offset = ((table.page - 1) * view) % performancePageSize
  const shown = data?.rows.slice(offset, offset + view) ?? []
  const pages = data ? Math.max(1, Math.ceil(data.total / view)) : 1
  const sortable = (id: Sort) => ({ sort: () => 0, sortLabel: t('pfSortBy') + ' ' + id })
  const lab = (row: PerformanceRow) => (row.lab?.state === 'measured' ? row.lab : null)
  return (
    <Panel className="table-panel audit-table pf-table" title={t('pfByUrl')}>
      <div className="toolbar audit-controls audit-filterbar">
        <Segments
          label={t('pfByUrl')}
          value={table.lab ? 'lab' : 'all'}
          options={[
            { value: 'all', label: t('pfAllPages', { count: summary.pages }) },
            // An installation without a lab browser has no lab pages to filter.
            ...(summary.lab.state === 'disabled'
              ? []
              : [
                  {
                    value: 'lab' as const,
                    label: t('pfLabPages', { count: summary.lab.measured + summary.lab.failed }),
                  },
                ]),
          ]}
          change={(value) =>
            change({
              lab: value === 'lab',
              sort: value === 'lab' && table.sort === 'elapsed' ? 'score' : table.sort,
              page: 1,
            })
          }
        />
        <SampleSize />
        {data && (
          <span className="sub audit-filterbar-end">
            {t('pfRange', {
              from: data.total ? (table.page - 1) * view + 1 : 0,
              to: (table.page - 1) * view + shown.length,
              total: data.total,
            })}
          </span>
        )}
      </div>
      {!data ? (
        <QueryState query={query} />
      ) : (
        <DataTable
          caption={t('pfByUrl')}
          rows={shown}
          identify={(row) => row.urlId}
          empty={<State title={t('noHits')} />}
          serverSort={{
            column: table.sort,
            descending: table.sort !== 'path',
            change: (column) => change({ ...table, sort: column as Sort, page: 1 }),
          }}
          columns={[
            {
              id: 'path',
              title: 'URL',
              mobile: true,
              ...sortable('path'),
              display: (row) => (
                <Button
                  variant="link"
                  className="audit-url"
                  title={row.path}
                  onClick={() =>
                    openSite(site, '/audit', {
                      ansicht: 'urls',
                      report: auditId,
                      url: row.urlId,
                      auditDetail: 'performance',
                    })
                  }
                >
                  <bdi>{row.path}</bdi>
                </Button>
              ),
            },
            {
              id: 'elapsed',
              title: t('pfResponseShort'),
              numeric: true,
              mobile: true,
              ...sortable('elapsed'),
              display: (row) => duration(row.elapsed, locale),
            },
            {
              id: 'html',
              title: 'HTML',
              numeric: true,
              ...sortable('html'),
              display: (row) => size(row.htmlBytes, locale),
            },
            {
              id: 'blocking',
              title: t('pfBlockingShort'),
              numeric: true,
              ...sortable('blocking'),
              display: (row) =>
                row.resources ? row.resources.blockingScripts + row.resources.blockingStyles : '–',
            },
            {
              id: 'score',
              title: t('pfScoreShort'),
              numeric: true,
              mobile: true,
              ...sortable('score'),
              display: (row) => {
                const value = lab(row)
                if (row.lab?.state === 'failed') return <Badge tone="amber">{t('pfFailedShort')}</Badge>
                return value?.score != null ? (
                  <span
                    className={'pf-score ' + scoreTone(value.score)}
                    // A measurement taken over from an earlier run names its time.
                    title={
                      value.measuredAt
                        ? t('pfMeasuredAt', { date: displayDate(value.measuredAt, locale) })
                        : undefined
                    }
                  >
                    {value.score}
                  </span>
                ) : (
                  '–'
                )
              },
            },
            {
              id: 'lcp',
              title: 'LCP',
              numeric: true,
              ...sortable('lcp'),
              display: (row) => {
                const value = lab(row)?.lcp
                return value == null ? (
                  '–'
                ) : (
                  <span className={'pf-score ' + metricTone('lcp', value)}>
                    {duration(value, locale)}
                  </span>
                )
              },
            },
            {
              id: 'tbt',
              title: 'TBT',
              numeric: true,
              display: (row) => {
                const value = lab(row)?.tbt
                return value == null ? (
                  '–'
                ) : (
                  <span className={'pf-score ' + metricTone('tbt', value)}>
                    {duration(value, locale)}
                  </span>
                )
              },
            },
            {
              id: 'cls',
              title: 'CLS',
              numeric: true,
              display: (row) => {
                const value = lab(row)?.cls
                return value == null ? (
                  '–'
                ) : (
                  <span className={'pf-score ' + metricTone('cls', value)}>{cls(value, locale)}</span>
                )
              },
            },
          ]}
        />
      )}
      {pages > 1 && (
        <div className="toolbar audit-pagination">
          <Button
            icon="left"
            disabled={table.page <= 1}
            onClick={() => change({ ...table, page: table.page - 1 })}
          >
            {t('back')}
          </Button>
          <span className="sub">{t('pfPageOf', { page: table.page, pages })}</span>
          <Button
            icon="right"
            disabled={table.page >= pages}
            onClick={() => change({ ...table, page: table.page + 1 })}
          >
            {t('next')}
          </Button>
        </div>
      )}
    </Panel>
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
function FieldData({ source, canRefresh }: { source: SourceState['source']; canRefresh: boolean }) {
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
