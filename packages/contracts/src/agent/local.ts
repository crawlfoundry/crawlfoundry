import { z } from 'zod'
import {
  AreaCenter,
  AreaDepth,
  AreaDeviceList,
  AreaGridConfig,
  areaGridSizes,
  AreaGridSize,
  AreaKeywordList,
  areaMaxRadiusM,
  areaMaxRuns,
  areaMinRadiusM,
  AreaMeasurement,
  AreaPosition,
  AreaProgressPoint,
  AreaRunPage,
  AreaRunReport,
  AreaScheduleId,
  AreaScheduleState,
  BusinessSearchConfig,
  EditBusiness,
  LocalBand,
  LocalClicks,
  LocalDay,
  LocalDaysQuery,
  LocalSuggestions,
  LocalTaskInput,
  LocalBusinessId,
  LocalQuery,
  LocalSurface,
  MapsCid,
  MapsPlaceId,
  SaveBusinessReference,
} from '../documents.ts'
import { DocumentId } from '../document-id.ts'
import { ExportFormat } from '../exports.ts'
import { Description, Device, Market, Phrase, PublicPage } from '../keywords.ts'
import { PlaceBlock, PlaceCode, PlaceList, PlaceQuery } from '../market-places.ts'
import { DecimalAmount } from '../order-money.ts'
import { Cadence } from '../rank-campaigns.ts'
import { WebsiteDomain } from '../settings.ts'
import {
  Day,
  GivenInstant,
  Id,
  Instant,
  Interval,
  intervalInput,
  periodInput,
  searchTerm,
} from './common.ts'
import { maxCents } from './purchases.ts'
import { Place } from './rankings.ts'

// Rows the examples below name. tests/capabilities/local.ts creates them.
export const sample = {
  measurement: 'a0000000-0000-4000-8000-00000000c201',
  earlier: 'a0000000-0000-4000-8000-00000000c202',
  spareMeasurement: 'a0000000-0000-4000-8000-00000000c203',
  deletedMeasurement: 'a0000000-0000-4000-8000-00000000c204',
  grid: 'a0000000-0000-4000-8000-00000000c211',
  // Changed by the examples that write.
  editedGrid: 'a0000000-0000-4000-8000-00000000c212',
  spareGrid: 'a0000000-0000-4000-8000-00000000c213',
  deletedGrid: 'a0000000-0000-4000-8000-00000000c214',
  business: 'a0000000-0000-4000-8000-00000000c221',
  editedBusiness: 'a0000000-0000-4000-8000-00000000c222',
  spareBusiness: 'a0000000-0000-4000-8000-00000000c223',
  deletedBusiness: 'a0000000-0000-4000-8000-00000000c224',
  search: 'a0000000-0000-4000-8000-00000000c231',
} as const

const text = z.string()
const count = z.int().min(0)
const known = z.number().nullable()
const list = Market.shape.market.describe(
  'Two letters, such as DE. The country of the website if left out.',
)

// ------------------------------------------------------------ what every answer repeats

const Share = z.strictObject({ hits: count, eligible: count })
export const LocalNumbers = z.strictObject({
  planned: count,
  measured: count,
  found: count,
  // Measured points without a hit. The average position leaves them out.
  notFound: count,
  // eligible: points whose results reach deep enough to tell. The others are gaps, never misses.
  top3: Share,
  top10: Share,
  // Over the points where it was found. Null without any.
  averagePosition: known,
})
export type LocalNumbers = z.infer<typeof LocalNumbers>
const head = {
  surface: LocalSurface,
  location: text,
  // Only for Google Maps.
  business: z.strictObject({ id: Id, name: text }).nullable(),
}
const measured = { ...head, phrase: text, device: Device, measuredAt: Instant }

const filter = {
  surface: LocalSurface.optional().describe(
    'organic: web results. maps: Google Maps. Both if left out.',
  ),
  search: searchTerm(200).optional().describe('Part of the keyword.'),
  location: Description.optional().describe('Name of the place exactly as an answer shows it.'),
  device: Device.optional(),
  businessId: LocalBusinessId.optional().describe('Only Google Maps measurements of this business.'),
}
const span = { ...periodInput, ...filter }
const one = { measurementId: DocumentId }
const band = LocalBand.optional().describe(
  'Which points count: all, the inner half around the centre or the outer half.',
)
const subject = LocalQuery.shape.subject.describe(
  'Whose places: key of an entry in competitors, such as a domain. The own website or business if left out.',
)

