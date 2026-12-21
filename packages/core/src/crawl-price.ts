import type { admissions } from '@crawlfoundry/database'
import type { AuditJobInput } from '@crawlfoundry/contracts/audit'

// The charge of checked and rendered pages (compute_price.sql, billing.compute_cents).
// Costs are summed before rounding and rounded up once to whole cents, so a run
// with a page costs at least 1 cent and a run without one nothing. A rendered
// page costs the rendering price instead of the page price.
export function crawlCents(rates: admissions.ComputeRates, pages: number, rendered = 0) {
  if (pages <= 0) return 0
  const millicents =
    pages * rates.pagesPer1000 +
    Math.min(Math.max(rendered, 0), pages) * (rates.renderedPer1000 - rates.pagesPer1000)
  return Math.ceil(millicents / 1000)
}
// The Lighthouse share of a crawl (lab_charge.sql): the URLs measured on
// mobile, with their desktop pass, rounded up once to whole cents.
export function labCents(rates: admissions.ComputeRates, urls: number) {
  return urls <= 0 ? 0 : Math.ceil((urls * rates.lighthousePer100) / 100)
}
// Pages a crawl may render at most: all of them unless rendering is off or not offered.
export function renderablePages(input: AuditJobInput, rendering: boolean) {
  if (input.render || input.rendering === 'all') return input.pageLimit
  return input.rendering === 'off' || !rendering ? 0 : input.pageLimit
}
