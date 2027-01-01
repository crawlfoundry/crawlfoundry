import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { healthLevel } from '@crawlfoundry/contracts/audit-stats'
import { dashboardStart } from '@crawlfoundry/contracts/monitoring'
import { StatesQuery } from '@crawlfoundry/contracts/orders'
import {
  Button,
  DataTable,
  Icon,
  Segments,
  Select,
  type Column,
  type SymbolName,
} from '@crawlfoundry/ui'
import { useAi } from './ai-display.ts'
import { api, RequestError } from './api.ts'
import { usePage, type Page, type Route, type Search } from './context.ts'
import type { Website } from './dashboard-data.ts'
import {
  figureOf,
  jobTotals,
  pickRows,
  siteJobs,
  type Figure,
  type Gap,
  type OpenJob,
  type Pick,
} from './dashboard-figures.ts'
import { serviceLabel, services, type Service } from './dashboard-services.ts'
import { LoadProblem } from './evidence.tsx'
import type { Label } from './messages.ts'
import { periodStep } from './period.ts'

async function servicePages(session: string, query: StatesQuery, signal: AbortSignal) {
  const page = (next: StatesQuery) => api.websiteStates(session, next, signal)
  const result = await page(query)
  while (result.next) {
    const more = await page({ ...query, after: result.next })
    result.items?.push(...(more.items ?? []))
    result.states.push(...more.states)
    result.agents.running += more.agents.running
    result.agents.waiting += more.agents.waiting
    result.agents.completed += more.agents.completed
    result.next = more.next ?? null
  }
  return result
}

export function useServiceFigures(page: Page, rows: Website[], view: string, only?: string) {
  const { data, generation, feed, search } = page
  const { session } = data.identity
  const services = view === 'services'
  const hasAgents = useAi() && rows.some((row) => row.site?.modules?.includes('agents'))
  const active = services || view === 'websites'
  const [today] = useState(Date.now)
  const period = services ? '30' : (periodStep(search.zeit) ?? '30')
  const from = dashboardStart(today, Number(period))
  const own = search.filter === 'mine'
  const query = StatesQuery.safeParse({
    view: data.view,
    figures: '1',
    organizationId: only ?? search.org,
    ...(own ? { owned: 'yes' } : { workspaceId: search.filter }),
    currentAgents: 'yes',
    from,
  })
  const states = useQuery({
    queryKey: ['website-states', generation, session, query.data],
    enabled: active && rows.length > 0 && query.success,
    queryFn: ({ signal }) =>
      query.success ? servicePages(session, query.data, signal) : Promise.reject(query.error),
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) =>
      state.data?.agents.running ||
      state.data?.agents.waiting ||
      state.data?.states.some((entry) => entry.state === 'running' || entry.state === 'queued')
        ? 15_000
        : false,
  })
  const conflict = states.error instanceof RequestError && states.error.code === 'conflict'
  useEffect(() => {
    if (conflict) feed.refresh()
  }, [conflict, feed])
  const result = active && !states.isError ? states.data : undefined
  const jobs = useMemo(
    () => result && siteJobs(result.states, new Map(rows.map((row) => [row.id, row.org]))),
    [result, rows],
  )
  return {
    items: useMemo(
      () => result?.items && new Map(result.items.map((row) => [String(row.workspaceId), row] as const)),
      [result],
    ),
    jobs,
    from,
    hasAgents,
    agents: result?.agents,
    failed: states.isError && !conflict ? states : undefined,
  }
}
type Figures = ReturnType<typeof useServiceFigures>

function Tile({
  label,
  value,
  tone,
  title,
  gap,
  ...rest
}: {
  label: Label
  value: number | undefined
  // Why there is no number yet.
  gap: Label
  tone?: 'warn' | 'bad'
  title?: string | undefined
  onClick: () => void
  'aria-pressed'?: boolean
}) {
  const { t, locale } = usePage()
  return (
    <Button
      variant="plain"
      className="db-tile"
      title={value === undefined ? t(gap) : title}
      data-viz={value ? tone : undefined}
      {...rest}
    >
      <span>{t(label)}</span>
      <b>{value?.toLocaleString(locale) ?? '–'}</b>
    </Button>
  )
}

