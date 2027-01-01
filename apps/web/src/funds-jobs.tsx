import { Fragment, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { OrderKind } from '@crawlfoundry/contracts/orders'
import {
  SpendResult,
  spendingExportSize,
  spendingPageSizes,
  type SpendingJob,
  type SpendingJobs,
  type SpendingReport,
} from '@crawlfoundry/contracts/spending-report'
import {
  BarValue,
  Button,
  DataTable,
  Dialog,
  Notice,
  Pager,
  Panel,
  Select,
  SiteMark,
  type Column,
} from '@crawlfoundry/ui'
import { displayDate, type Search } from './context.ts'
import { exportRows } from './delimited.ts'
import { ResultPanel } from './feature-state.tsx'
import {
  dayText,
  jobRows,
  jobSize,
  jobsFilter,
  jobTone,
  localZone,
  readSort,
  results,
  show,
  siteName,
  startedBy,
  toolName,
  type SpendFilter,
  type Split,
} from './funds-data.ts'
import { orgApi } from './organization-api.ts'
import type { OrganizationPage } from './organization-context.ts'
import { euro, Price, SupplierAmount, supplierAmount } from './order-money.tsx'

type Money = 'cents' | 'usd'
type Props = OrganizationPage & {
  report: SpendingReport
  split: Split
  filter: SpendFilter
}
type Size = (typeof spendingPageSizes)[number]

// The jobs behind the bars: the same 30 days, filters and sums.
export function SpendingJobList(page: Props) {
  const { report, split, filter, search, path, go, t, locale, data, generation, feed } = page
  const o = page.view.organization
  const { wallet, supplier } = report
  const [pageSize, setPageSize] = useState<Size>(10)
  const [open, setOpen] = useState<SpendingJob>()
  const [saving, setSaving] = useState(false)
  const { sort, descending } = readSort(search)
  const current = search.page ?? 1
  const api = orgApi(data.identity.session, o)
  const request = {
    zone: localZone(),
    asOf: report.asOf,
    ...jobsFilter(filter),
    sort,
    descending,
  }
  const scope = ['spending-jobs', generation, o.organizationId, o.accessRevision]
  const query = useQuery({
    queryKey: [...scope, request, current, pageSize],
    queryFn: ({ signal }) => api.spendingJobs({ ...request, page: current, size: pageSize }, signal),
    // The previous rows stay until the next ones arrive.
    placeholderData: (previous, before) =>
      scope.every((part, i) => before?.queryKey[i] === part) ? previous : undefined,
    gcTime: 0,
    retry: false,
  })
  const change = (next: Search) => go(path, { ...search, page: undefined, ...next }, true)
  const clear = () => change({ filter: undefined, term: undefined, entry: undefined, status: undefined })
  const filtered = Object.values(filter).some((value) => value !== undefined)
  // The currency this organization pays in first. Both never share a column.
  const main: Money | undefined = wallet ? 'cents' : supplier ? 'usd' : undefined
  const both = wallet && supplier

  async function save() {
    setSaving(true)
    try {
      const jobs: SpendingJob[] = []
      for (let next = 1; ; next++) {
        const { rows, total } = await api.spendingJobs(
          { ...request, page: next, size: spendingExportSize },
          new AbortController().signal,
        )
        jobs.push(...rows)
        if (!rows.length || jobs.length >= total.jobs) break
      }
      exportRows(
        'crawl-foundry-spending-' + new Date(report.asOf).toISOString().slice(0, 10),
        jobRows(jobs, report, t),
      )
    } finally {
      setSaving(false)
    }
  }

  const billed = (value: string) => (
    <SupplierAmount value={value} rate={report.eurPerUsd} workspaceId={null} />
  )
  const cost = (job: SpendingJob, unit: Money) => {
    const value = job[unit]
    if (value !== null) return unit === 'usd' ? billed(String(value)) : euro(Number(value), locale)
    if (unit === 'cents' && job.heldCents) return t('fundsUpTo', { amount: euro(job.heldCents, locale) })
    return job.result === 'running' ? t('fundsPending') : '–'
  }
  const result = (job: SpendingJob) => (
    <span className="fd-result" data-result={job.result}>
      {t(results[job.result])}
    </span>
  )
  const site = (job: SpendingJob) => job.domain ?? t('fundsNoSite')
  const tone = (job: SpendingJob) => jobTone(report, job, split)
  // The day a job counts for, with the time it was settled or, while it runs, started.
  function when(job: SpendingJob) {
    const at = job.endedAt ?? job.startedAt
    if (new Intl.DateTimeFormat('sv').format(at) !== job.date) return dayText(job.date, locale)
    return new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(at)
  }

  function table({ rows, total }: SpendingJobs) {
    const largest = main ? Math.max(...rows.map((job) => Number(job[main] ?? 0))) : 0
    const columns: Column<SpendingJob>[] = [
      {
        id: 'tool',
        title: t('fundsJob'),
        sort: (job) => job.tool ?? '',
        mobile: true,
        display: (job) => (
          <span className="fd-job">
            <i className={'fd-dot fd-tone-' + tone(job)} />
            <span>
              <Button variant="link" aria-haspopup="dialog" onClick={() => setOpen(job)}>
                {toolName(t, job.tool)}
              </Button>
              <span className="fd-narrow truncate">{site(job)}</span>
            </span>
          </span>
        ),
      },
      {
        id: 'site',
        title: t('fundsWebsite'),
        sort: (job) => job.domain ?? '',
        display: (job) => (
          <span className="fd-site">
            {job.domain && <SiteMark domain={job.domain} />}
            <span className="truncate">{site(job)}</span>
          </span>
        ),
      },
      {
        id: 'time',
        title: t('fundsDate'),
        sort: (job) => job.date,
        display: (job) => <time dateTime={job.date}>{when(job)}</time>,
      },
      ...(both
        ? []
        : [{ id: 'size', title: t('fundsSize'), display: (job: SpendingJob) => jobSize(t, job) }]),
      {
        id: 'by',
        title: t('fundsBy'),
        display: (job) => <span className="fd-by truncate">{startedBy(t, job)}</span>,
      },
      { id: 'result', title: t('fundsResult'), mobile: !main, display: result },
    ]
    if (main)
      columns.push({
        id: main,
        title: t(both ? 'fundsFromBalance' : 'fundsCost'),
        sort: (job) => Number(job[main]),
        numeric: true,
        mobile: true,
        display: (job) => (
          <>
            {Number(job[main]) > 0 ? (
              <span className={'fd-cost fd-tone-' + tone(job)}>
                <BarValue
                  value={Number(job[main])}
                  max={largest}
                  label={<strong>{cost(job, main)}</strong>}
                />
              </span>
            ) : (
              <span className="fd-quiet">{cost(job, main)}</span>
            )}
            <span className="fd-narrow">{result(job)}</span>
          </>
        ),
      })
    if (both)
      columns.push({
        id: 'usd',
        title: t('fundsSuppliers'),
        sort: (job) => Number(job.usd),
        numeric: true,
        display: (job) => (
          <span className={Number(job.usd) > 0 ? undefined : 'fd-quiet'}>{cost(job, 'usd')}</span>
        ),
      })
    return (
      <>
        <DataTable
          caption={t('fundsJobs')}
          columns={columns}
          rows={rows}
          identify={(job) => job.operationId}
          serverSort={{
            column: sort,
            descending,
            change: (column, down) => change({ doSort: (down ? '-' : '') + column }),
          }}
          empty={
            <Notice
              icon="filter"
              title={t('fundsNone')}
              action={<Button onClick={clear}>{t('fundsReset')}</Button>}
            />
          }
        />
        {total.jobs > spendingPageSizes[0] && (
          <Pager
            page={current}
            pageSize={pageSize}
            total={total.jobs}
            sizes={[...spendingPageSizes]}
            change={(next) => {
              setPageSize(spendingPageSizes.find((n) => n === next.pageSize) ?? 10)
              change({ page: next.page > 1 ? next.page : undefined })
            }}
            text={{
              label: t('fundsPageList'),
              range: (start, end, count) => t('fundsSlice', { start, end, count }),
              perPage: t('fundsPerPage'),
              previous: t('pagerPrevious'),
              next: t('pagerNext'),
              page: (n) => t('fundsPage', { page: n }),
              format: (n) => n.toLocaleString(locale),
            }}
          />
        )}
      </>
    )
  }

  const facts = (job: SpendingJob): [string, ReactNode][] => [
    [t('fundsWebsite'), site(job)],
    [t('fundsResult'), result(job)],
    ...(main
      ? [[t(both ? 'fundsFromBalance' : 'fundsCost'), cost(job, main)] as [string, ReactNode]]
      : []),
    ...(both ? [[t('fundsSuppliers'), cost(job, 'usd')] as [string, ReactNode]] : []),
    ...(Number(job.undeliveredUsd) > 0
      ? [[t('fundsUndelivered'), billed(job.undeliveredUsd!)] as [string, ReactNode]]
      : []),
    ...(Number(job.openUsd) > 0
      ? [
          [
            t('fundsOpenPart'),
            <Fragment key="open">
              <Price invoice={{ usd: job.openUsd, rate: report.eurPerUsd }}>
                {t('fundsPartOpen', {
                  amount: supplierAmount(job.usd ?? '0', locale, report.eurPerUsd),
                  open: supplierAmount(job.openUsd!, locale, report.eurPerUsd, true),
                })}
              </Price>
              <div className="sub">{t(page.linked ? 'fundsOpenLinked' : 'fundsOpenOwn')}</div>
            </Fragment>,
          ] as [string, ReactNode],
        ]
      : []),
    [t('fundsSize'), jobSize(t, job)],
    [t('fundsBy'), startedBy(t, job)],
    [t('fundsStart'), displayDate(job.startedAt, locale)],
    [t('fundsEnd'), job.endedAt === null ? t('fundsStill') : displayDate(job.endedAt, locale)],
    [t('fundsReference'), <code key="id">{job.operationId}</code>],
  ]
  const allJobs = (job: SpendingJob): Search => ({
    ansicht: 'jobs',
    org: o.organizationId,
    filter: job.workspaceId ?? undefined,
    dienst: OrderKind.safeParse(job.tool).data,
  })
  const total = query.data?.total
  return (
    <Panel
      className={'fd-jobs' + (both ? ' fd-both' : '')}
      title={
        <>
          {filter.day ? t('fundsJobsOn', { day: dayText(filter.day, locale, 'long') }) : t('fundsJobs')}
          {total && (
            <span className="fd-sum" role="status">
              {show(total, 'jobs', locale)}
              {main === 'cents' && <> · {show(total, main, locale)}</>}
              {(main === 'usd' || both) && <> · {billed(total.usd)}</>}
              {filter.result === 'undelivered' && (
                <>
                  {' '}
                  · {t('fundsUndelivered')} {billed(total.undeliveredUsd)}
                </>
              )}
            </span>
          )}
        </>
      }
      tools={
        <div className="actions filters">
          {filtered && (
            <Button className="fd-clear" icon="close" title={t('fundsReset')} onClick={clear}>
              <span>{t('fundsReset')}</span>
            </Button>
          )}
          <Select
            label={t('fundsTool')}
            value={filter.tool ?? ''}
            options={[
              { value: '', label: t('fundsAnyTool') },
              ...report.tools.map(({ tool }) => ({ value: tool ?? 'none', label: toolName(t, tool) })),
            ]}
            change={(term) => change({ term: term || undefined })}
          />
          <Select
            label={t('fundsWebsite')}
            value={filter.site ?? ''}
            options={[
              { value: '', label: t('allSites') },
              ...report.sites.flatMap((part) =>
                part.site === 'others' ? [] : [{ value: part.site, label: siteName(t, part) }],
              ),
            ]}
            change={(entry) => change({ entry: entry || undefined })}
          />
          <Select
            label={t('fundsResult')}
            value={filter.result ?? ''}
            options={[
              { value: '', label: t('fundsAnyResult') },
              ...SpendResult.options
                .filter((value) => report.totals.results[value] > 0)
                .map((value) => ({ value, label: t(results[value]) })),
              ...(report.totals.undelivered > 0
                ? [{ value: 'undelivered' as const, label: t('fundsPaidFor') }]
                : []),
            ]}
            change={(status) => change({ status: status || undefined })}
          />
          <Button
            icon={saving ? 'loading' : 'download'}
            disabled={saving || !total?.jobs}
            onClick={() => {
              save().catch(feed.fail)
            }}
          >
            {t('fundsExport')}
          </Button>
        </div>
      }
    >
      <ResultPanel query={query}>{table}</ResultPanel>
      {open && (
        <Dialog
          title={toolName(t, open.tool)}
          close={() => setOpen(undefined)}
          closeLabel={t('close')}
          dismissible
        >
          <div className="stack">
            <dl className="fd-facts">
              {facts(open).map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {open.workspaceId && OrderKind.safeParse(open.tool).success && (
              <div className="actions end">
                <Button icon="jobs" onClick={() => go('/dashboard', allJobs(open))}>
                  {t('fundsAllJobs')}
                </Button>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </Panel>
  )
}
