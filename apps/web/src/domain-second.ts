import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { DomainPart, type DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { Docs } from '@crawlfoundry/contracts/domain-view'
import { secondDocs, secondKpis, shownDocs } from '@crawlfoundry/contracts/domain-view-second'
import { usePage } from './context.ts'
import { useLeading, useStored, useSuppliedApi } from './supplied-data.ts'
import { comparableDays, daysApart } from './supplier-reading.ts'

export type SupplierView = DataSupplier | 'both'

// The domain overview of the second supplier beside the one at hand, and which of them the page
// shows. Undefined while only one supplier is connected, so the page stays as it always was.
export function useSecondDomain(
  domain: string,
  market: Market,
  period: { span: number; from: string },
  // One folder or page has no values of this supplier.
  part: boolean,
) {
  const { site, generation } = usePage()
  const api = useSuppliedApi()
  const leading = useLeading('domainSnapshot')
  // It measures countries, no cities and no phones.
  const enabled =
    !!leading &&
    !part &&
    !!site.modules?.includes('keywords') &&
    market.device === 'desktop' &&
    market.location === null
  const query = { domain, market: market.market }
  const stored = useStored({
    name: ['domain', domain, market.market],
    enabled,
    load: (signal) => api.domain(query, signal),
    orders: api.domainOrders,
    mine: (order) => 'market' in order && order.domain === domain && order.market === market.market,
    newest: (data) => Math.max(...DomainPart.options.map((name) => data[name]?.observedAt ?? 0)),
  })
  const linked = useQuery({
    queryKey: [
      ...['supplied', generation, site.workspaceId, site.accessRevision],
      ...['link-summary', domain],
    ],
    enabled: enabled && !!site.modules?.includes('backlinks'),
    retry: false,
    queryFn: ({ signal }) => api.links({ domain, limit: '1' }, signal),
  })
  const [picked, pick] = useState<SupplierView>()
  const { data } = stored
  const docs = useMemo(() => secondDocs(data, linked.data, market), [data, linked.data])
  const figures = useMemo(
    () => secondKpis(docs, data, linked.data, period),
    [docs, period.span, period.from],
  )
  const has = !!(data?.overview ?? data?.keywords ?? data?.history)
  // The values of the leading supplier, or those of the only one that has some.
  function view(first: Docs) {
    const held = !!(first.totals ?? first.ranked ?? first.history)
    const both = held && has
    const shown = both ? (picked ?? leading!) : has ? 'seranking' : 'dataforseo'
    const main = shown === 'both' ? leading! : shown
    const other: DataSupplier = main === 'dataforseo' ? 'seranking' : 'dataforseo'
    const firstAt = Date.parse(first.totals?.date ?? first.ranked?.date ?? first.history?.date ?? '')
    const secondAt = (data?.overview ?? data?.keywords ?? data?.history)?.observedAt ?? 0
    const at = { dataforseo: firstAt, seranking: secondAt }
    const apart = daysApart({ observedAt: firstAt }, { observedAt: secondAt })
    // Both on display: the leading one is refreshed first, or the other one once it is too old.
    const old = both && apart > comparableDays && at[other] < at[main]
    return {
      ...{ held, both, shown, main, other, at },
      // Whose values a refresh renews.
      renews: shown === 'both' && old ? other : main,
      docs: main === 'seranking' ? shownDocs(first, docs) : first,
      beside: main === 'seranking' ? first : docs,
    }
  }
  if (!enabled) return undefined
  return {
    ...{ leading, stored, data, has, figures, view, pick },
    // Changes with every part, and with it the price of what is due.
    version: DomainPart.options.map((name) => data?.[name]?.observedAt ?? 0).join(),
    loading: stored.loading,
    load: async () => {
      const quote = await api.domainQuote({ ...query, parts: DomainPart.options })
      const named = (due: boolean) => quote.parts.filter((p) => p.units > 0 === due).map((p) => p.part)
      const current = named(false)
      return {
        offer: quote.second && {
          ...quote.second,
          ...{ blocked: quote.blocked, remainingCents: quote.remainingCents, limit: quote.limit },
        },
        ...{ due: named(true), current },
        currentAt: Math.min(...current.map((part) => data?.[part]?.observedAt ?? Date.now())),
      }
    },
    buy: api.buyDomain,
  }
}
export type SecondDomain = NonNullable<ReturnType<typeof useSecondDomain>>