export function AgentSummary({
  figures,
  openJobs,
  month = false,
}: {
  figures: Figures
  openJobs: (search: Search) => void
  month?: boolean
}) {
  const { t, locale } = usePage()
  const { agents, from, failed } = figures
  const costs = Array.from(figures.items?.values() ?? []).flatMap((row) => row.agents?.costCents ?? [])
  const cost = costs.length ? costs.reduce((a, b) => a + b, 0) : undefined
  const gap = failed ? 'adUnread' : 'dbMarkLoading'
  const open = (odAgents: Search['odAgents']) => () =>
    openJobs({ odAgents, odFrom: odAgents === 'completed' ? from : undefined })
  return (
    <section className="db-top" aria-label={t('dbAgents')}>
      <h2>
        <Icon name="bot" />
        {t('dbAgents')}
        {month && cost !== undefined && (
          <small>
            {t('sfCosts', {
              amount: (cost / 100).toLocaleString(locale, { style: 'currency', currency: 'EUR' }),
            })}
          </small>
        )}
        {!month && (
          <small>
            {t('dbAgentPeriod', {
              date: new Date(from).toLocaleDateString(locale, { timeZone: 'UTC' }),
            })}
          </small>
        )}
      </h2>
      <div className="db-tiles">
        <Tile gap={gap} label="running" value={agents?.running} onClick={open('running')} />
        <Tile
          gap={gap}
          label="sfWaitsForYou"
          value={agents?.waiting}
          tone="warn"
          title={agents?.waiting ? t('sfWaitsNote', { count: agents.waiting }) : undefined}
          onClick={open('waiting')}
        />
        <Tile
          gap={gap}
          label={month ? 'sfDoneMonth' : 'completed'}
          value={agents?.completed}
          onClick={open('completed')}
        />
      </div>
    </section>
  )
}

// What the agents and the jobs of these websites are doing now.
export function ServiceSummary({
  figures,
  rows,
  pick,
  choose,
  openJobs,
}: {
  figures: Figures
  rows: Website[]
  pick: Pick | undefined
  choose: (pick: Pick | undefined) => void
  openJobs: (search: Search) => void
}) {
  const { t } = usePage()
  const { jobs, failed } = figures
  const gap = failed ? 'adUnread' : 'dbMarkLoading'
  const total =
    jobs &&
    jobTotals(
      jobs,
      rows.map((row) => row.id),
    )
  const toggle = (value: Pick) => ({
    'aria-pressed': pick === value,
    onClick: () => choose(pick === value ? undefined : value),
  })
  return (
    <div className="db-tops" data-one={!figures.hasAgents || undefined}>
      {figures.hasAgents && <AgentSummary figures={figures} openJobs={openJobs} month />}
      <section className="db-top" aria-label={t('jobs')}>
        <h2>
          <Icon name="jobs" />
          {t('jobs')}
          <small>{t('sfMonth')}</small>
        </h2>
        <div className="db-tiles">
          <Tile gap={gap} label="running" value={total?.running} {...toggle('underway')} />
          <Tile gap={gap} label="queued" value={total?.queued} {...toggle('underway')} />
          <Tile
            gap={gap}
            label="sfNeedsYou"
            value={total?.open}
            tone="warn"
            title={total?.open ? t('sfOpenNote') : undefined}
            {...toggle('attention')}
          />
          <Tile
            gap={gap}
            label="failed"
            value={total?.failed}
            tone="bad"
            title={total?.failed ? t('sfFailedNote') : undefined}
            {...toggle('attention')}
          />
        </div>
      </section>
    </div>
  )
}

