import type { ReactNode } from 'react'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import type { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { kinds } from './keyword-orders-history.tsx'
import { quoteCounts, useSearchPlaces } from './keyword-orders-review.tsx'
import { euro } from './order-money.tsx'
import { lineLabels, PurchasePreview, type PurchaseLine } from './purchase-preview.tsx'
import { offerBudget, offerLines, offerPrice, remainingQuotes } from './rankings-price.ts'

// Every item of one quote. A fee per order stands on its own line.
function useOrderLines(quote: KeywordQuote): PurchaseLine[] {
  const { t, locale } = usePage()
  const linked = quote.channel === 'connect'
  const { breakdown, depth, maximumCents } = quote
  const external = quote.channel === 'selfhost'
  const { units } = quoteCounts(quote)
  // At Crawl Foundry the installation knows the price in USD only.
  const base = !linked && breakdown && breakdown.request !== '0' ? breakdown.request : undefined
  const each = linked ? undefined : breakdown?.lookup
  // Exact, unlike the total of the order, which is rounded up to full cents.
  const lookups = each && sumUsd(Array.from({ length: units }, () => each))
  const exact = lookups && sumUsd([base ?? '0', lookups])
  const rounded = !external && !!exact && /\.\d\d\d*[1-9]/.test(exact)
  const items: PurchaseLine[] = quote.lines?.length
    ? offerLines([quote]).map((line) => ({
        label: t(lineLabels[line.id]),
        upTo: line.id === 'recheck',
        quantity: line.quantity,
        unit: linked ? undefined : line.unit,
        ...(external && line.usd !== null
          ? { usd: line.usd }
          : { amount: euro(line.cents ?? maximumCents, locale) }),
      }))
    : [
        {
          label: t('koNewLookups'),
          quantity: units,
          unit: each,
          ...(external && lookups
            ? { usd: lookups }
            : lookups
              ? { eur: lookups }
              : { amount: euro(maximumCents, locale) }),
        },
      ]
  const notes = [
    external && depth !== null && t('koPageBilling'),
    !quote.lines?.length && rounded && t('koRounding'),
  ].filter((note) => note !== false)
  return [
    ...(base
      ? [
          {
            label: t(external ? 'koEstimatedBase' : 'koBase'),
            ...(external ? { usd: base } : { eur: base }),
          },
        ]
      : []),
    ...items.map((line, index) =>
      notes.length && index === 0 ? { ...line, note: notes.join(' ') } : line,
    ),
  ]
}

// What an order costs, who pays it, what is free and how long the price holds.
export function OrderCost({
  quote,
  rows,
  hint,
  children,
}: {
  quote: KeywordQuote
  rows: KeywordRow[]
  // What else is worth knowing about this offer.
  hint: string | null | undefined
  // What stands in the way takes the place of the notes.
  children: ReactNode
}) {
  const { t, locale, site } = usePage()
  const linked = quote.channel === 'connect'
  const { channel, depth, availability, maximumCents, recheck } = quote
  const places = useSearchPlaces(rows)
  const lines = useOrderLines(quote)
  const { units, cached, pending } = quoteCounts(quote)
  const grouped = quote.items.length - units - cached - pending
  const totals = remainingQuotes([quote])
  const own = linked ? undefined : (totals.operatorCost ?? undefined)
  const gift = availability?.giftCents ?? 0
  function funding() {
    if (quote.simulated) return t('koSimulation')
    if (linked) return t('cnPaidBalance')
    if (channel === 'selfhost') return t('koOwnBilling', undefined, 'supplier')
    if (gift > 0)
      return t('koGiftShare', { gift: euro(gift, locale), paid: euro(maximumCents - gift, locale) })
    return maximumCents > 0 && t('koFunding')
  }
  const notes = [hint, recheck && t('ppRecheckNote'), funding()].filter((note) => !!note)
  return (
    <>
      <PurchasePreview
        icon="refresh"
        title={[t(kinds[quote.kind]), depth && t('koDepth', { count: depth })]
          .filter(Boolean)
          .join(' · ')}
        detail={[t('koCount', { count: rows.length }), places.all].filter(Boolean).join(' · ')}
        total={
          totals.operatorCost
            ? offerPrice(totals, linked, locale, t, site.eurPerUsd)
            : euro(maximumCents, locale)
        }
        totalLabel={t(own ? 'ppProviderCost' : 'ppAtMost')}
        currency={own ? 'USD' : 'EUR'}
        lines={lines}
        cents={own ? undefined : maximumCents}
        reused={[
          cached > 0 && { label: t('ppReused', { count: cached }) },
          grouped > 0 && { label: t('koGroupedCount', { count: grouped }) },
          pending > 0 && { label: t('koPendingCount', { count: pending }) },
        ].filter((line) => line !== false)}
        payer={payerText(t, channel, site.organization, quote.simulated)}
        available={availability?.availableCents}
        limit={quote.limit}
        // Purchases of a connected installation count against its own daily budget.
        daily={channel === 'connect'}
        supplier={own && { maximumUsd: own.usd, budget: offerBudget(totals) }}
        expiresAt={quote.expiresAt}
        blocked={!!availability?.reason}
        note={children ? undefined : notes.join(' ') || undefined}
      />
      {children}
    </>
  )
}