// ------------------------------------------------------------ reading results

export const LocalSpan = z.strictObject(span)
const Pair = z.strictObject({ eligible: count, current: count, previous: count })
export const LocalPlaces = z.strictObject({
  items: z.array(
    z.strictObject({
      ...head,
      keywords: count,
      devices: count,
      // Of the grid. Null: its keywords were measured in grids of different size.
      radiusM: count.nullable(),
      measuredAt: Instant,
      figures: LocalNumbers,
      // Against the measurement before, over points measured both times. Null without one.
      change: z.strictObject({ found: Pair, top3: Pair, top10: Pair }).nullable(),
    }),
  ),
})
export const LocalDaysInput = LocalDaysQuery.omit({ from: true, to: true }).extend(periodInput)
export const LocalDayRows = z.strictObject({
  surface: LocalSurface,
  // The state at the end of each measured day, with what Search Console counted on that day.
  items: z.array(LocalDay.extend({ clicks: count.nullable(), impressions: count.nullable() })),
  clicks: LocalClicks.omit({ days: true, canLoad: true, loadedAt: true }).extend({
    loadedAt: Instant.nullable(),
  }),
})
export const LocalSuggestionRows = z.strictObject({
  items: z.array(LocalSuggestions.shape.items.element.extend({ phrase: text })),
})
export const LocalTimelineInput = z.strictObject({
  ...span,
  ...intervalInput,
  measurementId: DocumentId.optional().describe('Only the series this measurement belongs to.'),
  domain: WebsiteDomain.optional().describe(
    'The own domain or a competitor chosen with the measurement. Web results only.',
  ),
})
export const LocalTimeline = z.strictObject({
  interval: Interval.describe('Each entry is the newest measurement of its step.'),
  items: z.array(
    z.strictObject({
      ...head,
      phrase: text,
      device: Device,
      points: z.array(
        z.strictObject({
          from: Day,
          measurementId: Id,
          measured: count,
          found: count,
          notFound: count,
          top3: count,
          top10: count,
          averagePosition: known,
        }),
      ),
    }),
  ),
})
export const LocalRows = z.strictObject({
  items: z.array(z.strictObject({ id: Id, ...measured, figures: LocalNumbers })),
})