const destinations = {
  audit: '/audit',
  rankings: '/rankings',
  content: '/content',
  visibility: '/ki/tracking',
  backlinks: '/backlinks',
  reports: '/berichte',
} as const satisfies Record<Service, Route>
const measures = {
  audit: 'asHealth',
  rankings: 'sfTopTen',
  visibility: 'sfNamesYou',
  content: 'sfPagesOpen',
  backlinks: 'sfDomains',
  reports: 'sfReady',
} as const satisfies Record<Service, Label>
const order: readonly Service[] = ['audit', 'rankings', 'visibility', 'content', 'backlinks', 'reports']
const gaps = {
  loading: 'dbMarkLoading',
  unmeasured: 'sfUnmeasured',
  off: 'sfModuleOff',
  empty: 'sfEmpty',
  failed: 'sfFailed',
  noRight: 'sfNoRight',
} as const satisfies Record<Gap, Label>
const levels = {
  good: ['good', 'sfHealthGood'],
  fair: ['warn', 'sfHealthFair'],
  weak: ['bad', 'sfHealthWeak'],
} as const
const jobWords = {
  running: ['sfJobRunning', undefined, 'refresh'],
  queued: ['sfJobQueued', undefined, 'clock'],
  partial: ['sfJobPartial', 'warn', 'warning'],
  unresolved: ['sfJobOpen', 'warn', 'warning'],
  failed: ['sfJobFailed', 'bad', 'warning'],
} as const satisfies Record<OpenJob['state'], readonly [Label, string | undefined, SymbolName]>

function FigureCell({ row, service, figure }: { row: Website; service: Service; figure: Figure }) {
  const { t, locale, openSite, href } = usePage()
  const name = t(serviceLabel(service))
  const { site } = row
  const missing = 'missing' in figure
  const level = missing || service !== 'audit' ? undefined : levels[healthLevel(figure.value)]
  const text = missing
    ? '–'
    : service === 'visibility'
      ? (figure.value / 100).toLocaleString(locale, { style: 'percent' })
      : figure.value.toLocaleString(locale)
  const description = missing
    ? t(gaps[figure.missing])
    : level
      ? t(level[1], { value: figure.value })
      : text + ' ' + t(measures[service])
  const about = !missing && figure.partial ? description + ' · ' + t('sfPartial') : description
  if (
    !site ||
    (missing &&
      (figure.missing === 'off' || figure.missing === 'noRight' || figure.missing === 'loading'))
  )
    return (
      <span
        className={missing && figure.missing === 'loading' ? 'db-value db-wait' : 'db-value'}
        title={about}
      >
        <span aria-hidden="true">{text}</span>
        <span className="sr">{about}</span>
      </span>
    )
  const change = !missing && figure.previous !== null ? figure.value - figure.previous : 0
  return (
    <span className="db-figure">
      <Button
        variant="link"
        className="db-value"
        data-viz={level?.[0]}
        title={about}
        aria-label={[t('dbOpenTool', { service: name, domain: row.domain }), about].join('. ')}
        href={href(destinations[service], { site: row.id })}
        onClick={() => openSite(site, destinations[service])}
      >
        {text}
        {!missing && figure.partial && <Icon name="warning" />}
      </Button>
      {change !== 0 && (
        <span className={'db-delta ' + (change > 0 ? 'up' : 'down')} title={t('sfCompared')}>
          <Icon name={change > 0 ? 'up' : 'down'} />
          {Math.abs(change).toLocaleString(locale)}
        </span>
      )}
    </span>
  )
}

function JobState({ jobs, open }: { jobs: OpenJob[]; open: (state: OpenJob['state']) => void }) {
  const { t } = usePage()
  const words = ({ state, count }: OpenJob) => t(jobWords[state][0], { count })
  const [first] = jobs
  if (!first) return null
  const [, tone, icon] = jobWords[first.state]
  return (
    <Button
      variant="link"
      className="db-open-job"
      data-viz={tone}
      title={jobs.length > 1 ? jobs.map(words).join(', ') : t('dbViewJobs')}
      onClick={() => open(first.state)}
    >
      <Icon name={icon} />
      {words(first)}
    </Button>
  )
}

