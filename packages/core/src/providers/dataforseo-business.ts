import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  ListingFacts,
  reviewsLimit,
  type Stars,
  Weekday,
} from '@crawlfoundry/contracts/agent/local-profiles'
import { MapsCid, MapsPlaceId } from '@crawlfoundry/contracts/documents'
import { decimal, scale, units } from '../amount.ts'
import { withoutName } from '../reviewer-names.ts'
import { businessProducts, products } from './dataforseo-products.ts'
import type { Call } from './dataforseo-call.ts'
import { utc } from './keyword-data-values.ts'

// The listing of one business on Google Maps, and its newest reviews.
// https://docs.dataforseo.com/v3/business_data/google/my_business_info/live/
// https://docs.dataforseo.com/v3/business_data/google/reviews/task_post/
// https://docs.dataforseo.com/v3/business_data/google/reviews/task_get/

const place = z.union([z.strictObject({ cid: MapsCid }), z.strictObject({ placeId: MapsPlaceId })])
export const BusinessRequest = z.discriminatedUnion('product', [
  z.strictObject({ product: z.literal('businessProfile'), place }),
  z.strictObject({
    product: z.literal('businessReviews'),
    place,
    depth: z.int().min(10).max(reviewsLimit).multipleOf(10),
  }),
])
export type BusinessRequest = z.infer<typeof BusinessRequest>
export const asksBusiness = <T extends { product: string }>(
  request: T,
): request is T & BusinessRequest => (businessProducts as readonly string[]).includes(request.product)

type Rated = { rating: number | null; votes: number | null }
// facts null: Google Maps does not know this listing.
export type Listing = Rated & {
  kind: 'listing'
  facts: ListingFacts | null
  stars: z.infer<typeof Stars> | null
}
export type Review = {
  // Of the supplier. Only its digest is stored.
  id: string
  writtenAt: number
  rating: number | null
  text: string | null
  language: string | null
  photos: number
  answer: string | null
  answeredAt: number | null
}
export type Reviews = Rated & { kind: 'reviews'; received: number; rows: Review[] }

const count = z.int().nonnegative()
const line = (most: number) =>
  z
    .string()
    .transform(
      (text) =>
        text
          .replace(/\p{Cc}+/gu, ' ')
          .trim()
          .slice(0, most) || null,
    )
    .nullish()
    .catch(null)
// A long text keeps its line breaks.
const prose = (raw: string | null | undefined, most: number) =>
  raw
    ?.replace(/[^\P{Cc}\n\t]+/gu, '')
    .trim()
    .slice(0, most) || null
const score = z
  .object({ value: z.number().min(0).max(5).nullish(), votes_count: count.nullish() })
  .nullish()
const rated = (raw: z.infer<typeof score>): Rated => ({
  rating: raw?.votes_count === 0 ? null : (raw?.value ?? null),
  votes: raw?.votes_count ?? null,
})
const clock = z.object({ hour: z.int().min(0).max(24), minute: z.int().min(0).max(59) })
const statuses = {
  open: 'open',
  close: 'closed',
  temporarily_closed: 'temporarily_closed',
  closed_forever: 'closed_forever',
} as const
const listing = z.object({
  type: z.literal('google_business_info'),
  cid: z.string().nullish(),
  place_id: z.string().nullish(),
  title: z.string().trim().min(1),
  description: z.string().nullish(),
  category: line(120),
  additional_categories: z.array(z.string()).nullish(),
  address: line(300),
  phone: line(60),
  url: z.string().nullish(),
  total_photos: count.nullish(),
  is_claimed: z.boolean().nullish(),
  attributes: z
    .object({ available_attributes: z.record(z.string(), z.array(z.string())).nullish() })
    .nullish()
    .catch(null),
  place_topics: z.record(z.string(), count).nullish().catch(null),
  rating: score,
  rating_distribution: z
    .object({ 1: count, 2: count, 3: count, 4: count, 5: count })
    .nullish()
    .catch(null),
  price_level: ListingFacts.shape.priceLevel.nullish().catch(null),
  work_time: z
    .object({
      work_hours: z
        .object({
          timetable: z
            .record(z.string(), z.array(z.object({ open: clock, close: clock })).nullable())
            .nullish(),
          current_status: z.string().nullish(),
        })
        .nullish(),
    })
    .nullish()
    .catch(null),
})
const group = z.object({
  location_code: z.int().nullish(),
  language_code: z.string().nullish(),
  items_count: count,
  items: z.array(z.unknown()).max(1000).nullable(),
})
const pad = (n: number) => String(n).padStart(2, '0')
const time = ({ hour, minute }: z.infer<typeof clock>) => `${pad(hour)}:${pad(minute)}`
const web = (raw: string | null | undefined) => {
  const url = raw ? URL.parse(raw) : null
  return url && /^https?:$/.test(url.protocol) && url.href.length <= 2100 ? url.href : null
}
function factsOf(raw: z.infer<typeof listing>): ListingFacts {
  const { timetable, current_status } = raw.work_time?.work_hours ?? {}
  const categories = [raw.category, ...(raw.additional_categories ?? [])].flatMap(
    (name) => name?.trim().slice(0, 120) || [],
  )
  const attributes = Object.values(raw.attributes?.available_attributes ?? {}).flat()
  return ListingFacts.parse({
    title: raw.title.slice(0, 300),
    description: prose(raw.description, 2000),
    category: raw.category ?? null,
    categories: [...new Set(categories)].slice(0, 20),
    address: raw.address ?? null,
    phone: raw.phone ?? null,
    website: web(raw.url),
    photos: raw.total_photos ?? null,
    claimed: raw.is_claimed ?? null,
    status: statuses[current_status as keyof typeof statuses] ?? null,
    priceLevel: raw.price_level ?? null,
    hours: Weekday.options.flatMap((day) =>
      (timetable?.[day] ?? [])
        .slice(0, 10)
        .map(({ open, close }) => ({ day, open: time(open), close: time(close) })),
    ),
    attributes: [...new Set(attributes.map((name) => name.slice(0, 80)))].slice(0, 100),
    topics: Object.entries(raw.place_topics ?? {})
      .sort(([, a], [, b]) => b - a)
      .slice(0, 30)
      .map(([word, reviews]) => ({ word: word.slice(0, 80), reviews })),
  })
}

