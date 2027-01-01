import { z } from 'zod'
import { LocalBusinessId } from '../documents.ts'
import { ExportFormat } from '../exports.ts'
import { Market } from '../keyword-filters.ts'
import { GivenDay, Id, Instant, SearchTerm, sortBy } from './common.ts'

// The listing of saved businesses on Google Maps and their reviews. Who wrote a review is
// never stored (docs/adr/0020-agent-access.md).

// Rows the examples below name. tests/capabilities/local.ts creates them.
export const profileSample = {
  review: 'bc94d733-afdd-48df-a5ea-f946332a3a22',
  reading: 'a0000000-0000-4000-8000-00000000c241',
  spare: 'a0000000-0000-4000-8000-00000000c242',
  deleted: 'a0000000-0000-4000-8000-00000000c243',
} as const

export const profileLimit = 20
export const reviewsLimit = 500
export const usualReviews = 50
const market = Market.shape.market.describe('Country the business is looked up in, such as DE.')
const language = Market.shape.language.describe('Language of the answer.')
const businessIds = z
  .array(LocalBusinessId)
  .min(1)
  .max(profileLimit)
  .refine((list) => new Set(list).size === list.length)
  .describe('Up to 20 saved businesses. Save one with local_save first.')
const fresh = z
  .boolean()
  .optional()
  .describe('true buys again although current data is stored. A person has to approve that.')
const reviews = z
  .int()
  .min(10)
  .max(reviewsLimit)
  .multipleOf(10)
  .describe('How many of the newest reviews for each business, in steps of 10.')
export const ProfilesPreview = z.strictObject({ businessIds, market, language, fresh })
export const ReviewsPreview = z.strictObject({
  businessIds: businessIds.max(10).describe('Up to 10 saved businesses.'),
  reviews: reviews
    .optional()
    .describe('How many of the newest reviews for each business, 50 if left out.'),
  market,
  language,
  fresh,
})
// What is stored with the preview, so that a person approves exactly this.
const wanted = { businessIds, market, language, fresh: z.boolean() }
export const ProfilesOrder = z.strictObject(wanted)
export type ProfilesOrder = z.infer<typeof ProfilesOrder>
export const ReviewsOrder = z.strictObject({ ...wanted, reviews })
export type ReviewsOrder = z.infer<typeof ReviewsOrder>

const text = z.string()
const count = z.int().min(0)
const rating = z.number().min(0).max(5).nullable()
const weekday = z.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'])
export const Weekday = weekday
export const Stars = z.strictObject({ 1: count, 2: count, 3: count, 4: count, 5: count })
export const OpeningHours = z.array(
  z.strictObject({ day: weekday, open: text.regex(/^\d\d:\d\d$/), close: text.regex(/^\d\d:\d\d$/) }),
)
// Keep the supplied hours intact. Only the part after midnight belongs to the next day.
export function dailyHours(hours: z.infer<typeof OpeningHours>) {
  const week = Weekday.options
  return hours.flatMap(({ day, open, close }) => {
    if (close > open) return [{ day, open, close }]
    if (close === open && open !== '00:00') return []
    const spans = [{ day, open, close: '24:00' }]
    if (close !== '00:00')
      spans.push({ day: week[(week.indexOf(day) + 1) % week.length]!, open: '00:00', close })
    return spans
  })
}
// What a listing said on one day. The name is the one of the listing, not the saved one.
export const ListingFacts = z.strictObject({
  title: text.max(300),
  description: text.max(2000).nullable(),
  category: text.max(120).nullable(),
  categories: z.array(text.max(120)).max(20),
  address: text.max(300).nullable(),
  phone: text.max(60).nullable(),
  website: text.max(2100).nullable(),
  photos: count.nullable(),
  claimed: z.boolean().nullable(),
  status: z.enum(['open', 'closed', 'temporarily_closed', 'closed_forever']).nullable(),
  priceLevel: z.enum(['inexpensive', 'moderate', 'expensive', 'very_expensive']).nullable(),
  // Empty: no opening hours are given.
  hours: OpeningHours.max(70),
  // What the listing says it offers, such as has_wheelchair_accessible_entrance.
  attributes: z.array(text.max(80)).max(100),
  // Words reviews often name, with the number of reviews.
  topics: z.array(z.strictObject({ word: text.max(80), reviews: count })).max(30),
})
export type ListingFacts = z.infer<typeof ListingFacts>

export const ProfileDetails = z.strictObject({
  hours: ListingFacts.shape.hours.nullable().optional(),
  weeklyHours: z.number().positive().max(168).nullable().optional(),
  attributes: ListingFacts.shape.attributes.nullable().optional(),
})
export const ComparedAttributes = z.array(ListingFacts.shape.attributes.element).optional()