export function ServiceTable({
  figures,
  rows,
  owner,
  openJobs,
}: {
  figures: Figures
  rows: Website[]
  // The client and the organization of a website.
  owner: (row: Website) => string
  openJobs: (search: Search) => void
}) {
  const { t, openSite, href, search } = usePage()
  const { jobs, failed } = figures
  if (failed) return <LoadProblem query={failed} />
  const shown = order.find((service) => service === search.odArea) ?? 'audit'
  const table = new Map(
    rows.map((row) => [row.id, order.map((s) => figureOf(row.site, s, figures.items))]),
  )
  const figure = (row: Website, i: number): Figure => table.get(row.id)?.[i] ?? { missing: 'off' }
  const value = (row: Website, i: number) => {
    const found = figure(row, i)
    return 'value' in found ? found.value : null
  }
  const columns: Column<Website>[] = [
    {
      id: 'site',
      title: t('site'),
      mobile: true,
      sort: (row) => row.domain,
      display: (row) => {
        const { site } = row
        const note = owner(row)
        return (
          <Button
            className="site-link"
            variant="link"
            title={row.domain}
            href={href('/uebersicht', { site: row.id })}
            onClick={() => site && openSite(site)}
          >
            <span className="db-monogram" aria-hidden="true" data-viz="neutral">
              {row.domain[0]?.toUpperCase()}
            </span>
            <span className="cell-label">
              <bdi>{row.domain}</bdi>
              {note && <small className="sub">{note}</small>}
            </span>
          </Button>
        )
      },
    },
    ...order.map((service, i): Column<Website> => {
      const title = t(serviceLabel(service))
      const measured = rows.some((row) => value(row, i) !== null)
      return {
        id: service,
        title,
        numeric: true,
        mobile: service === shown,
        sortLabel: title + ', ' + t(measures[service]),
        header: (
          <span className="db-measure">
            <span>{title}</span> <small>{t(measures[service])}</small>
          </span>
        ),
        // Nothing to compare, so there is no order to choose either.
        ...(measured && {
          sort: (row: Website) => value(row, i) ?? 0,
          unknown: (row: Website) => value(row, i) === null,
        }),
        display: (row) => (
          <span className="db-service-cell">
            <FigureCell row={row} service={service} figure={figure(row, i)} />
            <JobState
              jobs={jobs?.get(row.id)?.[service] ?? []}
              open={(odState) =>
                openJobs({ filter: row.id, odArea: service, odState, odFrom: figures.from })
              }
            />
          </span>
        ),
      }
    }),
  ]
  return (
    <div className="db-services">
      <DataTable
        caption={t('services')}
        rows={rows}
        columns={columns}
        identify={(row) => row.id}
        empty={null}
      />
    </div>
  )
}

// What the list shows. On a phone it holds one service at a time, chosen here as well.
export function ServiceTools({
  figures,
  rows,
  pick,
  change,
}: {
  figures: Figures
  rows: Website[]
  pick: Pick | undefined
  change: (search: Search) => void
}) {
  const { t, search } = usePage()
  const { jobs } = figures
  const choices = { all: 'sfAll', attention: 'sfNeedsYou', underway: 'current' } as const
  return (
    <>
      <Segments
        label={t('sfFilter')}
        value={pick ?? 'all'}
        options={(['all', 'attention', 'underway'] as const).map((value) => ({
          value,
          label: t(choices[value]),
          // The place stays reserved while the numbers load.
          count: jobs ? String(pickRows(rows, jobs, value === 'all' ? undefined : value).length) : '–',
        }))}
        change={(value) => change({ status: value === 'all' ? undefined : value })}
      />
      <span className="db-service-choice">
        <Select<Service>
          label={t('service')}
          value={services.find((service) => service === search.odArea) ?? 'audit'}
          options={order.map((value) => ({
            value,
            label: t(serviceLabel(value)) + ': ' + t(measures[value]),
          }))}
          change={(odArea) => change({ odArea })}
        />
      </span>
    </>
  )
}
