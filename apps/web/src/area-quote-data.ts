import { sumUsd } from '@crawlfoundry/contracts/order-money'
import type { AreaQuote } from '@crawlfoundry/contracts/documents'
import { ceiling, euro } from './order-money-data.ts'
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

// The amounts of an offer as text, in euros. The own supplier account is invoiced in dollars,
// whose exact amount is a detail. They stand alone only where the rate is unknown. A balance at
// Crawl Foundry is charged in euros only, so nothing but its reservation is shown.
export function areaAmounts(
  quote: Priced,
  linked: boolean,
  locale: Locale,
  runs = quote.maximumRuns,
  rate?: string,
) {
  const { externalUsd } = quote
  const totalExternalUsd =
    runs === quote.maximumRuns || externalUsd === null
      ? quote.totalExternalUsd
      : sumUsd(Array.from({ length: runs }, () => externalUsd))
  const reserved = quote.availability?.budget?.maximumCents
  if (externalUsd !== null && !linked) {
    const held = reserved ?? (quote.maximumCents || undefined)
    return {
      own: true,
      run: ceiling(held, externalUsd, locale, rate),
      total:
        totalExternalUsd === null
          ? null
          : ceiling(held === undefined ? null : held * runs, totalExternalUsd, locale, rate),
      totalUsd: totalExternalUsd,
    }
  }
  const cents = reserved ?? (externalUsd === null ? quote.maximumCents : null)
  return {
    own: false,
    run: cents === null ? null : euro(cents, locale),
    total: cents === null ? null : euro(cents * runs, locale),
    totalUsd: null,
  }
}
