import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  orderServices,
  OrderQuery,
  OrderKind,
  OrderOrigin,
  OrderStatus,
  type Order,
  type OrderAgentFilter,
} from '@crawlfoundry/contracts/orders'
import { Button, Loading, Notice, Select } from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import { type Search, displayDate, usePage } from './context.ts'
import { keepRows } from './feature-state.tsx'
import { BundleDetails } from './order-bundle.tsx'
import { serviceLabel } from './dashboard-services.ts'
import { JobRows } from './dashboard-jobs.tsx'
import { useBatchJobLinks } from './automation-job-backref.tsx'
import {
  OrderDetails,
  orderKindLabel,
  orderStatusLabel,
  orderOriginLabel,
  orderTitle,
} from './order-details.tsx'
import { answerCount } from './visibility-run-lines.tsx'

const agentStates = {
  running: 'running',
  waiting: 'sfWaitsForYou',
  completed: 'completed',
} as const

// Changing the status keeps the service chosen on the dashboard.
export function orderStatusFilter(search: Search, status: Search['status']): Search {
  return {
    status,
    odArea: search.odAgents ? 'agents' : search.odArea,
    odState: undefined,
    odAgents: undefined,
  }
}

const runStates = {
  queued: 'queued',
  running: 'current',
  completed: 'completed',
  partial: 'koPartial',
  failed: 'failed',
  unresolved: 'sfNeedsYou',
  cancelled: 'cancelled',
} as const

export function useOrders(active: boolean) {
  const { data, site, filterText, search, generation, feed, t, path, go } = usePage()
  const selectedAgent = search.orderAgent
  const query = OrderQuery.safeParse({
    view: data.view,
    organizationId: path === '/organisation' ? site.organizationId : search.org,
    ...(search.filter === 'mine' ? { owned: 'yes' } : { workspaceId: search.filter }),
    service: search.odArea,
    state: search.odState,
    agentState: search.odAgents,
    from: search.odFrom,
    receipt: search.receipt,
    term: filterText.trim().toLowerCase(),
    status: search.status,
    kind: search.dienst,
    origin: search.ausloeser,
    agent: selectedAgent,
    mine: search.zuordnung === 'mine' ? true : undefined,
    cursor: search.position,
  })
  const queryKey = ['orders', generation, data.identity.session, query.data]
  const request = useQuery({
    queryKey,
    placeholderData: keepRows(queryKey),
    enabled: active && query.success,
    queryFn: ({ signal }) =>
      query.success ? api.orders(data.identity.session, query.data, signal) : null,
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) =>
      state.data?.counts.queued ||
      state.data?.counts.running ||
      state.data?.counts.waiting ||
      state.data?.counts.checking ||
      state.data?.counts.acceptance_unknown
        ? 5000
        : false,
  })
  const conflict = request.error instanceof RequestError && request.error.code === 'conflict'
  useEffect(() => {
    if (!active) return
    if (conflict || (!query.success && search.position)) {
      if (search.position) go(path, { ...search, position: undefined }, true)
      if (conflict) feed.refresh()
    }
  }, [active, conflict, feed, search.position, query.success])
  const result = active && !request.isError && query.success ? request.data : null
  const counts: Record<string, number | undefined> = result?.counts ?? {}
  return {
    rows: result?.rows ?? [],
    agents: result?.agents ?? [],
    own: result?.ownAgents ?? [],
    total: result?.total,
    counts,
    // Rows still on their way have no next ones yet, the shown ones already led here.
    previous: request.isPlaceholderData ? undefined : result?.previous,
    next: request.isPlaceholderData ? undefined : result?.next,
    status:
      !query.success || (request.isError && !conflict) ? (
        <Notice
          tone="red"
          title={t(!query.success ? 'notAvailable' : errorLabel(request.error))}
          action={
            <Button
              onClick={() => {
                if (!query.success) feed.restart()
                else request.refetch().catch(() => undefined)
              }}
            >
              {t('retry')}
            </Button>
          }
        />
      ) : !result ? (
        <Loading label={t('loading')} />
      ) : null,
  }
}

