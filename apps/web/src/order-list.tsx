import { useEffect, useState, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  OrderQuery,
  OrderKind,
  OrderOrigin,
  OrderStatus,
  type Order,
  type OrderAgentFilter,
  type OrderConnection,
} from '@crawlfoundry/contracts/orders'
import { Button, Loading, Notice, Select } from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import { type Search, displayDate, usePage } from './context.ts'
import { BundleDetails } from './order-bundle.tsx'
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

const emptyAgents: OrderConnection[] = []

type AgentFilterState = {
  session: string | undefined
  selected: OrderAgentFilter | undefined
  agents: OrderConnection[]
  known: Map<string, OrderConnection>
}

let agentStore: AgentFilterState = {
  session: undefined,
  selected: undefined,
  agents: emptyAgents,
  known: new Map(),
}
const agentListeners = new Set<() => void>()
const subscribeAgentStore = (listener: () => void) => {
  agentListeners.add(listener)
  return () => {
    agentListeners.delete(listener)
  }
}
const getAgentStore = () => agentStore
const emitAgentStore = () => {
  for (const listener of agentListeners) listener()
}
const sameAgents = (a: OrderConnection[], b: OrderConnection[]) =>
  a.length === b.length &&
  a.every(
    (entry, i) => entry.id === b[i]?.id && entry.client === b[i]?.client && entry.kind === b[i]?.kind,
  )

function setSelectedAgent(session: string, selected?: OrderAgentFilter) {
  if (agentStore.session === session && agentStore.selected === selected) return
  agentStore =
    agentStore.session === session
      ? { ...agentStore, selected }
      : { session, selected, agents: emptyAgents, known: new Map() }
  emitAgentStore()
}

function syncAgentStore(active: boolean, session: string, agents: OrderConnection[]) {
  if (!active) {
    if (agentStore.selected === undefined && !agentStore.agents.length && !agentStore.known.size) return
    agentStore = { session, selected: undefined, agents: emptyAgents, known: new Map() }
    emitAgentStore()
    return
  }
  const sameSession = agentStore.session === session
  if (sameSession && sameAgents(agentStore.agents, agents)) return
  const known = sameSession ? new Map(agentStore.known) : new Map<string, OrderConnection>()
  for (const agent of agents) known.set(agent.id, agent)
  agentStore = {
    session,
    selected: sameSession ? agentStore.selected : undefined,
    agents,
    known,
  }
  emitAgentStore()
}

