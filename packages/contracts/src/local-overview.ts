import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Day } from './analytics.ts'
import { AreaDeviceList, areaMaxKeywords, AreaPosition, AreaSchedule } from './area-measurement.ts'
import { DocumentId } from './document-id.ts'
import { Description, Market, Phrase } from './keywords.ts'
import { MapsBusiness } from './local-business.ts'
import { LocalFigures, LocalSurface } from './local-results.ts'

// Every place of the local rankings at a glance, and the keywords of the chosen one.

const count = z.int().nonnegative()
const instant = z.int().positive()
// Every grid that can still be planned, and the places measured without one.
export const localOverviewPlaces = 200
export const localOverviewRows = 40
export const localOverviewCourse = 12

// A stored grid, or the fingerprint of a place that was only measured.
export const LocalPlaceKey = z.string().regex(/^[0-9a-f-]{32,36}$/)
const device = Market.shape.device
export const LocalOverviewQuery = z.strictObject({
  surface: LocalSurface,
  // The key of a place or its first eight characters, as an address carries them. Without one the
  // place of the document, or the first.
  place: z
    .string()
    .regex(/^[0-9a-f]{8}(?:[0-9a-f-]{24,28})?$/)
    .optional(),
  document: DocumentId.optional(),
  // Places measured with one device only show that one.
  device: device.optional(),
  page: z.int().min(1).max(500).default(1),
})
export type LocalOverviewQuery = z.input<typeof LocalOverviewQuery>

// The newest reading of every keyword, counted together.
export const LocalOverviewPlace = z.strictObject({
  key: LocalPlaceKey,
  market: Market.shape.market,
  language: Market.shape.language,
  location: Description,
  business: MapsBusiness.nullable(),
  center: AreaPosition,
  radiusM: z.int().positive(),
  depth: z.int().positive(),
  points: count,
  devices: AreaDeviceList,
  // The device all figures here belong to.
  device,
  keywords: count,
  measured: count,
  observedAt: instant.nullable(),
  figures: LocalFigures.nullable(),
  // Page one of the organic results or listed on Google Maps: how many points were won or lost since
  // the measurement before. Only grids that were measured twice in the same way.
  change: z.strictObject({ series: count.min(1), points: z.int() }).nullable(),
  // The share of these points on the last measured days.
  course: z
    .array(z.strictObject({ day: Day, share: z.number().min(0).max(1).nullable() }))
    .max(localOverviewCourse),
  // Only for people who manage the website.
  schedule: AreaSchedule.nullable(),
})
export type LocalOverviewPlace = z.infer<typeof LocalOverviewPlace>

const reading = z.strictObject({ checked: count.nullable(), rank: z.int().positive().nullable() })
export const LocalOverviewRow = z.strictObject({
  phrase: Phrase,
  // Part of the stored grid. The others were measured or imported some other way.
  planned: z.boolean(),
  // Null for everything until the first measurement.
  id: DocumentId.nullable(),
  observedAt: instant.nullable(),
  figures: LocalFigures.nullable(),
  // In the order of the grid.
  points: z.array(reading).max(225),
  // Against the measurement before, over the points measured both times.
  change: z
    .strictObject({
      id: DocumentId,
      observedAt: instant,
      // Average over the points with a position on both dates.
      matched: count,
      current: z.number().positive().nullable(),
      previous: z.number().positive().nullable(),
      // Points on page one or listed on Google Maps.
      points: z.int(),
    })
    .nullable(),
  // Who stands first at most points.
  leader: z
    .strictObject({ name: z.string().max(260).nullable(), own: z.boolean(), points: count })
    .nullable(),
  // The same grid on the last measured days.
  course: z
    .array(z.strictObject({ day: Day, average: z.number().positive().nullable() }))
    .max(localOverviewCourse),
})
export type LocalOverviewRow = z.infer<typeof LocalOverviewRow>

export const LocalOverview = z.strictObject({
  workspaceId: WorkspaceId,
  surface: LocalSurface,
  // Places beyond the limit are missing below.
  total: count,
  places: z.array(LocalOverviewPlace).max(localOverviewPlaces),
  // The place the rows belong to. Null without any.
  chosen: LocalPlaceKey.nullable(),
  // Keywords of the grid without a measurement come on top of the page.
  rows: z.strictObject({
    total: count,
    items: z.array(LocalOverviewRow).max(localOverviewRows + areaMaxKeywords),
  }),
})
export type LocalOverview = z.infer<typeof LocalOverview>