const Direction = z.enum(['centre', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'])
export type Direction = z.infer<typeof Direction>
const Subject = z.strictObject({ key: text, name: text, own: z.boolean() })
export const LocalOneInput = z.strictObject({ ...one, subject, band })
export const LocalOne = z.strictObject({
  verdict: text,
  id: Id,
  ...measured,
  market: text,
  language: text,
  center: AreaPosition,
  radiusM: count,
  // Results asked for at every point.
  depth: count,
  subject: Subject,
  figures: LocalNumbers,
  // Where around the centre it is found, only directions with a point.
  directions: z.array(
    z.strictObject({ direction: Direction, measured: count, found: count, averagePosition: known }),
  ),
})
const spot = { point: count, direction: Direction, metres: count }
export const LocalPointsInput = z.strictObject({
  ...one,
  subject,
  band,
  direction: Direction.optional(),
  top: z.int().min(1).max(20).optional().describe('Adds the first results of every point, up to 20.'),
})
export const LocalPoints = z.strictObject({
  subject: Subject,
  items: z.array(
    z.strictObject({
      ...{ ...spot, ...AreaPosition.shape },
      position: Place,
      url: text.nullable(),
      results: z.array(
        z.strictObject({
          position: count,
          name: text.nullable(),
          url: text.nullable(),
          rating: known,
          reviews: known,
        }),
      ),
    }),
  ),
})
export const LocalRivalsInput = z.strictObject({ ...one, band })
export const LocalRivalRows = z.strictObject({
  items: z.array(
    z.strictObject({
      // Names it as subject in the other views.
      key: text,
      name: text,
      own: z.boolean(),
      // Chosen together with the measurement.
      declared: z.boolean(),
      portal: z.boolean(),
      ...LocalNumbers.omit({ planned: true }).shape,
    }),
  ),
})
export const LocalCompareInput = z.strictObject({
  ...one,
  baseId: DocumentId.optional().describe(
    'An older measurement of the same series. The one right before if left out.',
  ),
  subject,
  band,
})
export const LocalCompared = z.strictObject({
  verdict: text,
  measuredAt: Instant,
  // Null: there is nothing older to compare with.
  base: z.strictObject({ id: Id, measuredAt: Instant }).nullable(),
  subject: Subject,
  top3: Pair,
  top10: Pair,
  averagePosition: z.strictObject({ matched: count, current: known, previous: known }),
  // Largest changes first.
  items: z.array(
    z.strictObject({
      ...spot,
      position: Place,
      previousPosition: Place,
      // Positive: better than before.
      change: known,
      // outside: found neither time. gap: one of the two was not measured.
      status: z.enum(['improved', 'declined', 'same', 'outside', 'gap']),
    }),
  ),
})

// ------------------------------------------------------------ stored grids

export const GridsInput = z.strictObject({
  surface: filter.surface,
  states: z.array(AreaScheduleState).min(1).optional(),
})
const cents = z.int().min(0).nullable()
const plan = {
  state: AreaScheduleState,
  // Why a schedule stopped by itself.
  reason: text.nullable(),
  cadence: Cadence,
  nextRunAt: Instant.nullable(),
}
export const GridRow = z.strictObject({
  id: Id,
  version: count,
  ...head,
  ...plan,
  grid: AreaGridSize,
  radiusM: count,
  keywords: count,
  devices: z.array(Device),
  // Requests of one run: points x keywords x devices.
  checks: count,
})
export type GridRow = z.infer<typeof GridRow>
export const GridRows = z.strictObject({ items: z.array(GridRow) })
export const GridOnly = z.strictObject({ gridId: AreaScheduleId })
export const Grid = GridRow.extend({
  market: text,
  language: text,
  center: AreaPosition,
  phrases: z.array(text),
  depth: count,
  // Runs the schedule makes in all, and how many it made.
  maximumRuns: count,
  runs: count,
  approvedPerRunCents: cents,
  approvedTotalCents: cents,
  lastRun: z.strictObject({
    // waiting: nothing ran yet. refused: a run was stopped before it began.
    state: AreaRunReport.shape.state,
    reason: AreaRunReport.shape.reason,
    at: Instant.nullable(),
    chargedCents: cents,
  }),
})
export const SavedGrid = Grid.extend({
  // A running schedule stops when its grid changes, until a person or a purchase confirms the new price.
  stoppedSchedule: z.boolean(),
})
const RunState = AreaRunPage.shape.items.element.shape.state
export const GridProgress = z.strictObject({
  open: z.boolean(),
  done: count.nullable(),
  checks: count.nullable(),
  items: z.array(AreaProgressPoint.extend({ phrase: text, deviceName: Device })),
})
export const GridRuns = z.strictObject({
  items: z.array(
    z.strictObject({
      id: Id,
      state: RunState,
      // Measured right away, outside the schedule.
      once: z.boolean(),
      startedAt: Instant,
      finishedAt: Instant.nullable(),
      checks: count,
      done: count.describe('Checks answered so far, of a finished run the ones with a result.'),
      missing: count,
      measurementIds: z.array(Id),
      chargedCents: cents,
    }),
  ),
})
const planned = {
  devices: AreaDeviceList.optional().describe('mobile if left out.'),
  grid: AreaGridSize.optional().describe(
    `Points: ${areaGridSizes.join(', ')}. ring9 is the centre and eight points around it. 5x5 if left out.`,
  ),
  radiusM: z
    .int()
    .min(areaMinRadiusM)
    .max(areaMaxRadiusM)
    .optional()
    .describe('Distance from the centre to the farthest point in metres, 5000 if left out.'),
  depth: AreaDepth.optional().describe('Results per point for web results, 20 if left out.'),
  cadence: Cadence.optional().describe('How often a confirmed schedule measures, monthly if left out.'),
  firstAt: GivenInstant.nullable()
    .optional()
    .describe('First date in UTC, up to 90 days ahead. Null starts on confirmation.'),
  maximumRuns: z
    .int()
    .min(1)
    .max(areaMaxRuns)
    .optional()
    .describe('How often it measures in all, 1 if left out.'),
}
const center = AreaCenter.describe(
  'Explicit latitude and longitude. Required for every new grid, also with businessId.',
)
export const AddGrid = z.strictObject({
  location: Description.optional().describe(
    'Name of the place, such as Berlin Mitte. With businessId its name if left out.',
  ),
  keywords: AreaKeywordList,
  businessId: LocalBusinessId.optional().describe(
    'A saved business: measures Google Maps. Without it the grid measures web results of the website.',
  ),
  center,
  market: list.optional(),
  language: Market.shape.language.optional(),
  ...planned,
})
export const ChangeGrid = z.strictObject({
  gridId: AreaScheduleId,
  version: EditBusiness.shape.version,
  location: Description.optional(),
  keywords: AreaKeywordList.optional(),
  center: AreaCenter.optional().describe('Required when changing the location.'),
  ...planned,
})

// ------------------------------------------------------------ businesses and places

const listing = {
  name: text,
  address: text.nullable(),
  // Identify it on Google Maps.
  cid: MapsCid.nullable(),
  placeId: MapsPlaceId.nullable(),
  position: AreaPosition.nullable(),
}
export const Business = z.strictObject({
  id: Id,
  version: count,
  ...listing,
  // A schedule that is not finished measures it, so it cannot be deleted.
  tracked: z.boolean(),
  updatedAt: Instant,
})
export const BusinessesInput = z.strictObject({
  search: searchTerm(120).optional().describe('Part of the name or the address.'),
  tracked: z.boolean().optional().describe('true: only those a schedule measures.'),
})
export const Businesses = z.strictObject({ items: z.array(Business) })
export const BusinessOnly = z.strictObject({ businessId: LocalBusinessId })
export const BusinessDetail = Business.extend({
  grids: z.array(
    z.strictObject({ id: Id, state: AreaScheduleState, grid: AreaGridSize, radiusM: count }),
  ),
  lastMeasurement: z
    .strictObject({ id: Id, phrase: text, measuredAt: Instant, figures: LocalNumbers })
    .nullable(),
})
export const AddBusiness = z.strictObject({
  reference: SaveBusinessReference.shape.reference.describe(
    'Google Maps link, CID or Place ID. Google short links are resolved before saving.',
  ),
  name: SaveBusinessReference.shape.name.describe('Needed when the address does not contain the name.'),
  address: EditBusiness.shape.address,
})
export const ChangeBusiness = z.strictObject({
  businessId: LocalBusinessId,
  version: EditBusiness.shape.version,
  name: EditBusiness.shape.name,
  address: EditBusiness.shape.address,
})
const search = {
  id: Id,
  phrase: text,
  location: text,
  market: text,
  language: text,
  state: AreaRunReport.shape.state,
  searchedAt: Instant,
}
export const BusinessSearches = z.strictObject({
  items: z.array(z.strictObject({ ...search, found: count })),
})
export const SearchOnly = z.strictObject({ searchId: AreaScheduleId })
export const BusinessSearchResult = z.strictObject({
  ...search,
  // In the order Google Maps shows them.
  results: z.array(
    z.strictObject({
      position: count,
      ...{ cid: MapsCid.nullable(), placeId: MapsPlaceId.nullable(), name: text.nullable() },
      ...{ address: text.nullable(), domain: text.nullable(), category: text.nullable() },
      ...{ rating: known, reviews: known },
      saved: z.boolean(),
    }),
  ),
})

export const PlacesInput = z.strictObject({
  search: searchTerm(100, 2).describe('Name of a town, such as München or Frankfurt.'),
  market: list.optional(),
  for: PlaceQuery.shape.for
    .optional()
    .describe('results: rankings and Google Maps, if left out. volume: local search volume.'),
})
export const LoadPlaces = z.strictObject({ market: list.optional() })
export const Places = z.strictObject({
  market: text,
  // ready: the towns are complete. requested: they are being loaded, ask again in a minute.
  // none, failed: nothing is loaded.
  state: PlaceList.shape.state,
  // Why this connection cannot load them.
  blocked: PlaceBlock.nullable(),
  places: z.array(
    z.strictObject({
      code: count,
      // Pass this text as location of keywords and rankings.
      location: text,
      name: text,
      region: text.nullable(),
      kind: text,
    }),
  ),
})

// ------------------------------------------------------------ own measurements and files

const measurement = AreaMeasurement.shape
const importLimit = 225
export const ImportLocal = z.strictObject({
  phrase: Phrase,
  location: Description,
  device: Device,
  market: list.optional(),
  language: Market.shape.language.optional(),
  measuredAt: Instant,
  center: AreaPosition,
  radiusM: z.int().min(1).max(areaMaxRadiusM).describe('Every point lies within this distance.'),
  depth: z.int().min(1).max(100).describe('Results asked for at every point.'),
  source: Description.describe('Where the numbers come from, such as the name of the other tool.'),
  competitors: measurement.rivals.optional().describe('Up to 4 domains to follow beside the own one.'),
  points: z
    .array(
      AreaPosition.extend({
        urls: z
          .array(PublicPage)
          .min(1)
          .max(100)
          .nullable()
          .describe('Every result from position 1 without gaps, at most depth. null: not measured.'),
      }),
    )
    .min(1)
    .max(importLimit),
})
export const MeasurementOnly = LocalTaskInput
export const LocalFile = z.strictObject({
  dataset: z
    .enum(['points', 'results', 'comparison', 'history', 'competitors'])
    .describe(
      'points: position per point. results: everything found there. comparison: two dates. history: the course of the period. competitors: the others in the grid.',
    ),
  format: ExportFormat.optional().describe('csv if left out.'),
  measurementId: DocumentId.optional().describe('Needed for everything but history.'),
  baseId: DocumentId.optional().describe('Only for comparison.'),
  subject,
  band,
  ...span,
  ...intervalInput,
})

// ------------------------------------------------------------ buying

const fresh = z
  .boolean()
  .optional()
  .describe('true measures again what is less than a day old. A person has to approve that.')
export const GridPreview = z.strictObject({
  gridId: AreaScheduleId.optional().describe(
    'A saved grid from local_get (view grids). Leave out to name a place with the other fields.',
  ),
  ...AddGrid.omit({ cadence: true, maximumRuns: true, firstAt: true }).partial().shape,
  keywords: AreaKeywordList.optional().describe(
    'Needed without gridId. With gridId some of its keywords, all if left out.',
  ),
  fresh,
  maxCents: maxCents.describe(
    'The most a grid may cost. Shows the largest choice within it: a new place without grid gets fewer points first, then only the first keywords are left. fitted names grid and count.',
  ),
})
export type GridPreview = z.infer<typeof GridPreview>
export const GridSchedulePreview = GridOnly.extend({
  version: ChangeGrid.shape.version,
  resume: z
    .boolean()
    .optional()
    .describe('Required to continue a paused or blocked grid at its next date.'),
})
export const SearchPreview = z.strictObject({
  phrase: Phrase.describe('Name of the business, or what it offers.'),
  place: PlaceCode.describe('Code of the town from local_businesses (view places).'),
  market: list.optional(),
  language: Market.shape.language.optional(),
  fresh,
})

// Stored with a preview, so that a person approves exactly the same.
const saved = z.strictObject({ id: AreaScheduleId, version: count })
export const GridWish = z.strictObject({
  // Null: a new place, saved as a grid by the purchase.
  grid: saved.nullable(),
  config: AreaGridConfig,
  fresh: z.boolean(),
})
export const SearchWish = z.strictObject({ config: BusinessSearchConfig, fresh: z.boolean() })
const terms = z.strictObject({
  priceVersion: z.int().positive(),
  maximumCents: count,
  externalUsd: DecimalAmount.nullable(),
})
export type AreaTerms = z.infer<typeof terms>
export const GridOrder = GridWish.omit({ fresh: true }).extend({ keywords: AreaKeywordList, terms })
export const SearchOrder = SearchWish.omit({ fresh: true }).extend({ terms })
