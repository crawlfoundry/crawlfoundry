import { z } from 'zod'
import { Cents, Revision, WorkspaceId } from './access.ts'
import { Interval } from './agent/common.ts'
import { Day, SearchRowFailure } from './analytics.ts'
import {
  areaMaxKeywords,
  AreaDeviceList,
  AreaKeywordList,
  AreaPosition,
  AreaQuote,
  AreaScheduleId,
  AnyAreaSchedule,
} from './area-measurement.ts'
import { DocumentId } from './document-id.ts'
import { Description, ListName, Market, Phrase } from './keywords.ts'
import {
  AreaRunReport,
  LocalBusiness,
  LocalBusinessId,
  MapsBusiness,
  MapsPlace,
} from './local-business.ts'
import { shortText } from './market-link.ts'
import { DecimalAmount } from './order-money.ts'
import { WebsiteDomain } from './settings.ts'

// Readings of the local rankings: grids over organic results and over Google Maps, in one form.

const count = z.int().nonnegative()
const instant = z.int().positive()
export const LocalSurface = z.enum(['organic', 'maps'])
export type LocalSurface = z.infer<typeof LocalSurface>
export const LocalBand = z.enum(['all', 'inner', 'outer'])
export const localSeriesPage = 20
export const localPlacePage = 100

// hits of the points whose results reach deep enough to tell. The others are gaps, never misses.
const share = z.strictObject({ hits: count, eligible: count })
export const LocalFigures = z.strictObject({
  planned: count,
  measured: count,
  found: count,
  top3: share,
  top10: share,
  // Over the points with a position, null without any.
  average: z.number().positive().nullable(),
})
export type LocalFigures = z.infer<typeof LocalFigures>

const place = {
  surface: LocalSurface,
  market: Market.shape.market,
  language: Market.shape.language,
  location: Description,
  business: MapsBusiness.nullable(),
}
export const LocalMeasurementHead = z.strictObject({
  ...place,
  id: DocumentId,
  version: Revision,
  phrase: Phrase,
  device: Market.shape.device,
  observedAt: instant,
  center: AreaPosition,
  radiusM: z.int().positive(),
  depth: z.int().positive(),
})
export type LocalMeasurementHead = z.infer<typeof LocalMeasurementHead>

// A domain in the organic results, the key of a listing on Google Maps. Without one it is the own.
const subject = z.string().min(1).max(260)
export const LocalSubject = z.strictObject({ key: subject, name: z.string().max(260), own: z.boolean() })
export type LocalSubject = z.infer<typeof LocalSubject>
const reading = { checked: count.nullable(), rank: z.int().positive().nullable() }
const point = { index: count, ...AreaPosition.shape, metres: z.number().nonnegative() }

export const LocalResult = z.strictObject({
  rank: z.int().positive(),
  key: subject.nullable(),
  name: z.string().max(260).nullable(),
  url: z.url().nullable(),
  category: MapsPlace.shape.category,
  rating: MapsPlace.shape.rating,
  reviews: MapsPlace.shape.reviews,
})
export type LocalResult = z.infer<typeof LocalResult>

export const LocalQuery = z.strictObject({
  id: DocumentId,
  subject: subject.optional(),
  band: LocalBand.default('all'),
  // The first results of every point.
  results: z.int().min(0).max(20).default(0),
})
export type LocalQuery = z.input<typeof LocalQuery>
export const LocalMeasurement = z.strictObject({
  workspaceId: WorkspaceId,
  measurement: LocalMeasurementHead,
  subject: LocalSubject,
  figures: LocalFigures,
  points: z.array(
    z.strictObject({ ...point, ...reading, url: z.url().nullable(), results: z.array(LocalResult) }),
  ),
})
export type LocalMeasurement = z.infer<typeof LocalMeasurement>

export const LocalRivals = z.strictObject({
  workspaceId: WorkspaceId,
  measurement: LocalMeasurementHead,
  own: z.strictObject({ ...LocalSubject.shape, figures: LocalFigures }),
  // Seen most often near the front, at most areaCompetitorLimit.
  rivals: z.array(
    // declared: chosen together with the measurement.
    z.strictObject({
      ...LocalSubject.shape,
      declared: z.boolean(),
      portal: z.boolean(),
      figures: LocalFigures,
    }),
  ),
})
export type LocalRivals = z.infer<typeof LocalRivals>

export const LocalComparisonQuery = z.strictObject({
  id: DocumentId,
  // Without one the measurement of the same series before it.
  base: DocumentId.optional(),
  subject: subject.optional(),
  band: LocalBand.default('all'),
})
export type LocalComparisonQuery = z.input<typeof LocalComparisonQuery>
// Only points that were measured both times.
const pairs = z.strictObject({ eligible: count, current: count, previous: count })
export const LocalComparison = z.strictObject({
  workspaceId: WorkspaceId,
  measurement: LocalMeasurementHead,
  // Null when nothing earlier can be compared.
  base: z.strictObject({ id: DocumentId, observedAt: instant }).nullable(),
  subject: LocalSubject,
  top3: pairs,
  top10: pairs,
  average: z.strictObject({
    matched: count,
    current: z.number().positive().nullable(),
    previous: z.number().positive().nullable(),
  }),
  points: z.array(
    z.strictObject({
      ...point,
      current: z.strictObject(reading),
      previous: z.strictObject(reading),
      delta: z.int().nullable(),
      status: z.enum(['improved', 'declined', 'same', 'outside', 'gap']),
    }),
  ),
})
export type LocalComparison = z.infer<typeof LocalComparison>

