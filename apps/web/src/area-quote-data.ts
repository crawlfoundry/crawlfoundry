import { sumUsd } from '@crawlfoundry/contracts/order-money'
import type { AreaQuote } from '@crawlfoundry/contracts/documents'
import { euro, unitPrice } from './order-money-data.ts'
import type { Locale } from './messages.ts'

type Priced = {
  maximumRuns: number
  maximumCents: number | null
  externalUsd: string | null
  totalExternalUsd: string | null
  availability?: { budget?: { maximumCents: number } | undefined } | null | undefined
}

// A linked installation can quote a local rate card while Connect pays the supplier.
export const viaConnect = (channel: AreaQuote['channel'], linked: boolean) =>
  channel === 'connect' || (linked && channel === 'selfhost')

// The amounts of an offer as text. The own supplier account is invoiced in dollars, so
// their exact amount leads and the reservation in euros is a detail. A balance at Crawl
// Foundry is charged in euros only, so nothing but its reservation is shown.
export function areaAmounts(quote: Priced, linked: boolean, locale: Locale, runs = quote.maximumRuns) {
  const { externalUsd } = quote
  const totalExternalUsd =
    runs === quote.maximumRuns || externalUsd === null
      ? quote.totalExternalUsd
      : sumUsd(Array.from({ length: runs }, () => externalUsd))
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
    total: cents === null ? null : euro(cents * runs, locale),
  }
}