export function useOrders(active: boolean) {
  const { data, site, filterText, search, generation, feed, t, path, go } = usePage()
  const agentState = useSyncExternalStore(subscribeAgentStore, getAgentStore, getAgentStore)
  const selectedAgent = agentState.session === data.identity.session ? agentState.selected : undefined
  const query = OrderQuery.safeParse({
    view: data.view,
    organizationId: path === '/organisation' ? site.organizationId : search.org,
    workspaceId: search.filter,
    term: filterText.trim().toLowerCase(),
    status: search.status,
    kind: search.dienst,
    origin: search.ausloeser,
    agent: selectedAgent,
    mine: search.zuordnung === 'mine' ? true : undefined,
    cursor: search.position,
  })
  const request = useQuery({
    queryKey: ['orders', generation, data.identity.session, query.data],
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
  const agents = result?.agents ?? emptyAgents
  useEffect(() => {
    syncAgentStore(active, data.identity.session, agents)
  }, [active, data.identity.session, agents])
  useEffect(
    () => () => syncAgentStore(false, data.identity.session, emptyAgents),
    [data.identity.session],
  )
  const counts: Record<string, number | undefined> = result?.counts ?? {}
  return {
    rows: result?.rows ?? [],
    agentChosen: selectedAgent !== undefined,
    total: result?.total,
    counts,
    previous: result?.previous,
    next: result?.next,
    status:
      !query.success || request.isError ? (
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

export function OrderFilters({ change }: { change: (patch: Search) => void }) {
  const { data, search, t } = usePage()
  const agentState = useSyncExternalStore(subscribeAgentStore, getAgentStore, getAgentStore)
  const selectedAgent = agentState.session === data.identity.session ? agentState.selected : undefined
  const list = [...(agentState.session === data.identity.session ? agentState.agents : emptyAgents)]
  if (
    selectedAgent &&
    selectedAgent !== 'person' &&
    selectedAgent !== 'connection' &&
    !list.some((agent) => agent.id === selectedAgent)
  ) {
    const saved = agentState.known.get(selectedAgent)
    if (saved) list.push(saved)
  }
  const clientCounts = new Map<string, number>()
  for (const agent of list) clientCounts.set(agent.client, (clientCounts.get(agent.client) ?? 0) + 1)
  return (
    <>
      <Select<OrderKind | ''>
        label={t('service')}
        value={search.dienst ?? ''}
        options={[
          { value: '', label: t('dbAnyService') },
          ...OrderKind.options.map((value) => ({ value, label: t(orderKindLabel(value)) })),
        ]}
        change={(value) => change({ dienst: value || undefined })}
      />
      <Select
        label={t('status')}
        value={search.status ?? ''}
        options={[
          { value: '', label: t('allStates') },
          ...OrderStatus.options.map((value) => ({ value, label: t(orderStatusLabel(value)) })),
        ]}
        change={(value) => change({ status: value || undefined })}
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
      <Select
        label={t('odTriggeredBy')}
        value={selectedAgent ?? ''}
        options={[
          { value: '', label: t('odAllSources') },
          { value: 'person', label: t('odPerson') },
          { value: 'connection', label: t('odConnections') },
          ...list.map((agent) => ({
            value: agent.id,
            label:
              (clientCounts.get(agent.client) ?? 0) > 1
                ? `${agent.client} (${agent.kind.toUpperCase()} · ${agent.id.slice(0, 8)})`
                : agent.client,
          })),
        ]}
        change={(value) => {
          setSelectedAgent(data.identity.session, value || undefined)
          if (search.position) change({ position: undefined })
        }}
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

const service = {
  audit: 'audit',
  metrics: 'rankings',
  serp: 'rankings',
  tracking: 'rankings',
  domainSnapshot: 'reports',
  marketLinks: 'backlinks',
  visibility: 'visibility',
  companyBrief: 'content',
  reviewAnswer: 'content',
  websiteAnalysis: 'content',
  localVolume: 'rankings',
} as const
const serviceOf = (order: Order) =>
  order.kind !== 'bundle' ? service[order.kind] : order.detail.name === 'links' ? 'backlinks' : 'reports'
const orderKey = (job: Order) => [job.workspaceId, job.kind, job.operationId].join(':')
export function OrderRows({ rows }: { rows: Order[] }) {
  const { data, locale, t, openSite, path, search } = usePage()
  const [selected, choose] = useState<string>()
  const sites = new Map(data.sites.map((s) => [s.workspaceId, s]))
  const links = useBatchJobLinks(rows.map((r) => ({ workspaceId: r.workspaceId, jobId: r.operationId })))
  const entries = rows.flatMap((order) => {
    const site = sites.get(order.workspaceId)
    if (!site) return []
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
    return [
      {
        id,
        order,
        site,
        ...(scheduleLink ? { scheduleLink } : {}),
        state: order.status,
        service: serviceOf(order),
        title,
        label: site.domain,
        description: [
          target,
          rival && t('mrGapFor', { rival }),
          detail.channel === 'bundle' &&
            t('odBundleDone', { done: detail.delivered, total: detail.ordered }),
          t(orderOriginLabel(order.origin)),
          order.agent ? order.agent.client : t('odPerson'),
          slot !== undefined && t('odScheduled') + ' ' + displayDate(slot, locale),
          short,
        ]
          .filter(Boolean)
          .join(' · '),
        domain: site.displayName ?? site.domain,
        organization: site.organization,
        when: displayDate(order.createdAt, locale),
        open: () => choose(id),
        openRun:
          order.kind === 'audit'
            ? () =>
                openSite(site, '/lauf', {
                  ...search,
                  from: path === '/organisation' ? 'organization' : 'jobs',
                  job: order.operationId,
                })
            : undefined,
      },
    ]
  })
  const current = entries.find((row) => row.id === selected)
  return (
    <>
      <JobRows rows={entries} />
      {current &&
        (current.order.kind === 'bundle' ? (
          <BundleDetails
            key={current.id}
            order={current.order}
            site={current.site}
            close={() => choose(undefined)}
          />
        ) : (
          <OrderDetails
            key={current.id}
            order={current.order}
            site={current.site}
            close={() => choose(undefined)}
            openAudit={current.openRun ?? (() => choose(undefined))}
          />
        ))}
    </>
  )
}
