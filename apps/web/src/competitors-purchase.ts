import type { AnalysisPrices } from '@crawlfoundry/contracts/competitors'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { reportKind } from '@crawlfoundry/contracts/market-reports'
import { RequestError } from './api-response.ts'
import type { Line } from './competitors-data.ts'
import type { Page } from './context.ts'
import type { QuietPurchase } from './purchase-preference.ts'
import {
  buyTracked,
  checkedOffer,
  reviewOffers,
  type buyReviewed,
  type Offer,
} from './domain-view-purchase.ts'

export const keyOf = (line: Line) => [line.domain, line.module, line.rival ?? ''].join('|')

type Selection = {
  workspaceId: string
  prices: AnalysisPrices
  lines: Line[]
  market: Market
  from: string
  to: string
}
export type PurchaseBlock = Exclude<Awaited<ReturnType<typeof buyReviewed>>, 'done'> | 'offers'

// Check every selected cell against the original price list before accepting any
// offer. A saved document or an existing order never needs another reservation.
export async function buyAnalysis(
  { workspaceId, prices, lines, market, from, to }: Selection,
  client: Pick<Page['client'], 'quoteMarket' | 'buyMarket'>,
  active: () => boolean,
  quiet?: QuietPurchase,
): Promise<{
  review?: ReturnType<typeof reviewOffers>
  ordered: Line[]
  blocked?: PurchaseBlock
  declined?: boolean
  // The total that did not fit and the smallest rest of every limit.
  short?: { needed: number; available: number }
}> {
  const changed = { ordered: [], blocked: 'changed' as const }
  if (
    !prices.canBuy ||
    !prices.canManage ||
    prices.workspaceId !== workspaceId ||
    !lines.length ||
    new Set(lines.map(keyOf)).size !== lines.length
  )
    return changed
  const offers: Offer[] = []
  for (const line of lines) {
    const items = prices.items.filter((item) => keyOf(item) === keyOf(line))
    const item = items[0]
    if (!active() || items.length !== 1 || !item?.previewId) return changed
    if (quiet && !quiet.allowed()) return { ordered: [], declined: true }
    const request: QuoteMarket = {
      selection: { kind: reportKind(line.module), domain: line.domain, market, from, to, page: 1 },
      refresh: item.refresh === true,
      report: { type: line.module, ...(line.rival && { rival: line.rival }) },
      previewId: item.previewId,
    }
    try {
      const quote = await client.quoteMarket(request)
      if (
        quote.maximumCents > 0 &&
        (quote.matchesPreview !== true || quote.maximumCents !== item.maximumCents)
      )
        return changed
      offers.push(checkedOffer(request, quote))
    } catch (error) {
      if (error instanceof RequestError) {
        if (error.code === 'quotes_open' || error.code === 'limit_reached')
          return { ordered: [], blocked: 'offers' }
        if (error.code === 'spending_limit') return { ordered: [], blocked: 'spending' }
        if (error.code === 'conflict' || error.code === 'proxy') return changed
      }
      throw error
    }
  }
  const review = reviewOffers(offers)
  if (review.invalid) return changed
  if (offers.some((o) => o.request.refresh)) return { ordered: [], review }
  return acceptAnalysis(lines, review, client, active, quiet)
}

export async function acceptAnalysis(
  lines: Line[],
  review: ReturnType<typeof reviewOffers>,
  client: Pick<Page['client'], 'buyMarket'>,
  active: () => boolean,
  quiet?: QuietPurchase,
): ReturnType<typeof buyAnalysis> {
  const { offers } = review
  const { outcome, running, declined } = await buyTracked(
    review,
    active,
    client.buyMarket,
    'competitors',
    quiet,
  )
  return {
    ordered: lines.flatMap((line, i) => {
      const quote = offers[i]!.quote
      return quote.documentId || running.has(quote.id) ? [{ ...line, orderId: quote.id }] : []
    }),
    ...(outcome === 'budget' &&
      review.short &&
      review.availableCents !== null && {
        short: { needed: review.maximumCents, available: review.availableCents },
      }),
    ...(declined ? { declined } : outcome !== 'done' && { blocked: outcome }),
  }
}