export function OrderFilters({
  change,
  orders,
}: {
  change: (patch: Search) => void
  orders: ReturnType<typeof useOrders>
}) {
  const { search, t, locale } = usePage()
  const selectedAgent = search.orderAgent
  const list = orders.agents
  const own = orders.own.map(({ id, name }) => ({
    value: 'agent:' + id,
    label: (name ?? t('agAgent')) + ' · ' + id.slice(0, 8),
  }))
  const missing =
    selectedAgent &&
    !['connection', 'person'].includes(selectedAgent) &&
    !list.some((a) => a.id === selectedAgent) &&
    !own.some((a) => a.value === selectedAgent)
  const clientCounts = new Map<string, number>()
  for (const agent of list) clientCounts.set(agent.client, (clientCounts.get(agent.client) ?? 0) + 1)
  // A choice from the services of the dashboard stands first until another one replaces it.
  const { odArea, odState, odAgents } = search
  const area = odAgents || odArea === 'agents' ? t('dbAgents') : odArea && t(serviceLabel(odArea))
  const state = odAgents ? t(agentStates[odAgents]) : odState && t(runStates[odState])
  return (
    <>
      {search.odFrom !== undefined && (
        <Button variant="link" icon="close" onClick={() => change({ odFrom: undefined })}>
          {t('dbJobsSince', {
            date: new Date(search.odFrom).toLocaleDateString(locale, { timeZone: 'UTC' }),
          })}
        </Button>
      )}
      {search.receipt && (
        <Button variant="link" icon="close" onClick={() => change({ receipt: undefined })}>
          {t('openRun')} · {search.receipt.slice(0, 8)}
        </Button>
      )}
      <Select<OrderKind | 'chosen' | ''>
        label={t('service')}
        value={area ? 'chosen' : (search.dienst ?? '')}
        options={[
          { value: '', label: t('dbAnyService') },
          ...(area ? [{ value: 'chosen' as const, label: area }] : []),
          ...OrderKind.options.map((value) => ({ value, label: t(orderKindLabel(value)) })),
        ]}
        change={(value) => {
          if (value !== 'chosen')
            change({
              dienst: value || undefined,
              odArea: undefined,
              odAgents: undefined,
              receipt: undefined,
            })
        }}
      />
      <Select
        label={t('status')}
        value={state ? 'chosen' : (search.status ?? '')}
        options={[
          { value: '', label: t('allStates') },
          ...(state ? [{ value: 'chosen', label: state }] : []),
          ...OrderStatus.options.map((value) => ({ value, label: t(orderStatusLabel(value)) })),
        ]}
        change={(value) => {
          if (value !== 'chosen') change(orderStatusFilter(search, value || undefined))
        }}
      />
      <Select<OrderOrigin | ''>
        label={t('odTrigger')}
        value={search.ausloeser ?? ''}
        options={[
          { value: '', label: t('odAllTriggers') },
          ...OrderOrigin.options.map((value) => ({ value, label: t(orderOriginLabel(value)) })),
        ]}
        change={(value) => change({ ausloeser: value || undefined })}
      />
      <Select<OrderAgentFilter>
        label={t('odTriggeredBy')}
        value={selectedAgent ?? ''}
        options={[
          { value: '', label: t('odAllSources') },
          { value: 'person', label: t('odPerson') },
          { value: 'connection', label: t('odConnections') },
          ...own,
          ...(missing && selectedAgent ? [{ value: selectedAgent, label: t('notAvailable') }] : []),
          ...list.map((agent) => ({
            value: agent.id,
            label:
              (clientCounts.get(agent.client) ?? 0) > 1
                ? `${agent.client} (${agent.kind.toUpperCase()} · ${agent.id.slice(0, 8)})`
                : agent.client,
          })),
        ]}
        change={(value) => change({ orderAgent: value || undefined })}
      />
      <Select<'mine' | ''>
        label={t('odAssignment')}
        value={search.zuordnung ?? ''}
        options={[
          { value: '', label: t('allJobs') },
          { value: 'mine', label: t('odMine') },
        ]}
        change={(value) => change({ zuordnung: value || undefined })}
      />
    </>
  )
}

