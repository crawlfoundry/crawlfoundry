import type { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import type { AttentionRanking, AttentionReport } from '@crawlfoundry/contracts/order-attention'
import type { workspaceApi } from './api.ts'
import { RequestError } from './api-response.ts'
import { buyReviewed, checkedOffer, newBundle, reviewOffers } from './domain-view-purchase.ts'

type Client = ReturnType<typeof workspaceApi>
export type Stop = 'budget' | 'changed' | 'unclear'
// What the budget stop says about the person's own allowance (team-spending-request.tsx).
export type Limit = {
  workspaceId: AttentionReport['workspaceId']
  refused?: boolean
  needed?: number
  available?: number
}
export type Outcome = { ordered: number; stop?: Stop; limit?: Limit }

// The reports a person can approve now, with the total they see.
export function payable(reports: AttentionReport[]) {
  const items = reports.filter((item) => item.state === 'open' && item.maximumCents !== null)
  return { items, maximumCents: items.reduce((sum, item) => sum + (item.maximumCents ?? 0), 0) }
}

// Orders one report after the other at exactly the approved price. A report that
// is already saved or on its way costs nothing. The first deviation stops, the
// rest stays listed and is never bought at another price.
export async function buyMissing(
  items: AttentionReport[],
  client: (
    workspaceId: AttentionReport['workspaceId'],
  ) => Pick<Client, 'quoteMarket' | 'buyMarket'> | undefined,
  active: () => boolean,
  step: (ordered: number) => void,
): Promise<Outcome> {
  let ordered = 0
  const fresh = newBundle('missing')
  for (const item of items) {
    const { workspaceId } = item
    const api = client(workspaceId)
    if (!api || !active()) return { ordered, stop: 'changed' }
    let quote
    try {
      quote = await api.quoteMarket(item.request)
    } catch (error) {
      if (!(error instanceof RequestError)) throw error
      if (error.code === 'limit_reached') return { ordered, stop: 'budget' }
      if (error.code === 'spending_limit')
        return { ordered, stop: 'budget', limit: { workspaceId, refused: true } }
      if (['conflict', 'unavailable', 'not_configured'].includes(error.code))
        return { ordered, stop: 'changed' }
      throw error
    }
    if (!quote.documentId && !quote.pending) {
      if (quote.matchesPreview !== true || quote.maximumCents !== item.maximumCents)
        return { ordered, stop: 'changed' }
      const outcome = await buyReviewed(
        reviewOffers([checkedOffer(item.request, quote)]),
        active,
        (consent) => api.buyMarket(consent),
        item.bundle ?? fresh,
      )
      if (outcome === 'stopped') return { ordered, stop: 'unclear' }
      if (outcome === 'spending')
        return { ordered, stop: 'budget', limit: { workspaceId, refused: true } }
      const { maximumCents: needed, availableCents: available } = quote
      if (outcome === 'budget' && available < needed)
        return { ordered, stop: 'budget', limit: { workspaceId, needed, available } }
      if (outcome !== 'done') return { ordered, stop: outcome }
    }
    step(++ordered)
  }
  return { ordered }
}

export type RankingOffer = { item: AttentionRanking; quote: KeywordQuote; key: string }
// Every offer covers the missing keywords only, never the whole earlier order.
export function rankingOffer(item: AttentionRanking, quote: KeywordQuote): RankingOffer {
  const { targets, kind, depth } = item.request
  if (
    quote.workspaceId !== item.workspaceId ||
    quote.kind !== kind ||
    quote.depth !== depth ||
    quote.items.length !== targets.length ||
    !targets.every((target) => quote.items.some((row) => row.id === target.id))
  )
    throw new RequestError('proxy')
  return { item, quote, key: crypto.randomUUID() }
}
export async function measureMissing(
  offers: RankingOffer[],
  client: (
    workspaceId: AttentionRanking['workspaceId'],
  ) => Pick<Client, 'confirmKeywordOrder'> | undefined,
  active: () => boolean,
): Promise<Outcome> {
  let ordered = 0
  for (const { item, quote, key } of offers) {
    const api = client(item.workspaceId)
    if (!api || !active() || quote.expiresAt <= Date.now()) return { ordered, stop: 'changed' }
    // Nothing new to buy: the keywords are measured or being measured already.
    if (quote.items.some((row) => row.unit !== null)) {
      const { id, priceVersion, maximumCents, externalUsd } = quote
      try {
        await api.confirmKeywordOrder(
          { id, priceVersion, maximumCents, externalUsd, confirmed: true },
          key,
        )
      } catch (error) {
        if (!(error instanceof RequestError)) return { ordered, stop: 'unclear' }
        if (error.code === 'limit_reached') return { ordered, stop: 'budget' }
        if (error.code === 'spending_limit')
          return { ordered, stop: 'budget', limit: { workspaceId: item.workspaceId, refused: true } }
        if (error.code === 'conflict') return { ordered, stop: 'changed' }
        if (['unauthorized', 'forbidden', 'not_found'].includes(error.code)) throw error
        return { ordered, stop: 'unclear' }
      }
    }
    ordered += item.phrases.length
  }
  return { ordered }
}
