import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AreaPreviewInput } from '@crawlfoundry/contracts/documents'
import { areaAmounts } from './area-quote-data.ts'
import { usePage } from './context.ts'
import { useExpired } from './evidence.tsx'

const settling = 350
// As the server writes an amount: exact, without zeros at the end.
const decimal = (value: number) => value.toFixed(8).replace(/\.?0+$/, '')
// The price of a plan. It changes with every entry, so it waits until the entries rest.
export function usePlanOffer(request: AreaPreviewInput | null, already = 0) {
  const { client, generation, site, linked, locale } = usePage()
  const key = JSON.stringify(request)
  const [settled, settle] = useState('')
  const before = useRef('null')
  useEffect(() => {
    // The first one has nothing to wait for.
    const timer = window.setTimeout(() => settle(key), before.current === 'null' ? 0 : settling)
    before.current = key
    return () => window.clearTimeout(timer)
  }, [key])
  const query = useQuery({
    queryKey: ['area-plan-price', generation, site.workspaceId, site.accessRevision, key],
    enabled: request !== null && settled === key,
    // A missing balance is looked up again with every choice and after topping up elsewhere.
    staleTime: ({ state }) => (state.data?.reason === 'balance' ? 0 : Infinity),
    ...{ gcTime: 60_000, retry: false, refetchOnReconnect: false },
    refetchOnWindowFocus: ({ state }) => (state.data?.reason === 'balance' ? 'always' : false),
    queryFn: () => {
      if (!request) throw new Error('No plan to price')
      return client.previewAreaSchedule(request)
    },
  })
  const quote = query.data
  const expired = useExpired(quote?.validUntil ?? Infinity)
  const priced = quote && areaAmounts(quote, linked, locale)
  // Dates that already ran are not bought again.
  const runs = Math.max(1, (quote?.maximumRuns ?? 1) - already)
  const rest =
    quote &&
    areaAmounts(
      {
        ...quote,
        maximumRuns: runs,
        totalExternalUsd: quote.externalUsd === null ? null : decimal(Number(quote.externalUsd) * runs),
      },
      linked,
      locale,
    )
  const state = !request
    ? 'none'
    : query.isError
      ? 'error'
      : !quote
        ? 'pricing'
        : !quote.priced || quote.reason === 'rates' || !priced?.run
          ? 'unpriced'
          : quote.reason
            ? 'short'
            : expired
              ? 'expired'
              : 'ready'
  return {
    ...({ state, quote, runs, error: query.error } as const),
    ...{ run: priced?.run ?? null, total: rest?.total ?? null },
    renew: () => {
      query.refetch().catch(() => undefined)
    },
  }
}
export type PlanOffer = ReturnType<typeof usePlanOffer>

// What the person accepts with the click. Null while nothing can be bought.
export function consentOf({ state, quote }: PlanOffer) {
  if (state !== 'ready' || !quote?.offerId || quote.priceVersion === null) return null
  if (quote.maximumCents === null || quote.totalCents === null) return null
  return {
    ...{ offerId: quote.offerId, maximumRuns: quote.maximumRuns, priceVersion: quote.priceVersion },
    ...{ maximumCents: quote.maximumCents, totalCents: quote.totalCents },
    ...{ externalUsd: quote.externalUsd, totalExternalUsd: quote.totalExternalUsd },
    confirmed: true as const,
  }
}
