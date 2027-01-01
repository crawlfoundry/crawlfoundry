import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { LocalVolumeOrder, AskLocalVolume } from '@crawlfoundry/contracts/local-volume'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { useOrderUpdates } from './keyword-orders.tsx'
import { newDelivery } from './local-volume-hint.ts'

export type LocalSource = AskLocalVolume['source']
export const running = (order: LocalVolumeOrder) => order.state === 'queued' || order.state === 'sending'

// The orders of this website. The table loads again as soon as one ends.
// delivered: reloads a table that does not follow the revision of the website.
export function useLocalOrders(enabled: boolean, delivered?: () => void) {
  const { client, feed } = usePage()
  const query = useSiteQuery(
    ['local-volume-orders'],
    (signal) => client.localVolumeOrders(signal),
    enabled,
  )
  const orders = query.data?.orders ?? []
  const { refetch } = query
  const active = orders.some((order) => running(order) || order.searching)
  const check = () => {
    refetch({ cancelRefetch: false }).catch(() => undefined)
  }
  useOrderUpdates(enabled && active, check)
  const before = useRef<LocalVolumeOrder[]>(undefined)
  useEffect(() => {
    if (!query.data) return
    const previous = before.current
    before.current = query.data.orders
    if (previous && newDelivery(previous, query.data.orders)) {
      feed.refresh()
      delivered?.()
    }
  }, [query.data, feed, delivered])
  // Undefined until the server said whether anything can be bought here.
  return { orders, check, closed: query.data?.closed }
}

// A preview is free but freezes an offer for a few minutes, and the server keeps few of
// them per person. So it is asked for once per dialog, and again only when it expired.
export function useLocalQuote(request: AskLocalVolume | null) {
  const { client, site, generation } = usePage()
  return useQuery({
    queryKey: ['local-volume-quote', generation, site.workspaceId, site.accessRevision, request],
    queryFn: ({ signal }) => client.localVolumeQuote(request!, signal),
    enabled: request !== null,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}
