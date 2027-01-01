import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type {
  DiscoveryPreview,
  DiscoveryQuote,
  QuoteDiscovery,
  RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { RequestError } from './api-response.ts'
import { usePage } from './context.ts'
import { usePlaced, type Discovery } from './keyword-discovery-data.ts'
import type { QuietPurchase } from './purchase-preference.ts'

export function blockedPrice(price: DiscoveryQuote | DiscoveryPreview) {
  const { remainingCents, limits } = price.budget
  return (
    !!price.blocked ||
    !!price.blocking ||
    (remainingCents !== null && price.maximumCents > remainingCents) ||
    limits.some(
      ({ maximumCents, usedCents }) => price.maximumCents > Math.max(0, maximumCents - usedCents),
    )
  )
}

export function offerState(current: DiscoveryPreview | undefined) {
  const estimate = current?.estimatedCents ?? null
  const rest = current?.budget.remainingCents ?? null
  const blocked = current && blockedPrice(current)
  // The operator has not enabled the purchase, and nothing stored replaces it.
  const off = current?.blocked === 'unavailable'
  const pending = current?.blocked === 'pending'
  const nothing = current && current.purchased === 0 && current.maximumCents === 0
  // Only a missing budget can be raised here. Every other block leaves nothing to start.
  const none =
    !!current && ((!!blocked && current.blocked !== 'budget') || (!!nothing && !!current.omitted))
  return {
    estimate,
    rest,
    blocked,
    off,
    pending,
    nothing,
    none,
    available: !!current && !blocked && !off,
  }
}

const otherSupplier = (request: QuoteDiscovery, quote: DiscoveryQuote) =>
  request.kind === 'related' &&
  !!request.supplier &&
  (quote.payer !== 'operator' || (quote.supplier ?? 'dataforseo') !== request.supplier)

const confirms = (order: Pick<DiscoveryQuote, 'id' | 'kind' | 'maximumCents'>, quote: DiscoveryQuote) =>
  order.id === quote.id && order.kind === quote.kind && order.maximumCents === quote.maximumCents

function matches(price: DiscoveryPreview, quote: DiscoveryQuote) {
  return (
    !!price.previewId &&
    price.previewId === quote.previewId &&
    price.maximumCents === quote.maximumCents &&
    price.priceVersion === quote.priceVersion &&
    price.externalUsd === quote.externalUsd &&
    price.eurPerUsd === quote.eurPerUsd &&
    price.purchased === quote.purchased &&
    price.reused === quote.reused &&
    JSON.stringify(price.metrics) === JSON.stringify(quote.metrics) &&
    JSON.stringify(price.lines) === JSON.stringify(quote.lines) &&
    JSON.stringify(price.subjects) === JSON.stringify(quote.subjects)
  )
}

export const changedPrice = (error: unknown): error is RequestError =>
  error instanceof RequestError && (error.code === 'conflict' || error.code === 'limit_reached')

type Attempt = { quote: DiscoveryQuote; key: string }

// Both the small direct purchase and the dialog reprice the exact selection.
// Only an explicit click may create a quote or apply already available rows.
export function useDiscoveryCheckout(
  discovery: Discovery,
  run: RunSummary | undefined,
  draft?: QuoteDiscovery,
  shared?: RefObject<Attempt | undefined>,
) {
  const { feed, generation, site } = usePage()
  const placed = usePlaced(discovery)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const ticket = useRef(0)
  // Keep the receipt with the run, including a switch to manual approval.
  const own = useRef<Attempt | undefined>(undefined)
  const retry = shared ?? own
  const scope = JSON.stringify([
    discovery.scope,
    run?.id,
    run?.number,
    run?.state,
    site.canStart,
    site.organizationId,
    site.revision,
    draft,
  ])
  useLayoutEffect(
    () => () => {
      ticket.current++
      own.current = undefined
    },
    [scope],
  )

  async function buy(
    request: QuoteDiscovery,
    price: DiscoveryPreview,
    consent: QuietPurchase | (() => Promise<void>),
  ) {
    if (!site.canStart || run?.state !== 'ready' || pending.current) return
    const current = ticket.current
    const active = () => current === ticket.current && feed.getSnapshot().generation === generation
    if (!active()) return
    if (
      price.run !== run.number ||
      price.kind !== request.kind ||
      !price.previewId ||
      price.expiresAt <= Date.now() ||
      blockedPrice(price)
    )
      throw new RequestError('conflict')
    pending.current = true
    setBusy(true)
    try {
      // Reuse the same consent after a lost reply. Repricing a submitted order
      // could otherwise create a second bill for the same click.
      const last = retry.current?.quote.previewId === price.previewId ? retry.current : undefined
      const quote = last?.quote ?? (await discovery.api.quote(run.number, request, price.previewId))
      if (!active()) return
      if (quote.run !== run.number || quote.kind !== request.kind) throw new RequestError('proxy')
      if (!quote.purchased && !quote.maximumCents) {
        if (request.kind === 'related' && request.supplier && price.purchased)
          throw new RequestError('conflict')
        return null
      }
      if (otherSupplier(request, quote) || !matches(price, quote) || blockedPrice(quote))
        throw new RequestError('conflict')
      let quietCents: number | undefined
      if (typeof consent === 'function') await consent()
      else {
        if (consent.cents !== price.maximumCents || !consent.allowed())
          throw new RequestError('conflict')
        quietCents = consent.cents
      }
      if (!active()) return
      if (Math.min(price.expiresAt, quote.expiresAt) <= Date.now()) throw new RequestError('conflict')
      const key = last?.key ?? crypto.randomUUID()
      retry.current = { quote, key }
      const order = await discovery.api.confirm(
        run.number,
        {
          id: quote.id,
          maximumCents: quote.maximumCents,
          priceVersion: quote.priceVersion,
          confirmed: true,
        },
        key,
        quietCents,
      )
      if (order.run !== run.number || !confirms(order, quote)) throw new RequestError('proxy')
      retry.current = undefined
      // The purchase runs even if the dialog changed meanwhile, so it is always shown.
      placed(order)
      return order
    } catch (error) {
      if (!active()) return
      if (changedPrice(error)) retry.current = undefined
      throw error
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return { busy, buy, retry }
}
