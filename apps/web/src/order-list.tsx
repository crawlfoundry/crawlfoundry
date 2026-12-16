import { useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  OrderQuery,
  OrderKind,
  OrderOrigin,
  OrderStatus,
  type Order,
} from '@crawlfoundry/contracts/orders'
import { Button, Loading, Notice, Select } from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import { type Search, displayDate, usePage } from './context.ts'
import { JobRows } from './dashboard-jobs.tsx'
import {
  OrderDetails,
  orderKindLabel,
  orderStatusLabel,
  orderOriginLabel,
  orderTitle,
} from './order-details.tsx'

export function useOrders(active: boolean) {
  const { data, site, filterText, search, generation, feed, t, path, go } = usePage()
  const query = OrderQuery.safeParse({
    view: data.view,
    organizationId: path === '/organisation' ? site.organizationId : search.org,
    workspaceId: search.filter,
    term: filterText.trim().toLowerCase(),
    status: search.status,
    kind: search.dienst,
    origin: search.ausloeser,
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
  const counts: Record<string, number | undefined> = result?.counts ?? {}
  return {
    rows: result?.rows ?? [],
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
  const { search, t } = usePage()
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
} as const
const orderKey = (job: Order) => [job.workspaceId, job.kind, job.operationId].join(':')
export function OrderRows({ rows }: { rows: Order[] }) {
  const { data, locale, t, openSite, path, search } = usePage()
  const [selected, choose] = useState<string>()
  const sites = new Map(data.sites.map((s) => [s.workspaceId, s]))
  const entries = rows.flatMap((order) => {
    const site = sites.get(order.workspaceId)
    if (!site) return []
    const id = orderKey(order)
    const title = orderTitle(order, t)
    const short = order.operationId.slice(0, 8)
    const { detail } = order
    const target =
      detail.channel === 'market' ? detail.domain : detail.channel === 'visibility' ? detail.model : null
    const rival = detail.channel === 'market' && detail.report?.rival
    const slot = detail.channel === 'market' ? detail.scheduledAt : undefined
    return [
      {
        id,
        order,
        site,
        state: order.status,
        service: service[order.kind],
        title,
        label: site.domain,
        description: [
          target,
          rival && t('mrGapFor', { rival }),
          t(orderOriginLabel(order.origin)),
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
      {current && (
        <OrderDetails
          key={current.id}
          order={current.order}
          site={current.site}
          close={() => choose(undefined)}
          openAudit={current.openRun ?? (() => choose(undefined))}
        />
      )}
    </>
  )
}
