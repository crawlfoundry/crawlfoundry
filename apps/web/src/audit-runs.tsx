import type { AuditId } from '@crawlfoundry/contracts/access'
import type { RunSnapshot } from '@crawlfoundry/contracts/audit-insights'
import { Badge, Button, DataTable, Notice, type Column } from '@crawlfoundry/ui'
import { elapsed, usePage } from './context.ts'
import { Jobs, Status } from './dashboard.tsx'
import type { useJobList } from './job-list.tsx'
import { useInsights } from './audit-state.tsx'
import { auditSourceLabel, coverageLabel } from './audit-source.ts'

type List = Pick<ReturnType<typeof useJobList>, 'rows' | 'paged'>
type Job = List['rows'][number]
type Row = { job: Job; run: RunSnapshot | undefined }

export const auditTime = (value: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(value)
export function AuditRuns({ rows, paged }: List) {
  const ids = rows.flatMap((job) => (job.status === 'completed' && job.auditId ? [job.auditId] : []))
  if (!ids[0]) return <Jobs rows={rows} paged={paged} />
  return <RunTable rows={rows} paged={paged} target={ids[0]} ids={ids.join(',')} />
}
function RunTable({ rows, paged, target, ids }: List & { target: AuditId; ids: string }) {
  const { t, locale, site, openSite, search } = usePage()
  const query = useInsights(target, { part: 'runs', ids })
  // Keep the basic job list usable with servers that predate the batch route.
  if (!query.data) return <Jobs rows={rows} paged={paged} />
  const results = new Map(query.data.runs.map((run) => [run.operationId, run]))
  const jobs: Row[] = rows.map((job) => {
    const result = results.get(job.operationId)
    return { job, run: result?.auditId === job.auditId ? result : undefined }
  })
  function value(run: RunSnapshot | undefined, metric: 'urls' | 'warning' | 'error') {
    if (!run) return '–'
    const n =
      metric === 'urls'
        ? run.pagesChecked
        : metric === 'warning'
          ? run.warningCount
          : run.findingCount - run.warningCount
    if (!run.available || !n) return n.toLocaleString(locale)
    const label = t(metric === 'urls' ? 'auditPages' : metric === 'warning' ? 'warnings' : 'errors')
    return (
      <Button
        variant="link"
        aria-label={label + ' · ' + n.toLocaleString(locale) + ' · ' + auditTime(run.checkedAt, locale)}
        onClick={() =>
          openSite(site, '/audit', {
            ansicht: metric === 'urls' ? 'urls' : 'findings',
            report: run.auditId,
            auditSeverity: metric === 'urls' ? undefined : metric,
          })
        }
      >
        {n.toLocaleString(locale)}
      </Button>
    )
  }
  const columns: Column<Row>[] = [
    {
      id: 'time',
      title: t('started'),
      mobile: true,
      sort: (r) => r.job.createdAt,
      display: ({ job, run }) => (
        <div className="audit-run-id">
          <span>{auditTime(job.createdAt, locale)}</span>
          <Button
            variant="link"
            onClick={() =>
              openSite(site, '/lauf', {
                from: 'history',
                job: job.operationId,
                position: search.position,
              })
            }
          >
            {t('openRun')}
          </Button>
          {run && (
            <span className="audit-narrow sub">
              {t(auditSourceLabel(run.source, site.origin, run.publicHttps, run.renderFallback))} ·{' '}
              {elapsed(job.createdAt, run.checkedAt, locale)}
            </span>
          )}
        </div>
      ),
    },
    {
      id: 'source',
      title: t('auRunSource'),
      sort: (r) => r.run?.source ?? '',
      display: ({ run }) =>
        run ? t(auditSourceLabel(run.source, site.origin, run.publicHttps, run.renderFallback)) : '–',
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
      header: <span title={t('auElapsedHint')}>{t('auRunDurationShort')}</span>,
      numeric: true,
      sort: (r) => (r.run ? r.run.checkedAt - r.job.createdAt : -1),
      display: ({ job, run }) => (run ? elapsed(job.createdAt, run.checkedAt, locale) : '–'),
    },
  ]
  if (paged) for (const column of columns) delete column.sort
  return (
    <>
      <DataTable
        columns={columns}
        caption={t('auAuditHistory')}
        identify={(row) => row.job.operationId}
        rows={jobs}
        empty={<Notice title={t('emptyJobs')} />}
      />
    </>
  )
}
