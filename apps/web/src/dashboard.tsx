import { SpanPicker } from './period-header.tsx'
import { boardAgainst, useBoardCompare } from './overview-comparison.tsx'
import { periodStep } from './period.ts'
import { LoadProblem } from './evidence.tsx'
import { useOrders, OrderRows, OrderFilters, orderStatusFilter } from './order-list.tsx'
import { OrderAttentionPanel } from './order-attention.tsx'
import { JobNavigation } from './job-list.tsx'
import { NewSite } from './new-site.tsx'
import { SetupResume, useOpenSetup } from './setup-resume.tsx'
import { NoWebsite } from './closure-archive.tsx'
import { RefreshReports } from './report-refresh.tsx'
import { AutomationCreateButton, AutomationPlannedView } from './automation-calendar.tsx'
import { useOrganizationSchedules } from './automation-api.ts'
import type { Operation, OperationState, WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import {
  Button,
  CardEmpty,
  DataTable,
  Field,
  HeadRoom,
  Notice,
  Select,
  SiteMark,
  PageHeader,
  Loading,
  Segments,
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

import { useMemo } from 'react'
import {
  countJobs,
  currentFailures,
  groupsOf,
  liveWebsite,
  needsDailyVisits,
  type Source,
  type State,
  type Website,
} from './dashboard-data.ts'
import { states, StatusFilters, Summaries } from './dashboard-metrics.tsx'
import { useDashboardPeriods } from './dashboard-periods.tsx'
import { useClientList } from './dashboard-clients-list.ts'
import { WebsiteGrid } from './dashboard-registry.tsx'
import { pickOf, pickRows } from './dashboard-figures.ts'
import {
  AgentSummary,
  ServiceSummary,
  ServiceTable,
  ServiceTools,
  useServiceFigures,
} from './dashboard-service-table.tsx'
import { OrganizationAudits } from './organization-audits.tsx'
import { DashboardEmpty, JobsEmpty } from './dashboard-empty.tsx'
import { RepositoryFailed } from './repository-connect.tsx'

export function Status({ value }: { value: OperationState | undefined }) {
  const { t } = usePage()
  return value ? (
    <span className={'state-text ' + statusTone[value]}>{t(value)}</span>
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
      empty={<CardEmpty text={t('emptyJobs')} note={t('emptyJobsText')} />}
    />
  )
}

const listView = ({ ansicht }: Search) =>
  ansicht === 'jobs' || ansicht === 'planned' || ansicht === 'services' ? ansicht : 'websites'

const noJobFilters = {
  status: undefined,
  dienst: undefined,
  odArea: undefined,
  odState: undefined,
  odAgents: undefined,
  odFrom: undefined,
  orderAgent: undefined,
  receipt: undefined,
  ausloeser: undefined,
  zuordnung: undefined,
}

function usePlannedJobs(rows: Website[], organization: boolean, enabled: boolean) {
  const { site, search, t } = usePage()
  const first = rows[0]?.site
  const organizationId = organization
    ? site.organizationId
    : search.org
      ? first?.organizationId
      : undefined
  const siteFilter = search.filter === 'mine' ? 'mine' : search.filter ? first?.workspaceId : undefined
  const plans = useOrganizationSchedules(organizationId, enabled && !!first)
  const ids = new Set(rows.map((row) => row.id))
  const count = plans.data?.items.filter((i) => i.state === 'active' && ids.has(i.workspaceId)).length
  return {
    count: count ?? 0,
    calendar: first ? (
      <AutomationPlannedView
        key={[organizationId, siteFilter].join('/')}
        organizationId={organizationId}
        siteFilter={siteFilter}
      />
    ) : (
      <Notice title={t('noHits')} />
    ),
  }
}

export function DashboardPage({ organization = false }: { organization?: boolean }) {
  const page = usePage()
  const { data, t, site, path, go } = page
  const search = page.search
  const text = page.filterText
  const term = text.trim().toLowerCase()
  const view = listView(search)
  const jobs = view === 'jobs'
  const planned = view === 'planned'
  const setup = useOpenSetup()
  const websites = view === 'websites'
  const services = view === 'services'
  const area = jobsArea(view) ? 'allJobs' : 'dashboard'
  const all = useMemo(
    () =>
      organization ? data.sites.filter((row) => row.organizationId === site.organizationId) : data.sites,
    [data.sites, organization, site.organizationId],
  )
  // No measurement and no job yet: the summaries show the empty state with
  // the first real step instead of numbers.
  const emptyAccount =
    !organization &&
    all.every((row) => !row.indicators?.search && !row.indicators?.traffic && !jobCount(row, () => true))
  const preview = emptyAccount && websites
  const source =
    search.quelle ??
    (all.some((s) => s.indicators?.search) && !all.some((s) => s.indicators?.traffic) ? 'g' : 'b')
  const period = periodStep(search.zeit) ?? '30'
  const against = boardAgainst(page, all)
  const history = useDashboardPeriods(
    page,
    websites && !preview && source !== 'a' ? all : [],
    period,
    against,
  )
  const { compare, told } = useBoardCompare(all, source, history, (compare) => change({ compare }))
  const visits = !preview && all.some(daily)
  function daily(row: (typeof all)[number]) {
    if (against === 'year') return true
    return (
      (!search.filter || search.filter === 'mine' || search.filter === row.workspaceId) &&
      needsDailyVisits(row.indicators?.traffic, period, history.readings.get(row.workspaceId))
    )
  }
  const readings = useMemo(() => {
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
        against,
      ),
    )
  }, [all, period, visits, data.directory, history.readings, against])
  const mine = search.filter === 'mine'
  const inOrg = (row: (typeof readings)[number]) => organization || !search.org || row.org === search.org
  const inScope = (row: (typeof readings)[number]) =>
    mine ? row.mine : !search.filter || search.filter === row.id
  const scopedReadings = useMemo(
    () =>
      readings.filter(
        (row) =>
          (organization || !search.org || row.org === search.org) &&
          (mine ? row.mine : !search.filter || search.filter === row.id),
      ),
    [readings, organization, search.org, mine, search.filter],
  )
  const figures = useServiceFigures(
    page,
    scopedReadings,
    view,
    organization ? site.organizationId : undefined,
  )
  const rows = useMemo(
    () => readings.map((row) => currentFailures(row, figures.jobs)),
    [readings, figures.jobs],
  )
  const selected = rows.filter(inOrg)
  const scope = selected.filter(inScope)
  const { count: plannedCount, calendar } = usePlannedJobs(scope, organization, jobs || planned)
  const organizations = groupsOf(rows)
  const sites = useClientList(organization ? site.organizationId : undefined, {
    t,
    rows: selected,
    search,
    term,
    websites,
  })

  const pick = pickOf(search.status)
  const visible = pickRows(scope, figures.jobs, pick).filter((row) =>
    [row.domain, row.site?.displayName, row.organization, sites.clientName(row)]
      .join(' ')
      .toLowerCase()
      .includes(term),
  )
  const list = useOrders(jobs)
  const total = jobs ? list.total : visible.length + (visible.length ? 0 : sites.hits.length)
  const activeStates: State[] = jobs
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
  const columns: State[] = [
    'running',
    'queued',
    ...activeStates.filter((s) => s !== 'running' && s !== 'queued'),
  ]
  const filtered = hasFilters()
  // Before the first job there is nothing to count or filter.
  function missing() {
    if (!jobs || mine) return null
    const organizationId = organization ? site.organizationId : search.org
    return <OrderAttentionPanel organizationId={organizationId} workspaceId={search.filter} />
  }
  function noJobs() {
    return jobs && total === 0 && !filtered
  }
  function hasFilters() {
    return Boolean(
      text ||
      search.filter ||
      search.status ||
      search.dienst ||
      (jobs &&
        (search.odArea ||
          search.odState ||
          search.odAgents ||
          search.odFrom !== undefined ||
          search.orderAgent ||
          search.receipt)) ||
      search.ausloeser ||
      search.zuordnung ||
      (!organization && search.org),
    )
  }
  function change(patch: Search, resetText = false) {
    const query = { ...search, position: undefined, ...patch }
    if (resetText) page.setFilterText('')
    go(path, query)
  }
  const reset = () =>
    change(
      {
        org: organization ? site.organizationId : undefined,
        filter: undefined,
        ...noJobFilters,
      },
      true,
    )
  function openJobs(row: Website | undefined, status: State) {
    const filter = row?.id ?? search.filter
    change({ ...noJobFilters, ansicht: 'jobs', filter, status, dienst: 'audit' }, true)
  }
  const openChosen = (query: Search) => change({ ...noJobFilters, ...query, ansicht: 'jobs' }, true)
  const changeSource = (quelle: Source) => change({ quelle })
  const ownerChoice = selected.some((row) => row.mine) && selected.some((row) => !row.mine)
  const control = (
    <Select
      label={t('filterSite')}
      value={search.filter ?? ''}
      options={[
        { value: '', label: t('allSites') },
        ...(ownerChoice ? [{ value: 'mine', label: t('dbOwn') }] : []),
        ...selected.map((s) => ({ value: s.id, label: s.domain })),
      ]}
      change={(value) => change({ filter: value || undefined }, true)}
    />
  )
  const fetched = source === 'a' || preview ? [] : scope.flatMap((row) => row[source]?.fetchedAt ?? [])
  const fetchedAt = fetched.length && new Set(fetched).size === 1 ? fetched[0] : undefined
  // The period stays in the head before the first measurement, so nothing moves.
  const showPeriod = websites && source !== 'a'
  function agentSummary() {
    if (!websites || source === 'a' || !figures.hasAgents) return null
    if (figures.failed) return <LoadProblem query={figures.failed} />
    const counts = figures.agents
    if (preview && !counts?.running && !counts?.waiting && !counts?.completed) return null
    return (
      <div className="db-tops" data-one>
        <AgentSummary figures={figures} openJobs={openChosen} />
      </div>
    )
  }
  function summary() {
    if (preview) return <DashboardEmpty />
    if (services)
      return (
        <ServiceSummary
          figures={figures}
          rows={scope}
          pick={pick}
          choose={(status) => change({ status })}
          openJobs={openChosen}
        />
      )
    return websites ? (
      <Summaries
        rows={scope}
        source={source}
        visits={visits}
        loads={(key) =>
          history.status(
            key,
            scope.map((row) => row.id),
          )
        }
        change={changeSource}
        choose={(state) => openJobs(undefined, state)}
      />
    ) : (
      <StatusFilters
        entries={activeStates.map((state) => ({
          state,
          count: list.counts[state] ?? 0,
        }))}
        status={search.status}
        choose={(status) => change(orderStatusFilter(search, status))}
      />
    )
  }
  // The crawls of all websites of one organization, below the plain list.
  function audits() {
    if (!websites || preview || filtered || !sites.single) return null
    return <OrganizationAudits page={{ ...page, view: sites.single }} />
  }
  function registryRows() {
    return (
      <>
        {jobs && list.status ? (
          list.status
        ) : total === 0 && filtered && websites ? (
          <NoWebsite only={organization ? site.organizationId : search.org} term={text} clear={reset} />
        ) : total === 0 && filtered ? (
          <Notice
            title={t('noHits')}
            description={t('dbNoResults')}
            icon="search"
            action={<Button onClick={reset}>{t('clearFilters')}</Button>}
          />
        ) : sites.pending ? (
          <Loading label={t('loading')} />
        ) : total === 0 ? (
          <JobsEmpty jobs={jobs} />
        ) : jobs ? (
          <>
            <OrderRows rows={list.rows} />
            <JobNavigation list={list} />
          </>
        ) : services ? (
          <ServiceTable figures={figures} rows={visible} owner={sites.owner} openJobs={openChosen} />
        ) : (
          <WebsiteGrid
            key={source}
            blocks={sites.blocks(visible)}
            note={sites.note}
            source={source}
            states={source === 'a' ? columns : activeStates}
            jobs={openJobs}
            searching={!!term}
          />
        )}
      </>
    )
  }

  function registryTools() {
    return (
      <div className="db-tools">
        {preview && <h2>{t('dbYours')}</h2>}
        <Field
          label={t(jobs ? 'dbJobQuery' : sites.clients ? 'dbSearchBoth' : 'searchSites')}
          value={text}
          autoComplete="off"
          change={(value) => {
            page.setFilterText(value)
            if (search.position) change({ position: undefined })
          }}
        />
        {sites.clients && (
          <Segments
            label={t('dbGrouping')}
            value={search.liste ?? 'clients'}
            options={[
              { value: 'clients', label: t('dbClients') },
              { value: 'all', label: t('allSites') },
            ]}
            change={(value) => change({ liste: value === 'all' ? value : undefined })}
          />
        )}
        {services && <ServiceTools figures={figures} rows={scope} pick={pick} change={change} />}
        {jobs && <OrderFilters change={change} orders={list} />}
        {websites && !preview && source !== 'a' && (
          <RefreshReports
            page={page}
            title={
              fetchedAt === undefined
                ? undefined
                : t('dbData', { date: displayDate(fetchedAt, page.locale) })
            }
            sites={visible.flatMap((row) => row.site ?? [])}
          />
        )}
        {(websites || services) && <NewSite quiet={preview || !!setup.progress} />}
        {filtered && (
          <Button icon="refresh" variant="ghost" onClick={reset}>
            {t('dbReset')}
          </Button>
        )}
        <span className="db-total" aria-live="polite">
          {total === undefined ? t('loading') : t(jobs ? 'rows' : 'siteCount', { count: total })}
        </span>
      </div>
    )
  }

  function dashboardHeader() {
    return (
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
                ...noJobFilters,
              },
              true,
            ),
        }}
        context={
          <>
            {/* First in the row, so its place stays free beside the tabs and nothing moves. */}
            {area === 'dashboard' && (
              <HeadRoom on={showPeriod}>
                <SpanPicker t={t} value={period} change={(zeit) => change({ zeit })} compare={compare} />
              </HeadRoom>
            )}
            {!organization && organizations.length > 1 && (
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
            {control}
          </>
        }
        main={
          area === 'allJobs' ? (
            <AutomationCreateButton
              {...(organization ? { organizationId: site.organizationId } : {})}
              quiet={!planned && noJobs()}
            />
          ) : undefined
        }
      />
    )
  }

  return (
    <div className="db-board">
      {dashboardHeader()}
      {showPeriod && told}
      {websites && !organization && <SetupResume open={setup} />}
      {planned ? (
        calendar
      ) : (
        <>
          {search.google === 'failed' && <Notice tone="amber" icon="warning" title={t('gcFailure')} />}
          {search.bing === 'failed' && <Notice tone="amber" icon="warning" title={t('biFailed')} />}
          <RepositoryFailed />
          {noJobs() ? (
            <JobsEmpty jobs />
          ) : (
            <>
              {missing()}
              {summary()}
              {agentSummary()}
              <section className="db-registry" aria-label={t(jobs ? 'jobs' : 'dbYours')}>
                {registryTools()}
                {registryRows()}
              </section>
              {audits()}
            </>
          )}
        </>
      )}
    </div>
  )
}
