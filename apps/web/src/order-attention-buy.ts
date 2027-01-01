import type { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import type { AttentionRanking, AttentionReport } from '@crawlfoundry/contracts/order-attention'
import type { workspaceApi } from './api.ts'
import { RequestError } from './api-response.ts'
import { limitOf, offered, type ShownLimit } from './budget-data.ts'
import { buyReviewed, checkedOffer, newBundle, reviewOffers } from './domain-view-purchase.ts'

type Client = ReturnType<typeof workspaceApi>
export type Stop = 'budget' | 'changed' | 'unclear'
// What the budget stop says about the person's own allowance (team-spending-request.tsx).
export type Limit = {
  workspaceId: AttentionReport['workspaceId']
  refused?: boolean
  needed?: number
  available?: number | null
  limit?: ShownLimit | undefined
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
  for (const [index, item] of items.entries()) {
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
      const review = reviewOffers([checkedOffer(item.request, quote)])
      const outcome = await buyReviewed(
        review,
        active,
        (consent) => api.buyMarket(consent),
        item.bundle ?? fresh,
      )
      if (outcome === 'stopped') return { ordered, stop: 'unclear' }
      if (outcome === 'spending')
        return { ordered, stop: 'budget', limit: { workspaceId, refused: true } }
      if (outcome === 'budget' && review.short) {
        // What is still to come for this website has to fit, too.
        const later = items.slice(index + 1).filter((next) => next.workspaceId === workspaceId)
        const open = [quote, ...later.map((next) => ({ maximumCents: next.maximumCents ?? 0 }))]
        const limit = limitOf(open)
        const needed = limit
          ? open.reduce((sum, { maximumCents }) => sum + maximumCents, 0)
          : quote.maximumCents
        const available = review.availableCents
        return { ordered, stop: 'budget', limit: { workspaceId, needed, available, limit } }
      }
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
        const { workspaceId } = item
        if (error.code === 'limit_reached') {
          const offer = offered(quote)
          const limit = limitOf([offer])
          if (!limit) return { ordered, stop: 'budget' }
          const needed = offer.maximumCents
          return { ordered, stop: 'budget', limit: { workspaceId, needed, limit } }
        }
        if (error.code === 'spending_limit')
          return { ordered, stop: 'budget', limit: { workspaceId, refused: true } }
        if (error.code === 'conflict') return { ordered, stop: 'changed' }
        if (['unauthorized', 'forbidden', 'not_found'].includes(error.code)) throw error
        return { ordered, stop: 'unclear' }
      }
    }
    ordered += item.phrases.length
  }
  return { ordered }
}
