import type { admissions } from '@crawlfoundry/database'
import { crawlMaximum, type AuditJobInput, type AuditStart } from '@crawlfoundry/contracts/audit'
import { Fault } from './access.ts'

export type CrawlConfirmation = Pick<AuditStart, 'priceVersion' | 'maximumCents' | 'lighthouseUrls'>

// Legacy requests did not bind the site-wide sample or maximum. Keep their
// fingerprint for retries, but apply the same combined reservation on a new run.
export function confirmedOffer(seen: CrawlConfirmation) {
  return seen.maximumCents !== undefined || seen.lighthouseUrls !== undefined ? seen : undefined
}

// What a crawl costs at most, with the part of its lab measurements.
export function crawlCost(
  rates: admissions.ComputeRates,
  pageLimit: number,
  renderer: boolean,
  rendering: 'auto' | 'all' | 'off' | undefined,
  sample: number,
) {
  const rendered = rendering === 'all' || (renderer && rendering !== 'off')
  const offer = crawlMaximum(rates, pageLimit, rendered, sample)
  // This bounds the sample alone. It is never added to the reservation.
  const labCents = Math.ceil((offer.lighthouseUrls * rates.lighthousePer100) / 100)
  const centsPer1000 = rendered ? rates.renderedPer1000 : rates.pagesPer1000
  return { ...offer, labCents, rendered, centsPer1000 }
}

export function priceCrawl(
  rates: admissions.ComputeRates | null,
  input: AuditJobInput,
  rendering: boolean,
  sample: number,
  seen: CrawlConfirmation,
  program = false,
) {
  const choice = input.render ? 'all' : input.rendering
  const cost = rates && crawlCost(rates, input.pageLimit, rendering, choice, sample)
  // The caller expected a free crawl. A person sees the new price in the same dialog, a program
  // previews it and confirms the price first.
  if (program && cost && seen.priceVersion === null)
    throw new Fault('conflict', { reason: 'needs_purchase' })
  if (seen.priceVersion !== undefined && seen.priceVersion !== (cost?.priceVersion ?? null))
    throw new Fault('conflict')
  if (
    confirmedOffer(seen) &&
    (!cost ||
      seen.priceVersion !== cost.priceVersion ||
      seen.maximumCents !== cost.maximumCents ||
      seen.lighthouseUrls !== cost.lighthouseUrls)
  )
    throw new Fault('conflict')
  return cost ?? undefined
}
