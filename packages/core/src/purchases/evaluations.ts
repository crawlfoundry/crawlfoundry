import {
  BulkOrder,
  bulkCharacters,
  readBulkTarget,
  usualBulkKinds,
  type BulkPreview,
} from '@crawlfoundry/contracts/agent/bulk-checks'
import {
  ProfilesOrder,
  ReviewsOrder,
  usualReviews,
  type ProfilesPreview,
  type ReviewsPreview,
} from '@crawlfoundry/contracts/agent/local-profiles'
import { TrendsOrder, type TrendsPreview } from '@crawlfoundry/contracts/agent/search-trends'
import type { z } from 'zod'
import { profilesWish, reviewsWish } from '../business-details.ts'
import { Fault } from '../fault.ts'
import { trendWish } from '../search-trends.ts'
import { addCheck, checkWish } from '../target-checks.ts'
import { dataSource, type DataSpec } from './data.ts'

// Programs buy these through a budget, people through evaluations.ts. Both ask for the same.
const spec = <I extends z.ZodType>(value: DataSpec<I>) => value
export const evaluationSpecs = {
  // A few figures for many domains and pages. The evaluation starts with the purchase.
  'domains.check': spec({
    kind: 'domains.check',
    order: 'target_check',
    input: BulkOrder,
    wish: checkWish,
    accepted: addCheck,
  }),
  // Monthly searches over years.
  'research.trends': spec({
    kind: 'research.trends',
    order: 'search_trends',
    input: TrendsOrder,
    wish: trendWish,
  }),
  // Listings of saved businesses on Google Maps.
  'local.profiles': spec({
    kind: 'local.profiles',
    order: 'business_profiles',
    input: ProfilesOrder,
    wish: profilesWish,
  }),
  'local.reviews': spec({
    kind: 'local.reviews',
    order: 'business_reviews',
    input: ReviewsOrder,
    wish: reviewsWish,
  }),
}
export const targetFigures = dataSource(evaluationSpecs['domains.check'])
export const searchCourses = dataSource(evaluationSpecs['research.trends'])
export const businessListings = dataSource(evaluationSpecs['local.profiles'])
export const businessOpinions = dataSource(evaluationSpecs['local.reviews'])

// What a preview leaves open, filled in. The result is what gets bought.
const wrong = (path: string, issue: string) =>
  new Fault('invalid_request', { fields: [{ path, issue }] })
// Every target once and as it is stored, or the place of the first one that is no address.
function targetsOf(targets: readonly string[]) {
  const read = new Set(
    targets.map((text, n) => {
      const target = readBulkTarget(text)
      if (!target) throw wrong(`targets.${n}`, 'public_address')
      return target
    }),
  )
  const all = [...read]
  if (all.join('').length > bulkCharacters) throw wrong('targets', 'too_long')
  return all
}
export const evaluationOrders = {
  'research.trends': ({ fresh = false, ...wish }: z.output<typeof TrendsPreview>): TrendsOrder => ({
    ...wish,
    fresh,
  }),
  'domains.check': ({
    targets,
    figures = usualBulkKinds,
    name,
    fresh = false,
    ...place
  }: z.output<typeof BulkPreview>): BulkOrder => ({
    ...place,
    ...{ targets: targetsOf(targets), figures, name: name ?? null, fresh },
  }),
  'local.profiles': ({ fresh = false, ...wish }: z.output<typeof ProfilesPreview>): ProfilesOrder => ({
    ...wish,
    fresh,
  }),
  'local.reviews': ({
    fresh = false,
    reviews = usualReviews,
    ...wish
  }: z.output<typeof ReviewsPreview>): ReviewsOrder => ({ ...wish, reviews, fresh }),
}
