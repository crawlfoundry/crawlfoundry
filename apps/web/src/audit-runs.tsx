import type { AuditId } from '@crawlfoundry/contracts/access'
import type { RunSnapshot } from '@crawlfoundry/contracts/audit-insights'
import { Badge, Button, CardEmpty, DataTable, type Column } from '@crawlfoundry/ui'
import { underway, usePage } from './context.ts'
import { Jobs, Status } from './dashboard.tsx'
import type { useJobList } from './job-list.tsx'
import { useInsights } from './audit-state.tsx'
import { useAuditStats } from './audit-statistics-data.tsx'
import { auditSourceLabel, coverageLabel } from './audit-source.ts'
import { runEnd, span, useCrawlHistory, useCrawlLog } from './audit-crawl.tsx'
import { duration } from './audit-performance-charts.tsx'
import type { Operation } from '@crawlfoundry/contracts/audit'
import type { Locale, Translate } from './messages.ts'
import { euro } from './order-money.tsx'

type List = Pick<ReturnType<typeof useJobList>, 'rows' | 'paged'>
type Job = List['rows'][number]
type Row = { job: Job; run: RunSnapshot | undefined }

// What a priced crawl cost, e.g. "1.250 Seiten · 2,50 € berechnet". Free runs show nothing.
export function crawlChargeText(
  { crawlCharge: charge }: Pick<Operation, 'crawlCharge'>,
  t: Translate,
  locale: Locale,
) {
  if (!charge) return undefined
  return [
    charge.pages === null ? null : t('crRunPages', { count: charge.pages }),
    charge.chargedCents === null
      ? t('crHeld', { amount: euro(charge.maximumCents, locale) })
      : t('crCharged', { amount: euro(charge.chargedCents, locale) }),
    // Only once the reservation failed for want of balance. A finished run
    // briefly has no reservation before the measurement is queued.
    charge.lighthouse?.skipped ? t('crLabSkipped') : null,
  ]
    .filter(Boolean)
    .join(' · ')
}
export const auditTime = (value: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(value)
export function AuditRuns({ rows, paged }: List) {
  const ids = rows.flatMap((job) => (job.status === 'completed' && job.auditId ? [job.auditId] : []))
  if (!ids[0]) return <Jobs rows={rows} paged={paged} />
  return <RunTable rows={rows} paged={paged} target={ids[0]} ids={ids.join(',')} />
}
// Median response time of one run, separate from the run duration.
function MedianResponse({ auditId }: { auditId: AuditId }) {
  const { locale } = usePage()
  const data = useCrawlLog({ part: 'timeline', auditId }).data
  return data?.median == null ? '–' : duration(data.median, locale)
}
function RunTable({ rows, paged, target, ids }: List & { target: AuditId; ids: string }) {
  const { t, locale, site, openSite, search } = usePage()
  const query = useInsights(target, { part: 'runs', ids })
  const series = useAuditStats({ part: 'series' })
  const history = useCrawlHistory()
  // Keep the basic job list usable with servers that predate the batch route.
  if (!query.data) return <Jobs rows={rows} paged={paged} />
  const results = new Map(query.data.runs.map((run) => [run.operationId, run]))
  const jobs: Row[] = rows.map((job) => {
    const result = results.get(job.operationId)
    return { job, run: result?.auditId === job.auditId ? result : undefined }
  })
  // Runs with another page limit than the newest one count a different scope.
  const newestLimit = jobs.find((row) => row.run)?.run?.pageLimit
  // How each run ended, from the stored run sizes of the series.
  const ends = new Map(
    (series.data?.runs ?? []).flatMap((point) => (point.extent ? [[point.auditId, point.extent]] : [])),
  )
  const open = (job: Job) =>
    openSite(site, '/lauf', { from: 'history', job: job.operationId, position: search.position })
  const stored = (job: Job) => (job.auditId ? history.get(job.auditId) : undefined)
  const value = (run: RunSnapshot | undefined, metric: 'urls' | 'warning' | 'error') =>
    !run
      ? '–'
      : (metric === 'urls'
          ? run.pagesChecked
          : metric === 'warning'
            ? run.warningCount
            : run.findingCount - run.warningCount
        ).toLocaleString(locale)
  const columns: Column<Row>[] = [
    {
      id: 'time',
      title: t('started'),
      mobile: true,
      sort: (r) => r.job.createdAt,
      display: ({ job, run }) => (
        <div className="audit-run-id">
          <Button variant="link" onClick={() => open(job)}>
            {auditTime(job.createdAt, locale)}
          </Button>
          {(run || job.crawlCharge) && (
            <span className="sub">
              {[
                run && t(auditSourceLabel(run.source, site.origin, run.publicHttps, run.renderFallback)),
                crawlChargeText(job, t, locale),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
        </div>
      ),
    },
    {
      id: 'status',
      title: t('status'),
      mobile: true,
      sort: (r) => r.job.status,
      display: ({ job, run }) => {
        const scope = run && coverageLabel(run)
        return (
          <div className="audit-flags">
            <Status value={job.status} />
            {scope && (
              <Badge tone="amber" {...(scope === 'auInterrupted' ? { icon: 'close' as const } : {})}>
                {t(scope)}
              </Badge>
            )}
            {run?.crawlLimits && <Badge>{t('faScoped')}</Badge>}
            {run && ends.has(run.auditId) && (
              <Badge tone={runEnd(ends.get(run.auditId)!, t, locale).tone}>
                {runEnd(ends.get(run.auditId)!, t, locale).text}
              </Badge>
            )}
            {run && newestLimit !== undefined && run.pageLimit !== newestLimit && (
              <Badge tone="blue">
                {t('auOtherScope', { limit: run.pageLimit.toLocaleString(locale) })}
              </Badge>
            )}
            {run && !run.available && <Badge>{t('expired')}</Badge>}
          </div>
        )
      },
    },
    {
      id: 'urls',
      title: 'URLs',
      numeric: true,
      mobile: true,
      sort: (r) => r.run?.pagesChecked ?? -1,
      display: (r) => value(r.run, 'urls'),
    },
    {
      id: 'errors',
      title: t('errors'),
      numeric: true,
      sort: (r) => (r.run ? r.run.findingCount - r.run.warningCount : -1),
      display: (r) => value(r.run, 'error'),
    },
    {
      id: 'warnings',
      title: t('warnings'),
      numeric: true,
      sort: (r) => r.run?.warningCount ?? -1,
      display: (r) => value(r.run, 'warning'),
    },
    {
      id: 'duration',
      title: t('auRunDurationShort'),
      header: <span title={t('crDurationHint')}>{t('auRunDurationShort')}</span>,
      numeric: true,
      sort: (r) => stored(r.job)?.duration ?? -1,
      display: ({ job }) => span(stored(job)?.duration, locale),
    },
    {
      id: 'response',
      title: t('crMedianShort'),
      header: <span title={t('crMedianHint')}>{t('crMedianShort')}</span>,
      numeric: true,
      display: ({ job, run }) => (run && job.auditId ? <MedianResponse auditId={job.auditId} /> : '–'),
    },
    {
      id: 'open',
      title: t('openRun'),
      header: <span className="sr">{t('openRun')}</span>,
      display: ({ job }) => (
        <Button variant="ghost" icon="next" aria-label={t('openRun')} onClick={() => open(job)} />
      ),
    },
  ]
  if (paged) for (const column of columns) delete column.sort
  return (
    <DataTable
      columns={columns}
      caption={t('auAuditHistory')}
      identify={(row) => row.job.operationId}
      marked={(row) => underway(row.job.status)}
      rows={jobs}
      empty={<CardEmpty height={240} text={t('emptyJobs')} />}
    />
  )
}
