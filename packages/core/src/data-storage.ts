import { createHash } from 'node:crypto'
import { z } from 'zod'
import { normalize } from '@crawlfoundry/contracts/keywords'
import {
  businessDetails,
  searchTrends,
  targetChecks,
  type keywordDiscovery,
  type Tx,
} from '@crawlfoundry/database'
import { BusinessPlan } from './business-details.ts'
import type { Bought } from './providers/dataforseo-call.ts'
import type { MarketRequest } from './providers/dataforseo-orders.ts'
import { seasonOf } from './search-season.ts'
import { storeLookup } from './serp-lookups.ts'

// Keeps what one request of data-orders.ts brought, inside the lease of its purchase. Answers
// how many values are new.
const Place = z.object({ market: z.string(), language: z.string() })
const digest = (business: string, review: string) =>
  createHash('sha256').update(`${business}:${review}`).digest('hex')

export async function storeBought(
  tx: Tx,
  task: Pick<keywordDiscovery.Claimed, 'id' | 'workspaceId' | 'plan'>,
  { index, request, found }: { index: number; request: MarketRequest; found: Bought },
  now: number,
): Promise<number> {
  const { id, workspaceId: site, plan } = task
  if (found.kind === 'page' || found.kind === 'history') {
    if (!('phrase' in request)) throw new Error('Result page without a phrase')
    return Number(await storeLookup(tx, task, { index, phrase: request.phrase, found }, now))
  }
  const place = Place.parse(plan)
  if (found.kind === 'figures') {
    const { figure, rows } = found
    return targetChecks.insert(tx, site, id, { ...place, figure, rows }, now)
  }
  if (found.kind === 'courses') {
    const rows = found.rows.map(({ phrase, months }) => ({
      ...{ phrase, normalized: normalize(phrase), months },
      ...seasonOf(months),
    }))
    return searchTrends.insert(tx, site, id, { ...place, rows }, now)
  }
  const { businesses, asked } = BusinessPlan.parse(plan)
  const { rating, votes } = found
  const row = { ...place, business: z.uuid().parse(businesses[index]), asked, rating, votes }
  if (found.kind === 'listing') {
    const { facts, stars } = found
    const five = stars && [stars[1], stars[2], stars[3], stars[4], stars[5]]
    const listing = { ...row, kind: 'profile' as const, facts, stars: five, reviews: [] }
    return businessDetails.insert(tx, site, id, listing, now)
  }
  const reviews = found.rows.map(({ id: review, ...rest }) => ({
    ...rest,
    digest: digest(row.business, review),
  }))
  const measured = {
    ...row,
    kind: 'reviews' as const,
    received: found.received,
    facts: null,
    stars: null,
    reviews,
  }
  return businessDetails.insert(tx, site, id, measured, now)
}
