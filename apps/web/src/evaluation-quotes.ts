import type { EvaluationQuote } from '@crawlfoundry/contracts/evaluations'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import { limitOf } from './budget-data.ts'

type Offer = NonNullable<EvaluationQuote['offer']>
export type JoinedQuote = ReturnType<typeof joinQuotes>

const least = (values: (number | null)[]) => {
  const known = values.filter((value) => value !== null)
  return known.length ? Math.min(...known) : null
}
function joinOffers(offers: Offer[], payer: EvaluationQuote['payer'], availableCents: number | null) {
  const [first] = offers
  if (!first) return null
  const maximumCents = offers.reduce((sum, offer) => sum + offer.maximumCents, 0)
  const usd = offers.flatMap((offer) => offer.usd ?? [])
  // Every offer fits on its own, but the money has to reach for all of them.
  const short = availableCents !== null && maximumCents > availableCents
  const limit = limitOf(offers)
  // The limit is the tightest: raising it helps, topping up the balance would not.
  const capped = !!limit && limit.remainingCents !== null && limit.remainingCents === availableCents
  return {
    maximumCents,
    lines: offers.flatMap(({ lines }) => lines),
    expiresAt: Math.min(...offers.map(({ expiresAt }) => expiresAt)),
    usd: first.usd && { rate: first.usd.rate, total: sumUsd(usd.map(({ total }) => total)) },
    limit,
    blocked:
      offers.find(({ blocked }) => blocked)?.blocked ??
      (short ? (payer === 'wallet' && !capped ? ('balance' as const) : ('limit' as const)) : null),
  }
}
// One window can ask for several kinds of data. It shows one price for all of them, and every
// kind keeps the offer the server froze for it.
export function joinQuotes(quotes: readonly EvaluationQuote[]) {
  const offers = quotes.flatMap(({ kind, offer }) => (offer ? [{ kind, offer }] : []))
  const payer = quotes[0]?.payer ?? 'supplier'
  const availableCents = least(quotes.map((quote) => quote.availableCents))
  return {
    ...{ payer, availableCents, offers },
    // The same offers again have the same name.
    id: offers.map(({ offer }) => offer.id).join(),
    running: quotes.reduce((sum, quote) => sum + quote.running, 0),
    reused: {
      count: quotes.reduce((sum, { reused }) => sum + reused.count, 0),
      oldest: least(quotes.map(({ reused }) => reused.oldest)),
    },
    offer: joinOffers(
      offers.map(({ offer }) => offer),
      payer,
      availableCents,
    ),
  }
}