const filters = {
  from: Day,
  to: Day,
  surface: LocalSurface.optional(),
  phrase: shortText(200).optional(),
  location: Description.optional(),
  device: Market.shape.device.optional(),
  business: LocalBusinessId.optional(),
}
const selection = { ...filters, page: z.int().min(1).max(5000).default(1) }
const ordered = (value: { from: string; to: string }) => value.from <= value.to

export const LocalCourseQuery = z
  .strictObject({
    ...selection,
    // Only the series of this measurement.
    series: DocumentId.optional(),
    // The own domain or a rival chosen with the measurement. Google Maps counts the own listing.
    domain: WebsiteDomain.optional(),
    interval: Interval.default('week'),
  })
  .refine(ordered)
export type LocalCourseQuery = z.input<typeof LocalCourseQuery>
// The newest measurement of every interval. An interval without one is missing.
export const LocalCourse = z.strictObject({
  workspaceId: WorkspaceId,
  from: Day,
  to: Day,
  interval: Interval,
  total: count,
  items: z
    .array(
      z.strictObject({
        ...place,
        // The newest measurement of the series.
        id: DocumentId,
        phrase: Phrase,
        device: Market.shape.device,
        points: z.array(
          z.strictObject({ from: Day, id: DocumentId, observedAt: instant, figures: LocalFigures }),
        ),
      }),
    )
    .max(localSeriesPage),
})
export type LocalCourse = z.infer<typeof LocalCourse>

export const LocalSummaryQuery = z.strictObject(selection).refine(ordered)
export type LocalSummaryQuery = z.input<typeof LocalSummaryQuery>
// Every place with the newest measurement of each keyword and device, and how it differs from the one before.
export const LocalSummary = z.strictObject({
  workspaceId: WorkspaceId,
  from: Day,
  to: Day,
  total: count,
  items: z
    .array(
      z.strictObject({
        ...place,
        keywords: count,
        devices: count,
        series: count,
        // Null: the keywords were measured in grids of different size.
        radiusM: count.nullable(),
        observedAt: instant,
        figures: LocalFigures,
        // Series with an earlier measurement. Without one the change is unknown.
        compared: count,
        change: z.strictObject({ found: pairs, top3: pairs, top10: pairs }).nullable(),
      }),
    )
    .max(localPlacePage),
})
export type LocalSummary = z.infer<typeof LocalSummary>

export const LocalDaysQuery = z.strictObject({
  from: Day,
  to: Day,
  surface: LocalSurface,
  location: Description.optional(),
  device: Market.shape.device.optional(),
  businessId: LocalBusinessId.optional(),
  market: Market.shape.market.optional(),
})
export type LocalDaysQuery = z.infer<typeof LocalDaysQuery>
const dailyShare = share.extend({
  // Every grid counts alike, whatever the number of its points. The counts stay those of the points.
  share: z.number().min(0).max(1).nullable(),
  reason: z.enum(['not_measured', 'not_delivered']).nullable(),
})
// How long the newest reading of a keyword, place and device stands for the days after it.
export const localHoldDays = 35
// The state at the end of a measured day: the newest reading of every keyword, place and device.
export const LocalDay = z.strictObject({
  day: Day,
  validThrough: Day.optional(),
  keywords: count,
  // One for every keyword, place and device, and how many of them were measured on this very day.
  series: count,
  renewed: count,
  // The average weighs every grid alike as well. Grids of one size give the plain average of all points.
  figures: LocalFigures.extend({ top3: dailyShare, top10: dailyShare }),
  averageReason: z.enum(['not_measured', 'nothing_found']).nullable(),
  // Against the preceding measured day in the window: other keywords, places or devices, or another
  // grid for one that stayed. The figures of both days then do not stand for the same points.
  keywordsChanged: z.boolean(),
  gridChanged: z.boolean(),
})
// What Search Console counted for the keywords of these days, on every day it delivered.
export const LocalClicks = z.strictObject({
  scope: z
    .enum(['all', 'country'])
    .nullable()
    .describe('Whole website in all countries, or proven to be one country. Never the town or grid.'),
  reason: z.enum(['maps', 'not_connected', 'no_right', 'not_measured', 'not_loaded']).nullable(),
  keywords: count,
  // Keywords with stored daily figures. The others are missing in the sums.
  loaded: count,
  loadedAt: instant.nullable(),
  issue: SearchRowFailure.nullable(),
  // This person can load missing figures from Search Console, free of charge.
  canLoad: z.boolean(),
  days: z.array(z.strictObject({ day: Day, clicks: count, impressions: count })).max(366),
})
export type LocalClicks = z.infer<typeof LocalClicks>
export type LocalDay = z.infer<typeof LocalDay>
export const LocalDays = z.strictObject({
  workspaceId: WorkspaceId,
  surface: LocalSurface,
  items: z.array(LocalDay).max(366),
  clicks: LocalClicks,
})
export const LocalClicksLoaded = z.strictObject({
  workspaceId: WorkspaceId,
  state: z.enum(['loaded', 'current', 'busy', 'failed']),
  issue: SearchRowFailure.nullable(),
})
export type LocalClicksLoaded = z.infer<typeof LocalClicksLoaded>