const serviceOf = (order: Order) => {
  if (order.kind === 'bundle') return order.detail.name === 'links' ? 'backlinks' : 'reports'
  const service = orderServices[order.kind]
  return service === 'agents' ? 'content' : service
}
const orderKey = (job: Order) => [job.workspaceId, job.kind, job.operationId].join(':')
export function OrderRows({ rows }: { rows: Order[] }) {
  const { data, locale, t, openSite, path, search, go, setFilterText } = usePage()
  const [selected, choose] = useState<string>()
  const sites = new Map(data.sites.map((s) => [s.workspaceId, s]))
  const links = useBatchJobLinks(
    rows.flatMap((r) => (r.workspaceId ? [{ workspaceId: r.workspaceId, jobId: r.operationId }] : [])),
  )
  const entries = rows.flatMap((order) => {
    const site = order.workspaceId ? sites.get(order.workspaceId) : undefined
    if (
      order.workspaceId &&
      (!site || (order.organizationId && site.organizationId !== order.organizationId))
    )
      return []
    const organization =
      site?.organization ??
      data.directory?.organizations.find((o) => o.organizationId === order.organizationId)?.name ??
      order.organizationId ??
      ''
    const id = orderKey(order)
    const title = orderTitle(order, t)
    const short = order.operationId.slice(0, 8)
    const { detail } = order
    const target =
      detail.channel === 'market' || detail.channel === 'bundle'
        ? detail.domain
        : detail.channel === 'visibility'
          ? detail.model
          : detail.channel === 'visibilityRun'
            ? t('vsAnswersOf', answerCount(detail.lines))
            : null
    const rival = detail.channel === 'market' && detail.report?.rival
    const slot = detail.channel === 'market' ? detail.scheduledAt : undefined
    const scheduleLink = links.get(order.operationId)
    function destination() {
      const link = order.target
      if (link?.kind === 'domainCheck' && typeof link.id === 'number')
        return () => go('/tools', { tool: 'check', org: order.organizationId, check: Number(link.id) })
      if (!site) return
      if (order.kind === 'audit')
        return () =>
          openSite(site, '/lauf', {
            ...search,
            from: path === '/organisation' ? 'organization' : 'jobs',
            job: order.operationId,
          })
      if (link?.kind === 'area' && typeof link.id === 'string')
        return () => openSite(site, '/gebiet', { areaDoc: String(link.id) })
      if (link?.kind === 'discovery')
        return () => openSite(site, '/keywords', { kwRun: Number(link.id) })
      if (order.detail.channel === 'work' && !search.receipt)
        return () => {
          setFilterText('')
          go(path, {
            ansicht: 'jobs',
            org: site.organizationId,
            filter: site.workspaceId,
            receipt: order.operationId,
          })
        }
      return undefined
    }
    return [
      {
        id,
        order,
        ...(site && { site }),
        ...(scheduleLink ? { scheduleLink } : {}),
        state: order.status,
        service: serviceOf(order),
        title,
        label: site?.domain ?? organization,
        description: [
          target,
          rival && t('mrGapFor', { rival }),
          detail.channel === 'bundle' &&
            t('odBundleDone', { done: detail.delivered, total: detail.ordered }),
          t(orderOriginLabel(order.origin)),
          order.kind === 'agent'
            ? (order.detail.subject ?? t('agAgent'))
            : (order.agent?.client ?? t('odPerson')),
          slot !== undefined && t('odScheduled') + ' ' + displayDate(slot, locale),
          short,
        ]
          .filter(Boolean)
          .join(' · '),
        domain:
          site?.displayName ??
          site?.domain ??
          (detail.channel === 'work' && detail.subject ? detail.subject : organization),
        organization,
        when: displayDate(order.createdAt, locale),
        open: () => choose(id),
        openRun: destination(),
      },
    ]
  })
  const current = entries.find((row) => row.id === selected)
  const run = entries.find(
    (row) => row.order.operationId === search.receipt && row.order.kind === 'agent',
  )
  const work = run?.order.detail.channel === 'work' ? run.order.detail : undefined
  const task = work?.taskId
  const target = run?.site
  return (
    <>
      {run && work && (
        <section className="panel stack">
          <h2>{work.subject ?? run.title}</h2>
          <span>
            {run.domain} · {run.when} ·{' '}
            {t(work.awaiting ? 'sfWaitsForYou' : orderStatusLabel(run.state))}
          </span>
          {task && target && (
            <Button
              variant="link"
              onClick={() => openSite(target, '/action', { task, action: 'laeufe' })}
            >
              {t('acTask')}
            </Button>
          )}
        </section>
      )}
      <JobRows rows={entries} />
      {current &&
        (current.order.kind === 'bundle' ? (
          current.site && (
            <BundleDetails
              key={current.id}
              order={current.order}
              site={current.site}
              close={() => choose(undefined)}
            />
          )
        ) : (
          <OrderDetails
            key={current.id}
            order={current.order}
            site={current.site}
            close={() => choose(undefined)}
            openAudit={current.openRun ?? (() => choose(undefined))}
            organization={current.organization}
          />
        ))}
    </>
  )
}