export const ProfileInput = z.strictObject({ businessId: LocalBusinessId })
// What is worth completing in a listing.
export const ListingGap = z.enum([
  'not_claimed',
  'no_description',
  'no_website',
  'no_phone',
  'no_hours',
  'few_photos',
  'one_category',
])
export type ListingGap = z.infer<typeof ListingGap>
// What to do next for a listing, the most urgent first. Every step names its reason in figures.
export const stepKinds = [
  'marked_closed',
  'critical_reviews',
  'not_claimed',
  'no_hours',
  'no_description',
  'no_website',
  'no_phone',
  'saturday',
  'attributes',
  'categories',
  'photos',
  'open_reviews',
  'more_reviews',
] as const
export const comparedLimit = 4
export const ListingStep = z.strictObject({
  step: z.enum(stepKinds),
  // Such as the number of photos or of reviews without an answer.
  own: count.nullable(),
  // How many of the compared businesses have what is missing here, and how many were compared.
  having: count,
  compared: count,
  // Their average.
  average: count.nullable(),
  // Categories or attributes they use and this one does not, the most common first.
  examples: z.array(text).max(3),
})
export type ListingStep = z.infer<typeof ListingStep>
export const StepsInput = z.strictObject({
  businessId: LocalBusinessId,
  against: z
    .array(LocalBusinessId)
    .max(comparedLimit)
    .optional()
    .describe('Up to 4 saved businesses to compare with. The most reviewed ones if left out.'),
})
export const StepRows = z.strictObject({
  business: text,
  against: z.array(z.strictObject({ businessId: Id, business: text })).max(comparedLimit),
  items: z.array(ListingStep).max(stepKinds.length),
})
export const ProfilesInput = z.strictObject({
  search: SearchTerm.optional().describe('Part of the name or address.'),
})
export const ProfilesExport = z.strictObject({
  format: ExportFormat.optional().describe('csv if left out.'),
})
export const ProfileRows = z.strictObject({
  comparedAttributes: ComparedAttributes,
  items: z.array(
    z.strictObject({
      businessId: Id,
      business: text,
      // Null: Google Maps does not know this listing, or nothing was bought yet.
      measuredAt: Instant.nullable(),
      category: text.nullable(),
      rating,
      votes: count.nullable(),
      photos: count.nullable(),
      website: text.nullable(),
      // Its website is the one of this site.
      own: z.boolean(),
      // Of the main category and all others.
      categories: z.array(text),
      openDays: z.array(weekday),
      ...ProfileDetails.shape,
      gaps: z.array(ListingGap),
    }),
  ),
})
const Figure = z.strictObject({
  measuredAt: Instant,
  rating,
  votes: count.nullable(),
})
export const ProfileView = z.strictObject({
  business: z.strictObject({ id: Id, name: text }),
  // Null: Google Maps does not know this listing, or nothing was bought yet.
  readingId: Id.nullable(),
  measuredAt: Instant.nullable(),
  profile: ListingFacts.nullable(),
  rating,
  votes: count.nullable(),
  stars: Stars.nullable(),
  gaps: z.array(ListingGap),
  // Every measurement of rating and number of reviews, newest first.
  history: z.array(Figure.extend({ readingId: Id, from: z.enum(['profile', 'reviews']) })),
  // Of the stored reviews. Null without any.
  reviews: z
    .strictObject({
      stored: count,
      // Without an answer of the owner.
      unanswered: count,
      // Two stars or fewer without an answer.
      critical: count,
      // Two stars or fewer, answered or not.
      low: count,
      newestAt: Instant,
    })
    .nullable(),
})
const reviewFilter = {
  businessId: LocalBusinessId.optional().describe('Reviews of all saved businesses if left out.'),
  q: SearchTerm.optional().describe('Words inside the review or the answer.'),
  minRating: z.int().min(1).max(5).optional(),
  maxRating: z.int().min(1).max(5).optional(),
  answered: z.boolean().optional().describe('false: only reviews the owner has not answered.'),
  from: GivenDay.optional().describe('Written on this day or later.'),
  to: GivenDay.optional().describe('Written on this day or earlier.'),
}
export const ReviewFilter = z.strictObject(reviewFilter)
export type ReviewFilter = z.infer<typeof ReviewFilter>
export const ReviewsInput = z.strictObject({
  ...reviewFilter,
  sort: sortBy('writtenAt', 'rating').optional().describe('-writtenAt if left out: newest first.'),
})
export type ReviewsInput = z.infer<typeof ReviewsInput>
export const ReviewExport = z.strictObject({
  ...reviewFilter,
  format: ExportFormat.optional().describe('csv if left out.'),
})
export const ReviewRows = z.strictObject({
  items: z.array(
    z.strictObject({
      reviewId: Id,
      businessId: Id,
      business: text,
      writtenAt: Instant,
      rating,
      // Null: stars only.
      text: text.nullable(),
      language: text.nullable(),
      photos: count,
      answer: text.nullable(),
      answeredAt: Instant.nullable(),
    }),
  ),
})
export const ReadingOnly = z.strictObject({
  readingId: Id.describe('One measurement, from history of the view profile.'),
})
