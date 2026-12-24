import { euro, unitPrice } from './order-money-data.ts'
import type { Locale } from './messages.ts'

type Priced = {
  maximumRuns: number
  maximumCents: number | null
  externalUsd: string | null
  totalExternalUsd: string | null
  availability?: { budget?: { maximumCents: number } | undefined } | null | undefined
}

// The amounts of an offer as text. The own supplier account is invoiced in dollars, so
// their exact amount leads and the reservation in euros is a detail. A balance at Crawl
// Foundry is charged in euros only, so nothing but its reservation is shown.
export function areaAmounts(quote: Priced, linked: boolean, locale: Locale) {
  const { externalUsd, totalExternalUsd } = quote
  if (externalUsd !== null && !linked)
    return {
      own: true,
      run: unitPrice(externalUsd, locale),
      total: totalExternalUsd === null ? null : unitPrice(totalExternalUsd, locale),
    }
  const cents =
    quote.availability?.budget?.maximumCents ?? (externalUsd === null ? quote.maximumCents : null)
  return {
    own: false,
    run: cents === null ? null : euro(cents, locale),
    total: cents === null ? null : euro(cents * quote.maximumRuns, locale),
  }
}
