import { useEffect, useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { hc } from 'hono/client'
import {
  DomainData,
  DomainDataOrder,
  DomainDataOrders,
  DomainDataQuote,
  LinkDataOrder,
  LinkDataOrders,
  LinkDataQuote,
  type DomainPart,
  type LinkPart,
  type SuppliedData,
  type SupplierOffer,
} from '@crawlfoundry/contracts/data-suppliers'
import { DomainKeywords } from '@crawlfoundry/contracts/domain-insights'
import { z } from 'zod'
import { ExportFile } from '@crawlfoundry/contracts/exports'
import { LinkData, type SuppliedFile } from '@crawlfoundry/contracts/link-report'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { PurchaseLimit } from '@crawlfoundry/contracts/order-money'
import type { SupplierDomainApi } from '@crawlfoundry/server/supplier-domains'
import type { SupplierLinkApi } from '@crawlfoundry/server/supplier-links'
import { budgets, read } from './api-response.ts'
import { usePage } from './context.ts'
import { useDataSources } from './data-sources.tsx'

// Domain and link data of the second supplier: what is stored, how its purchases go and what
// further values would cost. Nothing is asked while only one supplier is connected.
export type SecondOffer = Omit<SupplierOffer, 'keywords' | 'supplier'> & {
  blocked: 'limit' | null
  remainingCents: number | null
  limit?: PurchaseLimit | null | undefined
}
export type SecondTerms = {
  // Null: everything asked for is current.
  offer: SecondOffer | null
  // The parts that are bought and those that are still current and cost nothing.
  due: string[]
  current: string[]
  // When the oldest of the current parts was measured.
  currentAt: number
}
export type SecondConsent = Pick<SupplierOffer, 'id' | 'priceVersion' | 'maximumCents'> & {
  confirmed: true
}

export function useSuppliedApi() {
  const { data, site } = usePage()
  const { session } = data.identity
  const { workspaceId, accessRevision } = site
  return useMemo(() => {
    const options = {
      headers: { ...budgets, 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision },
    }
    const param = { workspaceId }
    const domains = hc<SupplierDomainApi>('/', options).api.v1.workspaces[':workspaceId'].domains
    const links = hc<SupplierLinkApi>('/', options).api.v1.workspaces[':workspaceId'].links
    const once = (key: string) => ({ headers: { 'Idempotency-Key': key } })
    return {
      domain: (query: { domain: string; market: string }, signal: AbortSignal) =>
        read(domains.data.$get({ param, query }, { init: { signal } }), DomainData),
      lostKeywords: (
        json: { domain: string; market: Market; limit: number; cursor?: string },
        signal: AbortSignal,
      ) => read(domains['lost-keywords'].$post({ param, json }, { init: { signal } }), DomainKeywords),
      domainOrders: (signal: AbortSignal) =>
        read(domains.orders.data.$get({ param }, { init: { signal } }), DomainDataOrders),
      domainQuote: (json: { domain: string; market: Market['market']; parts: DomainPart[] }) =>
        read(domains.quotes.data.$post({ param, json }), DomainDataQuote),
      buyDomain: (json: SecondConsent, key: string) =>
        read(domains.orders.data.$post({ param, json }, once(key)), DomainDataOrder),
      links: (query: { domain: string; limit?: string; cursor?: string }, signal: AbortSignal) =>
        read(links.data.$get({ param, query }, { init: { signal } }), LinkData),
      linkFile: async (json: SuppliedFile & { listId: string }, signal: AbortSignal) => {
        const file = await read(links.export.$post({ param, json }, { init: { signal } }), ExportFile)
        const pending = fetch(`/api/v1/sites/${workspaceId}/exports/${file.id}`, { ...options, signal })
        const answer = await pending.catch(() => undefined)
        if (!answer?.ok) return read(pending, z.never())
        return { name: file.name, content: await answer.blob() }
      },
      linkOrders: (signal: AbortSignal) =>
        read(links.orders.data.$get({ param }, { init: { signal } }), LinkDataOrders),
      linkQuote: (json: { domain: string; parts: LinkPart[]; limit: LinkDataQuote['limit'] }) =>
        read(links.quotes.data.$post({ param, json }), LinkDataQuote),
      buyLinks: (json: SecondConsent, key: string) =>
        read(links.orders.data.$post({ param, json }, once(key)), LinkDataOrder),
    }
  }, [session, workspaceId, accessRevision])
}

// Who leads for this kind of data. Undefined while there is only one supplier.
export function useLeading(kind: SuppliedData) {
  const { site } = usePage()
  const { sources } = useDataSources(site.workspaceId)
  if (sources?.metricsOnly && kind !== 'keywordMetrics') return undefined
  return sources?.second ? sources.kinds.find((entry) => entry.kind === kind)?.leading : undefined
}

type Order = (DomainDataOrders | LinkDataOrders)['items'][number]
type DomainDataOrders = Awaited<ReturnType<ReturnType<typeof useSuppliedApi>['domainOrders']>>
type LinkDataOrders = Awaited<ReturnType<ReturnType<typeof useSuppliedApi>['linkOrders']>>

// Stored values and purchases of one domain. The page follows a purchase until it is done.
export function useStored<T>({
  name,
  enabled,
  load,
  orders,
  mine,
  newest,
}: {
  name: readonly unknown[]
  enabled: boolean
  load: (signal: AbortSignal) => Promise<T>
  orders: (signal: AbortSignal) => Promise<{ items: Order[] }>
  mine: (order: Order) => boolean
  // When the stored values were measured last.
  newest: (value: T) => number
}) {
  const { site, generation } = usePage()
  const scope = [generation, site.workspaceId, site.accessRevision, ...name]
  const stored = useQuery({
    queryKey: ['supplied', ...scope],
    enabled,
    retry: false,
    queryFn: ({ signal }) => load(signal),
  })
  const bought = useQuery({
    queryKey: ['supplied-orders', ...scope],
    enabled: enabled && site.canStart,
    retry: false,
    queryFn: async ({ signal }) => (await orders(signal)).items.filter(mine),
    refetchInterval: ({ state }) => (state.data?.some(open) ? 3000 : false),
  })
  const running = !!bought.data?.some(open)
  // A purchase may be done before the page sees it for the first time, so what counts is that
  // another one is finished.
  const done = bought.data
    ?.filter((order) => !open(order))
    .map(({ id }) => id)
    .join()
  const seen = useRef<string>(undefined)
  useEffect(() => {
    if (done === undefined) return
    if (seen.current !== undefined && seen.current !== done) stored.refetch().catch(() => undefined)
    seen.current = done
  }, [done])
  const last = bought.data?.toSorted((a, b) => b.acceptedAt - a.acceptedAt)[0]
  const since = stored.data ? newest(stored.data) : 0
  return {
    data: stored.data,
    loading: enabled && stored.isPending,
    error: stored.error,
    refetch: stored.refetch,
    running,
    // The reason stays until newer values arrive.
    failed: !running && last?.reason && (last.finishedAt ?? last.acceptedAt) > since ? last : undefined,
    follow: () => {
      seen.current ??= ''
      bought.refetch().catch(() => undefined)
    },
  }
}
const open = ({ state }: Order) => state === 'queued' || state === 'running'
export type Stored = Pick<ReturnType<typeof useStored>, 'running' | 'failed' | 'follow'>
