import { z } from 'zod'

// Only vocabulary labels from this list may cross the capture boundary.
// Custom types, property values, identifiers and contexts stay in the document.
export const StructuredType = z.enum([
  'Article',
  'BlogPosting',
  'NewsArticle',
  'BreadcrumbList',
  'ListItem',
  'ItemList',
  'WebPage',
  'WebSite',
  'CollectionPage',
  'ContactPage',
  'AboutPage',
  'ProfilePage',
  'Organization',
  'LocalBusiness',
  'OnlineStore',
  'Restaurant',
  'Hotel',
  'Store',
  'Brand',
  'Person',
  'PostalAddress',
  'GeoCoordinates',
  'Place',
  'Product',
  'ProductGroup',
  'Offer',
  'AggregateOffer',
  'MerchantReturnPolicy',
  'OfferShippingDetails',
  'Review',
  'AggregateRating',
  'Rating',
  'Service',
  'FAQPage',
  'QAPage',
  'Question',
  'Answer',
  'HowTo',
  'HowToStep',
  'Recipe',
  'Event',
  'Course',
  'JobPosting',
  'ImageObject',
  'VideoObject',
  'AudioObject',
  'SoftwareApplication',
  'MobileApplication',
  'Book',
  'Movie',
  'CreativeWork',
  'Dataset',
  'SearchAction',
  'ContactPoint',
  'MedicalWebPage',
  'TouristTrip',
])
export type StructuredType = z.infer<typeof StructuredType>
// A profile check is a local field hint. It cannot change an audit finding
// or satisfy a recheck. Property values and object references never cross
// this boundary.
export const FieldHint = z.enum([
  'Product.name',
  'Product.offers',
  'Product.offers.price',
  'Product.offers.priceCurrency',
  'BreadcrumbList.itemListElement',
  'BreadcrumbList.position',
  'BreadcrumbList.name',
  'BreadcrumbList.item',
  'Event.name',
  'Event.location',
  'Event.startDate',
  'Event.previousStartDate',
  'Recipe.name',
  'Recipe.image',
  'VideoObject.name',
  'VideoObject.thumbnailUrl',
  'VideoObject.uploadDate',
  'LocalBusiness.name',
  'LocalBusiness.address',
])
export type FieldHint = z.infer<typeof FieldHint>
export const supportedProfiles = [
  'Product',
  'BreadcrumbList',
  'Event',
  'Recipe',
  'VideoObject',
  'LocalBusiness',
] as const satisfies readonly StructuredType[]
const profileCount = z
  .int()
  .min(0)
  .max(8192 * supportedProfiles.length)
export const FieldChecks = z
  .strictObject({
    version: z.literal(1),
    checked: profileCount,
    limited: profileCount,
    affected: profileCount,
    hints: z.partialRecord(FieldHint, profileCount.positive()),
  })
  .refine((value) => {
    const counts = Object.values(value.hints)
    return (
      value.affected <= value.checked + value.limited &&
      counts.every((n) => n <= value.affected) &&
      counts.reduce((sum, n) => sum + n, 0) >= value.affected
    )
  })
export type FieldChecks = z.infer<typeof FieldChecks>
export const pageCountLimit = 50_000
export const StructuredFacts = z
  .strictObject({
    blocks: z.int().min(0).max(pageCountLimit),
    clipped: z.literal(true).optional(),
    malformed: z.int().min(0).max(64),
    untyped: z.int().min(0).max(64),
    skipped: z.int().min(0).max(pageCountLimit),
    entities: z.int().min(0).max(8192),
    unknown: z.int().min(0).max(8192),
    types: z.array(StructuredType).max(StructuredType.options.length),
    profiles: FieldChecks.optional(),
    // Typed entities per listed type. An entity with two listed types counts
    // for both. Absent for pages measured by an older parser.
    counts: z.partialRecord(StructuredType, z.int().min(1).max(8192)).optional(),
  })
  .refine(
    (f) =>
      (!f.counts ||
        (Object.keys(f.counts).length === f.types.length &&
          f.types.every((type) => f.counts?.[type] !== undefined))) &&
      f.malformed + f.untyped + f.skipped <= f.blocks &&
      f.unknown <= f.entities &&
      (!f.profiles ||
        (f.profiles.checked + f.profiles.limited <=
          (f.entities - f.unknown) * supportedProfiles.filter((type) => f.types.includes(type)).length &&
          Object.keys(f.profiles.hints).every((key) =>
            f.types.some((type) => key.startsWith(type + '.')),
          ))) &&
      new Set(f.types).size === f.types.length,
  )
export type StructuredFacts = z.infer<typeof StructuredFacts>
