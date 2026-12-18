import { SpanPicker } from './period-header.tsx'
import { periodStep } from './period.ts'
import { useOrders, OrderRows, OrderFilters } from './order-list.tsx'
import { JobNavigation } from './job-list.tsx'
import { NewSite } from './new-site.tsx'
import { RefreshReports } from './report-refresh.tsx'
import { AutomationCreateButton, AutomationPlannedView } from './automation-calendar.tsx'
import { useOrganizationSchedules } from './automation-api.ts'
import type { Operation, OperationState, WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import {
  Badge,
  Button,
  DataTable,
  Field,
  Icon,
  Notice,
  Select,
  SiteMark,
  PageHeader,
  type Column,
} from '@crawlfoundry/ui'
import {
  displayDate,
  jobCount,
  jobsArea,
  statusTone,
  underway,
  usePage,
  type Search,
} from './context.ts'

import { useMemo, useState } from 'react'
import { useLocation } from '@tanstack/react-router'
import {
  countJobs,
  groupsOf,
  liveWebsite,
  needsDailyVisits,
  type Source,
  type State,
  type Website,
} from './dashboard-data.ts'
import {
  agents,
  sampleBoard,
  samplePeriods,
  sampleStates,
  serviceLabel,
  services,
  type SamplePeriod,
  type Service,
} from './dashboard-examples.ts'
import { stateLabel, states, StatusFilters, Summaries } from './dashboard-metrics.tsx'
import { useDashboardPeriods } from './dashboard-periods.tsx'
import { WebsiteGrid } from './dashboard-registry.tsx'
import { SampleJobs } from './dashboard-jobs.tsx'

export function Status({ value }: { value: OperationState | undefined }) {
  const { t } = usePage()
  return value ? (
    <Badge tone={statusTone[value]}>{t(value)}</Badge>
  ) : (
    <span className="sub">{t('never')}</span>
  )
}

type Row = Operation & { site: WorkspaceOverview }
export function Jobs({ rows, paged = false }: { rows: Row[]; paged?: boolean }) {
  const { t, locale, search, openSite, href } = usePage()
  const target = (job: Row) => ({ ...search, from: 'history' as const, job: job.operationId })
  const open = (job: Row) => openSite(job.site, '/lauf', target(job))
  const address = (job: Row) => href('/lauf', { ...target(job), site: job.site.workspaceId })
  const columns: Column<Row>[] = [
    {
      id: 'order',
      title: t('job'),
      mobile: true,
      display: (j) => (
        <Button className="site-link" variant="link" href={address(j)} onClick={() => open(j)}>
          <span className="tile teal">
            <SiteMark domain={j.site.domain} />
          </span>
          <span className="cell-label">
            <strong>{t('audit')}</strong>
            <span className="sub">{displayDate(j.createdAt, locale)}</span>
          </span>
        </Button>
      ),
    },
    {
      id: 'org',
      title: t('organization'),
      sort: (r) => r.site.organization,
      display: (r) => r.site.organization,
    },
    {
      id: 'time',
      title: t('started'),
      sort: (r) => r.createdAt,
      display: (r) => displayDate(r.createdAt, locale),
    },
    {
      id: 'status',
      title: t('status'),
      mobile: true,
      sort: (r) => states.indexOf(r.status),
      display: (r) => <Status value={r.status} />,
    },
    {
      id: 'open',
      title: t('run'),
      display: (r) => (
        <Button variant="link" href={address(r)} onClick={() => open(r)}>
          {t('openRun')}
        </Button>
      ),
    },
  ]
  return (
    <DataTable
      rows={rows}
      marked={(row) => underway(row.status)}
      columns={
        paged
          ? columns.map((column) => {
              const cell = { ...column }
              delete cell.sort
              return cell
            })
          : columns
      }
      caption={t('jobs')}
      identify={(o) => o.operationId}
      empty={<Notice title={t('emptyJobs')} description={t('emptyJobsText')} icon="jobs" />}
    />
  )
}

type ExampleBoard = {
  query: Search
  route: string | undefined
  own: boolean
  term: string
  service: string
  agent: string
  period: SamplePeriod
}

export function DashboardPage({ organization = false }: { organization?: boolean }) {
  const page = usePage()
  const { data, t, site, path, go } = page
  const route = useLocation({ select: (location) => location.state.__TSR_key })
  const [selection, setSample] = useState<ExampleBoard>()
  const sample = selection?.route === route ? selection : undefined
  const example = sample !== undefined
  const search = sample?.query ?? page.search
  const text = sample?.term ?? page.filterText
  const term = text.trim().toLowerCase()
  const view =
    search.ansicht === 'jobs' || search.ansicht === 'planned' || search.ansicht === 'services'
      ? search.ansicht
      : 'websites'
  const jobs = view === 'jobs'
  const planned = view === 'planned'
  const websites = view === 'websites'
  const area = jobsArea(view) ? 'allJobs' : 'dashboard'
  const plannedQuery = useOrganizationSchedules(organization ? site.organizationId : undefined, !example)
  const plannedCount = plannedQuery.data?.items.filter((i) => i.state === 'active').length ?? 0
  const all = useMemo(
    () =>
      organization ? data.sites.filter((row) => row.organizationId === site.organizationId) : data.sites,
    [data.sites, organization, site.organizationId],
  )
  const emptyAccount =
    !organization &&
    !example &&
    all.every((row) => !row.indicators?.search && !row.indicators?.traffic && !jobCount(row, () => true))
  const preview = emptyAccount && websites
  const samplePeriod = sample?.period ?? 30
  const examples = useMemo(
    () => (example || preview ? sampleBoard(samplePeriod, t) : undefined),
    [example, preview, samplePeriod, t],
  )
  const source =
    search.quelle ??
    (!example && all.some((s) => s.indicators?.search) && !all.some((s) => s.indicators?.traffic)
      ? 'g'
      : 'b')
  const period = periodStep('months', search.zeit) ?? '30'
  const history = useDashboardPeriods(page, websites && !examples && source !== 'a' ? all : [], period)
  const visits =
    !examples &&
    all.some(
      (row) =>
        (!search.filter || search.filter === 'mine' || search.filter === row.workspaceId) &&
        needsDailyVisits(row.indicators?.traffic, period, history.readings.get(row.workspaceId)),
    )
  const rows = useMemo(() => {
    if (example) return examples?.rows ?? []
    const owners = new Set(
      data.directory?.organizations.filter((o) => o.role === 'owner').map((o) => o.organizationId),
    )
    return all.map((s, i) =>
      liveWebsite(
        s,
        i,
        owners.has(s.organizationId),
        period,
        visits,
        history.readings.get(s.workspaceId),
      ),
    )
  }, [example, examples, all, period, visits, data.directory, history.readings])
  const selected = rows.filter(
    (row) => (!sample?.own || row.mine) && (organization || !search.org || row.org === search.org),
  )
  const mine = search.filter === 'mine' && !jobs
  const scope = selected.filter((row) => (mine ? row.mine : !search.filter || search.filter === row.id))
  const ids = new Set(scope.map((r) => r.id))
  const visible = scope.filter(
    (row) =>
      [row.domain, row.site?.displayName, row.organization].join(' ').toLowerCase().includes(term) &&
      (websites ||
        !search.status ||
        Object.entries(row.counts).some(([s, n]) => s === search.status && n)),
  )
  const list = useOrders(jobs && !example)
  const orders = example
    ? (examples?.jobs ?? []).filter(
        (job) =>
          ids.has(job.site.id) &&
          (!sample.service || job.service === sample.service) &&
          (!sample.agent || job.agent === sample.agent),
      )
    : []
  const matches = orders.filter(
    (job) =>
      (!search.status || job.state === search.status) &&
      [
        job.site.domain,
        job.site.organization,
        t(job.title),
        t(job.agent),
        t(serviceLabel(job.service)),
        t(stateLabel(job.state)),
      ]
        .join(' ')
        .toLowerCase()
        .includes(term),
  )
  const total = jobs ? (example ? matches.length : list.total) : visible.length
  const activeStates: State[] = example
    ? sampleStates
    : jobs
      ? ([...states, 'partial', 'waiting', 'checking'] as const).filter(
          (state) =>
            ['running', 'queued', 'blocked', 'failed', 'completed'].includes(state) ||
            list.counts[state] ||
            search.status === state,
        )
      : states.filter(
          (state) =>
            !['acceptance_unknown', 'unresolved', 'cancelled'].includes(state) ||
            countJobs(scope, state) > 0 ||
            search.status === state,
        )
  const columns: State[] = example
    ? ['running', 'review', 'blocked', 'planned', 'completed']
    : ['running', 'queued', ...activeStates.filter((s) => s !== 'running' && s !== 'queued')]
  const filtered = Boolean(
    text ||
    sample?.own ||
    search.filter ||
    search.status ||
    search.dienst ||
    search.ausloeser ||
    search.zuordnung ||
    sample?.agent ||
    sample?.service ||
    (!organization && search.org),
  )
  function change(patch: Search, resetText = false, extra: Partial<ExampleBoard> = {}) {
    const query = { ...search, position: undefined, ...patch }
    if (sample) setSample({ ...sample, query, ...(resetText ? { term: '' } : {}), ...extra })
    else {
      if (resetText) page.setFilterText('')
      go(path, query)
    }
  }
  function showExamples(patch: Search = {}) {
    setSample({
      route,
      query: { ansicht: view, ...patch },
      own: false,
      term: '',
      service: '',
      agent: '',
      period: 30,
    })
  }
  const reset = () =>
    change(
      {
        org: organization ? site.organizationId : undefined,
        filter: undefined,
        status: undefined,
        dienst: undefined,
        ausloeser: undefined,
        zuordnung: undefined,
      },
      true,
      { agent: '', service: '', own: false },
    )
  function openJobs(row?: Website, status?: State, service?: Service) {
    const query = {
      ansicht: 'jobs',
      dienst: !example && service === 'audit' ? 'audit' : undefined,
      filter: row?.id ?? (mine || preview ? undefined : search.filter),
      status,
    } as const
    if (preview) showExamples(query)
    else change(query, true, { agent: '', service: service ?? '' })
  }
  const changeSource = (quelle: Source) => (preview ? showExamples({ quelle }) : change({ quelle }))
  const ownerChoice =
    !jobs && !example && selected.some((row) => row.mine) && selected.some((row) => !row.mine)
  const organizations = groupsOf(rows)
  const control = (
    <Select
      label={t('filterSite')}
      value={search.filter ?? ''}
      options={[
        { value: '', label: t(jobs ? 'dbAnySite' : 'allSites') },
        ...(ownerChoice ? [{ value: 'mine', label: t('dbOwn') }] : []),
        ...selected.map((s) => ({ value: s.id, label: s.domain })),
      ]}
      change={(value) => change({ filter: value || undefined }, true)}
    />
  )
  const metricRows = preview ? (examples?.rows ?? []) : scope
  const fetched = source === 'a' || examples ? [] : scope.flatMap((row) => row[source]?.fetchedAt ?? [])
  const fetchedAt = fetched.length && new Set(fetched).size === 1 ? fetched[0] : undefined
  const showPeriod =
    websites &&
    source !== 'a' &&
    (example || (!preview && all.some((s) => s.indicators?.traffic || s.indicators?.search)))
  const badge = example || preview ? <span className="db-example">{t('dbExamples')}</span> : null
  // In the head the note shrinks to its symbol as soon as the row gets tight.
  const headBadge = example && (
    <span className="db-example db-example-head" title={t('dbExamples')}>
      <span className="head-long">{t('dbExamples')}</span>
      <span className="head-short" aria-hidden="true">
        <Icon name="eye" />
      </span>
    </span>
  )
  const switchExamples = !organization && (
    <Button
      variant="link"
      className="db-example-button"
      title={t(example ? 'dbReturn' : 'dbShow')}
      onClick={() => (example ? setSample(undefined) : showExamples())}
    >
      <span className="head-long">{t(example ? 'dbReturn' : 'dbShow')}</span>
      <span className="head-short" aria-hidden="true">
        {t(example ? 'back' : 'dbShow')}
      </span>
      <Icon name={example ? 'left' : 'next'} />
    </Button>
  )
  const summary = websites ? (
    <Summaries
      rows={metricRows}
      source={source}
      visits={visits}
      exampleSeed={
        examples
          ? metricRows.length + samplePeriod + (search.org && example ? Number(search.org) : -1)
          : undefined
      }
      change={changeSource}
      choose={(state) => openJobs(undefined, state)}
    />
  ) : (
    <StatusFilters
      entries={activeStates.map((state) => ({
        state,
        count: jobs
          ? example
            ? orders.filter((j) => j.state === state).length
            : (list.counts[state] ?? 0)
          : countJobs(scope, state),
      }))}
      status={search.status}
      choose={(status) => change({ status })}
    />
  )
  return (
    <div className="db-board">
      <PageHeader
        title={organization ? site.organization : t(area)}
        tabs={{
          label: t(area),
          items:
            area === 'allJobs'
              ? [
                  { id: 'jobs', label: t('jobs'), icon: 'jobs' },
                  {
                    id: 'planned',
                    label: t('autoPlanned'),
                    icon: 'clock',
                    ...(plannedCount > 0 ? { count: String(plannedCount) } : {}),
                  },
                ]
              : [
                  { id: 'websites', label: t('sites'), icon: 'globe' },
                  { id: 'services', label: t('services'), icon: 'dashboard' },
                ],
          selected: view,
          change: (ansicht) =>
            change(
              {
                ansicht,
                status: undefined,
                dienst: undefined,
                ausloeser: undefined,
                zuordnung: undefined,
                filter: (mine && ansicht === 'jobs') || (example && jobs) ? undefined : search.filter,
              },
              true,
              { service: '', agent: '' },
            ),
        }}
        context={
          <>
            {!organization && (
              <Select
                label={t('selectOrg')}
                value={search.org ?? ''}
                options={[
                  { value: '', label: t('orgs') },
                  ...organizations.map((g) => ({ label: g.name, value: g.id })),
                ]}
                change={(value) => change({ org: value || undefined, filter: undefined }, true)}
              />
            )}
            {sample ? (
              <Select
                label={t('dbOwner')}
                value={sample.own ? 'mine' : ''}
                options={[
                  { value: '', label: t('allSites') },
                  { value: 'mine', label: t('dbOwn') },
                ]}
                change={(value) => change({ filter: undefined }, true, { own: !!value })}
              />
            ) : (
              !jobs && control
            )}
            {showPeriod &&
              (sample ? (
                <SpanPicker
                  t={t}
                  kind="months"
                  value={String(samplePeriod)}
                  change={(value) =>
                    setSample({
                      ...sample,
                      period: samplePeriods.find((n) => String(n) === value) ?? 30,
                    })
                  }
                />
              ) : (
                <SpanPicker t={t} kind="months" value={period} change={(zeit) => change({ zeit })} />
              ))}
          </>
        }
        actions={
          planned ? (
            <AutomationCreateButton {...(organization ? { organizationId: site.organizationId } : {})} />
          ) : (
            !preview &&
            !organization && (
              <>
                {headBadge}
                {switchExamples}
              </>
            )
          )
        }
      />
      {planned ? (
        <AutomationPlannedView organization={organization} organizationId={site.organizationId} />
      ) : (
        <>
          {search.google === 'failed' && <Notice tone="amber" icon="warning" title={t('gcFailure')} />}
          {preview ? (
            <section className="db-preview" aria-label={t('dbExamples')}>
              <div className="db-mode">
                {badge}
                {switchExamples}
              </div>
              {summary}
            </section>
          ) : (
            summary
          )}
          {history.controls(
            source,
            visible.map((row) => row.id),
          )}
          <section
            className="db-registry"
            aria-label={t(example ? 'dbExamples' : jobs ? 'jobs' : 'dbYours')}
          >
            <div className="db-tools">
              {preview && <h2>{t('dbYours')}</h2>}
              <Field
                label={t(jobs ? 'dbJobQuery' : 'searchSites')}
                value={text}
                autoComplete="off"
                change={(value) => {
                  if (sample) setSample({ ...sample, term: value })
                  else {
                    page.setFilterText(value)
                    if (search.position) change({ position: undefined })
                  }
                }}
              />
              {jobs && control}
              {jobs &&
                (sample ? (
                  <>
                    <Select
                      label={t('service')}
                      value={sample.service}
                      options={[
                        { value: '', label: t('dbAnyService') },
                        ...services.map((s) => ({ value: s, label: t(serviceLabel(s)) })),
                      ]}
                      change={(service) => setSample({ ...sample, service })}
                    />
                    <Select
                      label={t('dbAgent')}
                      value={sample.agent}
                      options={[
                        { value: '', label: t('dbAnyAgent') },
                        ...agents.map((s) => ({ value: s, label: t(s) })),
                      ]}
                      change={(agent) => setSample({ ...sample, agent })}
                    />
                  </>
                ) : (
                  <OrderFilters change={change} />
                ))}
              {websites && !examples && source !== 'a' && period === '30' && (
                <RefreshReports
                  page={page}
                  sites={visible.flatMap((row) => row.site ?? [])}
                  source={source}
                />
              )}
              {websites && !example && <NewSite />}
              {filtered && (
                <Button icon="refresh" variant="ghost" onClick={reset}>
                  {t('dbReset')}
                </Button>
              )}
              {websites && fetchedAt !== undefined && (
                <span className="db-muted">
                  {t('dbData', { date: displayDate(fetchedAt, page.locale) })}
                </span>
              )}
              <span className="db-total" aria-live="polite">
                {total === undefined ? t('loading') : t(jobs ? 'rows' : 'siteCount', { count: total })}
              </span>
            </div>
            {jobs && !example && list.status ? (
              list.status
            ) : total === 0 ? (
              <Notice
                title={t(filtered ? 'noHits' : 'emptyJobs')}
                description={t(
                  filtered ? 'dbNoResults' : jobs && !example ? 'odEmpty' : 'emptyJobsText',
                )}
                icon={filtered ? 'search' : 'jobs'}
                action={filtered ? <Button onClick={reset}>{t('clearFilters')}</Button> : undefined}
              />
            ) : jobs ? (
              example ? (
                <SampleJobs jobs={matches} />
              ) : (
                <>
                  <OrderRows rows={list.rows} />
                  <JobNavigation list={list} />
                </>
              )
            ) : (
              <WebsiteGrid
                key={String(example) + view + source}
                rows={visible}
                source={source}
                states={source === 'a' && websites ? columns : activeStates}
                matrix={!websites}
                status={search.status}
                orders={orders}
                visits={visits}
                jobs={openJobs}
                searching={!!term}
              />
            )}
          </section>
        </>
      )}
    </div>
  )
}