const review = z.object({
  type: z.string(),
  review_id: z.string().min(1).max(500),
  review_text: z.string().nullish(),
  original_review_text: z.string().nullish(),
  original_language: z.string().nullish().catch(null),
  timestamp: utc,
  rating: z.object({ value: z.number().min(0).max(5).nullish() }).nullish(),
  // Read only to take the name out of the texts. It is never kept.
  profile_name: z.string().nullish().catch(null),
  photos_count: z.unknown(),
  images: z.array(z.unknown()).nullish().catch(null),
  owner_answer: z.string().nullish(),
  original_owner_answer: z.string().nullish(),
  owner_timestamp: utc.nullish().catch(null),
})
function reviewOf(raw: z.infer<typeof review>): Review {
  const name = raw.profile_name ?? ''
  const written = prose(raw.original_review_text ?? raw.review_text, 5000)
  const answer = prose(raw.original_owner_answer ?? raw.owner_answer, 5000)
  return {
    id: raw.review_id,
    writtenAt: raw.timestamp,
    rating: raw.rating?.value ?? null,
    text: written && withoutName(written, name, 'review'),
    language: /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.exec(raw.original_language ?? '')?.[0] ?? null,
    photos: Math.min(1000, raw.images?.length ?? 0),
    answer: answer && withoutName(answer, name, 'answer'),
    answeredAt: answer ? (raw.owner_timestamp ?? null) : null,
  }
}
const reviews = group.extend({
  cid: z.string().nullish(),
  place_id: z.string().nullish(),
  rating: score,
  reviews_count: count.nullish(),
})

const invalid = (
  found: z.infer<typeof group>,
  where: { location_code: number; language_code: string },
) =>
  found.items_count !== (found.items?.length ?? 0) ||
  (found.location_code != null && found.location_code !== where.location_code) ||
  (found.language_code != null && found.language_code !== where.language_code)
// The answer has to name the listing that was asked for, as far as it names one.
const same = (
  asked: BusinessRequest['place'],
  found: { cid?: string | null | undefined; place_id?: string | null | undefined },
) =>
  'cid' in asked
    ? found.cid == null || found.cid === asked.cid
    : found.place_id == null || found.place_id === asked.placeId

export function businessCall(request: BusinessRequest): Call {
  const { product, place } = request
  const { baseUsd, metadata, path } = products[product]
  const identity = 'cid' in place ? { cid: place.cid } : { place_id: place.placeId }
  if (product === 'businessProfile') {
    const keyword = 'cid' in place ? 'cid:' + place.cid : 'place_id:' + place.placeId
    return {
      maximumUsd: decimal(units(baseUsd), scale),
      payload: (where) => ({ keyword, ...where }),
      matches: (sent, data) =>
        Object.entries({ ...metadata, ...sent }).every(([name, value]) =>
          isDeepStrictEqual(data[name], value),
        ),
      paths: ['v3/' + path],
      read(result, where) {
        const none = { kind: 'listing' as const, facts: null, stars: null, rating: null, votes: null }
        if (result === null) return none
        const found = group.safeParse(result).data
        if (!found || invalid(found, where)) return
        if (!found.items?.length) return none
        const item = listing.safeParse(found.items[0]).data
        if (!item || !same(place, item)) return
        const facts = factsOf(item)
        return {
          ...{ kind: 'listing', facts, stars: item.rating_distribution ?? null },
          ...rated(item.rating),
        }
      },
    }
  }
  const { depth } = request
  return {
    maximumUsd: decimal(units(baseUsd) * BigInt(depth / 10), scale),
    // The fast queue takes about a minute, the usual one up to 45.
    payload: (where) => ({ ...identity, ...where, depth, sort_by: 'newest', priority: 2 }),
    // Taking the order, the supplier names it the other way round than when it answers.
    matches: (sent, data) =>
      data.se === metadata.se &&
      ((data.api === metadata.api && data.function === metadata.function) ||
        (data.api === metadata.function && data.function === 'task_post')) &&
      Object.entries(sent).every(
        ([name, value]) =>
          isDeepStrictEqual(data[name], value) || (name === 'priority' && data[name] === undefined),
      ),
    paths: ['v3/' + path],
    later: true,
    read(result, where) {
      if (result === null) return { kind: 'reviews', received: 0, rows: [], rating: null, votes: null }
      const found = reviews.safeParse(result).data
      if (!found || invalid(found, where) || !same(place, found)) return
      const rows = new Map<string, Review>()
      for (const raw of found.items ?? []) {
        const item = review.safeParse(raw).data
        // An entry without its date or identity cannot be kept. The others count.
        if (item) rows.set(item.review_id, reviewOf(item))
      }
      if (found.items?.length && !rows.size) return
      const { rating, votes } = rated(found.rating)
      return {
        kind: 'reviews',
        received: Math.min(depth, found.items?.length ?? 0),
        rows: [...rows.values()].slice(0, depth),
        rating,
        votes: votes ?? found.reviews_count ?? null,
      }
    },
  }
}
