import type { admissions } from '@crawlfoundry/database'
import { crawlMaximum, type AuditJobInput, type AuditStart } from '@crawlfoundry/contracts/audit'
import { Fault } from './access.ts'

export type CrawlConfirmation = Pick<AuditStart, 'priceVersion' | 'maximumCents' | 'lighthouseUrls'>

// Legacy requests did not bind the site-wide sample or maximum. Keep their
// fingerprint for retries, but apply the same combined reservation on a new run.
export function confirmedOffer(seen: CrawlConfirmation) {
  return seen.maximumCents !== undefined || seen.lighthouseUrls !== undefined ? seen : undefined
}

export function priceCrawl(
  rates: admissions.ComputeRates | null,
  input: AuditJobInput,
  rendering: boolean,
  sample: number,
  seen: CrawlConfirmation,
) {
  const render = input.render || input.rendering === 'all' || (rendering && input.rendering !== 'off')
  const offer = rates && crawlMaximum(rates, input.pageLimit, render, sample)
  if (seen.priceVersion !== undefined && seen.priceVersion !== (offer?.priceVersion ?? null))
    throw new Fault('conflict')
  if (
    confirmedOffer(seen) &&
    (!offer ||
      seen.priceVersion !== offer.priceVersion ||
      seen.maximumCents !== offer.maximumCents ||
      seen.lighthouseUrls !== offer.lighthouseUrls)
  )
    throw new Fault('conflict')
  if (offer && rates) {
    // This bounds the sample alone. It is never added to the reservation.
    return { ...offer, labCents: Math.ceil((offer.lighthouseUrls * rates.lighthousePer100) / 100) }
  }
  return undefined
}