export const LocalKeywordSource = z.enum(['rankings', 'lists', 'domain'])
export const LocalSuggestionFilter = z.strictObject({
  source: LocalKeywordSource.optional(),
  list: ListName.optional(),
  search: shortText(180).optional(),
  location: Description.optional(),
  surface: LocalSurface.optional(),
  businessId: LocalBusinessId.optional(),
})
export const LocalSuggestionQuery = LocalSuggestionFilter.extend({
  offset: count.max(1_000_000_000).default(0),
  limit: z.int().min(1).max(500).default(50),
})
export type LocalSuggestionQuery = z.input<typeof LocalSuggestionQuery>
export const LocalSuggestions = z.strictObject({
  workspaceId: WorkspaceId,
  total: count,
  items: z
    .array(
      z.strictObject({
        phrase: Phrase,
        sources: z.array(LocalKeywordSource).min(1).max(3),
        volume: count.nullable(),
        volumeReason: z.literal('not_measured').nullable(),
        measured: z.boolean(),
      }),
    )
    .max(500),
})
export const LocalTaskInput = z.strictObject({ measurementId: DocumentId })

// Every measurement of the days, newest first.
export const LocalListQuery = z
  .strictObject({
    ...filters,
    offset: count.default(0),
    limit: z.int().min(1).max(500).default(50),
  })
  .refine(ordered)
export type LocalListQuery = z.input<typeof LocalListQuery>
export const LocalMeasurements = z.strictObject({
  workspaceId: WorkspaceId,
  total: count,
  items: z
    .array(
      z.strictObject({
        ...place,
        id: DocumentId,
        phrase: Phrase,
        device: Market.shape.device,
        observedAt: instant,
        figures: LocalFigures,
      }),
    )
    .max(500),
})
export type LocalMeasurements = z.infer<typeof LocalMeasurements>

// One stored grid or search with its last run.
export const LocalGrid = z.strictObject({
  workspaceId: WorkspaceId,
  item: AnyAreaSchedule,
  run: AreaRunReport,
})
export type LocalGrid = z.infer<typeof LocalGrid>

export const AreaRunPage = z.strictObject({
  workspaceId: WorkspaceId,
  total: count,
  items: z
    .array(
      z.strictObject({
        id: z.uuid(),
        // Measured right away, outside the schedule.
        once: z.boolean(),
        surface: LocalSurface,
        state: z.enum(['running', 'ready', 'partial', 'failed', 'unresolved']),
        at: instant,
        finishedAt: instant.nullable(),
        units: count,
        // Checks answered so far. Of a finished run the ones that brought a result.
        done: count,
        missing: count,
        // The stored measurements, one for each keyword and device.
        measurements: z.array(DocumentId).max(areaMaxKeywords * 2),
        chargedCents: Cents.nullable(),
        chargedUsd: DecimalAmount.nullable().optional(),
      }),
    )
    .max(30),
})
export type AreaRunPage = z.infer<typeof AreaRunPage>

// Measures a stored grid once. Dates, runs and the approved total of its schedule stay as they are.
export const MeasureGrid = z.strictObject({
  id: AreaScheduleId,
  version: Revision,
  keywords: AreaKeywordList.optional(),
  devices: AreaDeviceList.optional(),
})
export type MeasureGrid = z.infer<typeof MeasureGrid>
// What `activate` confirms, together with the price it has to name.
export const PreparedMeasurement = z.strictObject({
  id: AreaScheduleId,
  version: Revision,
  quote: AreaQuote,
})
export type PreparedMeasurement = z.infer<typeof PreparedMeasurement>

// An address on Google Maps, a CID or a Place ID. A name in the address is used when none is given.
export const SaveBusinessReference = z.strictObject({
  reference: z.string().trim().min(1).max(4000),
  name: LocalBusiness.shape.name.optional(),
  address: LocalBusiness.shape.address.optional(),
})
export type SaveBusinessReference = z.infer<typeof SaveBusinessReference>
export const MapsReferenceInput = SaveBusinessReference.pick({ reference: true })
export const EditBusiness = z
  .strictObject({
    id: LocalBusinessId,
    version: Revision,
    name: LocalBusiness.shape.name.optional(),
    address: LocalBusiness.shape.address.unwrap().optional(),
  })
  .refine((value) => value.name !== undefined || value.address !== undefined)
export type EditBusiness = z.infer<typeof EditBusiness>
