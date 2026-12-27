import { z } from 'zod'
import { Cents, Revision, WorkspaceId } from './access.ts'
import { KeywordAvailability, KeywordQuote } from './keyword-orders.ts'
import { Description, Market, Phrase, PublicPage, normalize } from './keywords.ts'
import { MapsBusiness } from './local-business.ts'
import { MarketServiceState, PlaceCode } from './market-places.ts'
import { belongsTo, sameMarket } from './market-snapshots.ts'
import { DecimalAmount } from './order-money.ts'
import { Cadence, campaignBudget } from './rank-campaigns.ts'
import { WebsiteDomain } from './settings.ts'

export const areaBytes = 1_000_000
// Only public, browser-restricted configuration. Never include a server key or signing secret.
export const MapProfile = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('off') }),
  z.strictObject({ provider: z.literal('openfreemap') }),
  z.strictObject({
    provider: z.literal('google'),
    browserKey: z.string().regex(/^AIza[\w-]{35}$/),
    maximumUsd: z
      .string()
      .regex(/^(?:0|[1-9]\d{0,2})(?:\.\d{1,8})?$/)
      .refine((v) => Number(v) > 0),
  }),
])
export type MapProfile = z.infer<typeof MapProfile>
const pointLimit = 225
export const areaMinRadiusM = 500
export const areaMaxRadiusM = 100_000
export const areaMaxKeywords = 20
export const areaMaxLat = 80
export const areaCompetitorLimit = 20
export const areaMaxRuns = 366
export const areaGridSizes = ['ring9', '3x3', '5x5', '7x7', '9x9', '11x11', '13x13', '15x15'] as const
export const AreaGridSize = z.enum(areaGridSizes)
export type AreaGridSize = z.infer<typeof AreaGridSize>

const earthRadiusM = 6_371_008.8
const depth = z.int().min(1).max(100)
export const AreaPosition = z.strictObject({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).lt(180),
})
export type Coordinate = z.infer<typeof AreaPosition>
export const coordinateKey = (p: Coordinate) => p.lat + ',' + p.lon

const roundCoord = (value: number) => Math.round(value * 1e6) / 1e6

export function normalizeLon(lon: number) {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180
  return wrapped === 180 ? -180 : roundCoord(wrapped)
}

export function gridPointCount(grid: AreaGridSize | 'point'): number {
  if (grid === 'point') return 1
  if (grid === 'ring9') return 9
  const side = Number(grid.split('x')[0])
  return side * side
}

// Inverse azimuthal equidistant projection matching projectPoint on the same sphere.
export function offsetCoordinate(center: Coordinate, eastM: number, northM: number): Coordinate {
  const distance = Math.hypot(eastM, northM)
  if (distance === 0) return { lat: roundCoord(center.lat), lon: normalizeLon(center.lon) }
  const rad = Math.PI / 180
  const lat1 = center.lat * rad
  const lon1 = center.lon * rad
  const c = distance / earthRadiusM
  const sinC = Math.sin(c)
  const cosC = Math.cos(c)
  const cosLat1 = Math.cos(lat1)
  const sinLat1 = Math.sin(lat1)
  const sinLat2 = Math.max(-1, Math.min(1, cosC * sinLat1 + (northM / distance) * sinC * cosLat1))
  const lat2 = Math.asin(sinLat2)
  const lon2 = lon1 + Math.atan2(eastM * sinC, distance * cosLat1 * cosC - northM * sinC * sinLat1)
  return { lat: roundCoord(lat2 / rad), lon: normalizeLon(lon2 / rad) }
}

// Generates deterministic grid points strictly within radiusM so SQL triggers and exports agree.
export function buildAreaPoints(center: Coordinate, radiusM: number, grid: AreaGridSize): Coordinate[] {
  const safeRadius = radiusM * 0.999
  if (grid === 'ring9') {
    const pts: Coordinate[] = [{ lat: roundCoord(center.lat), lon: normalizeLon(center.lon) }]
    for (let i = 0; i < 8; i++) {
      const bearing = (i * Math.PI) / 4
      pts.push(offsetCoordinate(center, safeRadius * Math.sin(bearing), safeRadius * Math.cos(bearing)))
    }
    return pts
  }
  const side = Number(grid.split('x')[0])
  const half = safeRadius / Math.SQRT2
  const step = (2 * half) / (side - 1)
  const pts: Coordinate[] = []
  for (let row = 0; row < side; row++) {
    const north = half - row * step
    for (let col = 0; col < side; col++) {
      const east = -half + col * step
      pts.push(offsetCoordinate(center, east, north))
    }
  }
  return pts
}

// Spherical azimuthal equidistant projection. The radius is a distance in
// metres from the imported centre, including across the antimeridian.
export function projectPoint(center: Coordinate, point: Coordinate) {
  const rad = Math.PI / 180
  const a = center.lat * rad
  const b = point.lat * rad
  const delta = (point.lon - center.lon) * rad
  const east = Math.cos(b) * Math.sin(delta)
  const north = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(delta)
  const dot = Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos(delta)
  const length = Math.hypot(north, east)
  const metres = earthRadiusM * Math.atan2(length, dot)
  const factor = length ? metres / length : 0
  return { east: east * factor, north: north * factor, metres }
}

const header = z.strictObject({
  domain: WebsiteDomain,
  rivals: z.array(WebsiteDomain).max(4),
  phrase: Phrase,
  market: Market.extend({ location: Description }),
  observedAt: z.int().min(631152000000).max(253402300799999),
  source: Description,
  sourceVersion: Description,
  center: AreaPosition,
  radiusM: z.int().min(1).max(100_000),
  depth,
})
type Header = z.infer<typeof header>
function validArea({ center, radiusM, domain, rivals, points }: Header & { points: Coordinate[] }) {
  const domains = [domain, ...rivals]
  return (
    domains.every((host, i) => domains.every((other, j) => i === j || !belongsTo(host, other))) &&
    new Set(points.map(coordinateKey)).size === points.length &&
    [center, ...points].every((p) => Math.abs(p.lat) < 90 || p.lon === 0) &&
    points.every((p) => projectPoint(center, p).metres <= radiusM)
  )
}

// Position is the one-based offset in a contiguous list. A sparse hit list
// cannot prove that a domain was absent. null keeps a failed point on the map.
const url = PublicPage.transform((value) => new URL(value).href).pipe(PublicPage)
const point = AreaPosition.extend({
  urls: z.array(url).min(1).max(100).nullable(),
})
export const AreaMeasurement = header
  .extend({
    kind: z.literal('areaMeasurement'),
    points: z.array(point).min(1).max(pointLimit),
  })
  .refine(validArea)
  .refine((body) =>
    body.points.every(
      ({ urls }) => !urls || (urls.length <= body.depth && new Set(urls).size === urls.length),
    ),
  )
  .refine((body) => new TextEncoder().encode(JSON.stringify(body)).length <= areaBytes)
export type AreaMeasurement = z.infer<typeof AreaMeasurement>

// The catalogue carries measured depth and each domain's best rank, never
// the URLs. Only opening the original document retrieves the evidence.
const reading = AreaPosition.extend({
  checked: z.int().min(0).max(100),
  ranks: z.array(depth.nullable()).min(1).max(5),
})
export const AreaInfo = header
  .extend({ points: z.array(reading).min(1).max(pointLimit) })
  .refine(validArea)
  .refine(({ depth, rivals, points }) =>
    points.every(
      ({ checked, ranks }) =>
        checked <= depth &&
        ranks.length === rivals.length + 1 &&
        ranks.every(
          (rank, index) => rank === null || (rank <= checked && ranks.indexOf(rank) === index),
        ),
    ),
  )
export type AreaInfo = z.infer<typeof AreaInfo>
const catalogueFields = z.object(header.shape)
export function areaInfo(body: AreaMeasurement): AreaInfo {
  const meta = catalogueFields.parse(body)
  const domains = [meta.domain, ...meta.rivals]
  return {
    ...meta,
    points: body.points.map(({ lat, lon, urls }) => {
      const hosts = urls?.map((address) => new URL(address).hostname) ?? []
      const ranks = domains.map(
        (domain) => hosts.findIndex((host) => belongsTo(host, domain)) + 1 || null,
      )
      return { lat, lon, checked: hosts.length, ranks }
    }),
  }
}

export function sameAreaScope(a: Header, b: Header) {
  return (
    a.domain === b.domain &&
    sameMarket(a.market, b.market) &&
    a.phrase === b.phrase &&
    a.source === b.source &&
    a.sourceVersion === b.sourceVersion &&
    a.depth === b.depth &&
    coordinateKey(a.center) === coordinateKey(b.center) &&
    a.radiusM === b.radiusM
  )
}

const instant = z.int().positive()
const runCount = z.int().min(1).max(areaMaxRuns)
export const AreaScheduleId = z.uuid().toLowerCase().brand<'AreaSchedule'>()
export type AreaScheduleId = z.infer<typeof AreaScheduleId>

export const AreaCenter = AreaPosition.extend({
  lat: z.number().min(-areaMaxLat).max(areaMaxLat),
})
export type AreaCenter = z.infer<typeof AreaCenter>

export const AreaLocationQuery = z.strictObject({ q: z.string().trim().min(1).max(280) })
export const AreaLocation = z.strictObject({
  source: z.enum(['profile', 'measurement', 'coordinates', 'geonames']),
  suggestion: z.boolean(),
  name: z.string().min(1).max(280),
  address: z.string().max(160).nullable(),
  region: z.string().max(200).nullable(),
  district: z.string().max(200).nullable(),
  country: z.string().max(200).nullable(),
  postalCode: z.string().max(12).nullable(),
  center: AreaCenter,
})
export type AreaLocation = z.infer<typeof AreaLocation>
export const placeAttribution = {
  de: 'Orte: GeoNames, CC BY 4.0',
  en: 'Places: GeoNames, CC BY 4.0',
  url: 'https://www.geonames.org/',
  license: 'https://creativecommons.org/licenses/by/4.0/',
} as const
export const AreaLocations = z.strictObject({
  items: z.array(AreaLocation).max(20),
  reason: z.enum(['nothing_found', 'unavailable']).nullable(),
  attribution: z.strictObject({
    de: z.literal(placeAttribution.de),
    en: z.literal(placeAttribution.en),
    url: z.literal(placeAttribution.url),
    license: z.literal(placeAttribution.license),
  }),
})
export type AreaLocations = z.infer<typeof AreaLocations>

export const AreaDeviceList = z
  .array(Market.shape.device)
  .min(1)
  .max(2)
  .refine((devices) => new Set(devices).size === devices.length)
export type AreaDeviceList = z.infer<typeof AreaDeviceList>

export const AreaKeywordList = z
  .array(Phrase)
  .min(1)
  .max(areaMaxKeywords)
  .refine((keywords) => new Set(keywords.map(normalize)).size === keywords.length)
export type AreaKeywordList = z.infer<typeof AreaKeywordList>

export const AreaDepth = z.literal([10, 20, 30, 100])
export type AreaDepth = z.infer<typeof AreaDepth>

// A Maps query costs the same up to 100 listings. Twenty keep the evidence small.
export const mapsDepth = 20
const measuredMarket = {
  market: Market.shape.market,
  language: Market.shape.language,
  engine: z.literal('google'),
}
export const AreaGridConfig = z
  .strictObject({
    location: Description.refine((value) => value.length >= 2),
    ...measuredMarket,
    center: AreaCenter,
    radiusM: z.int().min(areaMinRadiusM).max(areaMaxRadiusM),
    grid: AreaGridSize,
    keywords: AreaKeywordList,
    devices: AreaDeviceList,
    depth: AreaDepth,
    // Without a surface the schedule measures organic results.
    surface: z.literal('maps').optional(),
    business: MapsBusiness.optional(),
  })
  .refine(
    ({ surface, business, depth }) =>
      (surface === 'maps') === (business !== undefined) && (surface !== 'maps' || depth === mapsDepth),
  )
  .refine(
    (config) =>
      buildAreaPoints(config.center, config.radiusM, config.grid).length === gridPointCount(config.grid),
  )
export type AreaGridConfig = z.infer<typeof AreaGridConfig>

// Finds a listing by name in one town. Town names repeat, so only the code of
// data.market_place decides. The name is for display. There is no centre,
// radius or zoom, and the search runs exactly once.
export const BusinessSearchConfig = z.strictObject({
  surface: z.literal('maps'),
  grid: z.literal('point'),
  place: z.strictObject({ code: PlaceCode, name: Description }),
  ...measuredMarket,
  keywords: z.array(Phrase).length(1),
  devices: z.array(z.literal('mobile')).length(1),
  depth: z.literal(mapsDepth),
})
export type BusinessSearchConfig = z.infer<typeof BusinessSearchConfig>
export const AreaConfig = z.union([AreaGridConfig, BusinessSearchConfig])
export type AreaConfig = z.infer<typeof AreaConfig>
export const isBusinessSearch = (config: AreaConfig): config is BusinessSearchConfig =>
  config.grid === 'point'

export function areaCheckUnits(config: Pick<AreaConfig, 'grid' | 'keywords' | 'devices'>) {
  return gridPointCount(config.grid) * config.keywords.length * config.devices.length
}

export function areaScheduleBudget(
  terms: { maximumCents: Cents; externalUsd: z.infer<typeof DecimalAmount> | null },
  runs: number,
) {
  return campaignBudget(terms, runs)
}

const scheduleTarget = z.strictObject({ id: AreaScheduleId, version: Revision })
const offerId = z.uuid().toLowerCase().optional()
const plannedOnce = (value: { config: AreaConfig; maximumRuns: number }) =>
  !isBusinessSearch(value.config) || value.maximumRuns === 1
const gridPoints = z.int().min(9).max(pointLimit)
const gridUnits = z
  .int()
  .min(9)
  .max(pointLimit * areaMaxKeywords * 2)
const one = z.literal(1)
export const AreaQuoteRequest = z
  .strictObject({
    config: AreaConfig,
    cadence: Cadence,
    maximumRuns: runCount,
    capPerRunCents: Cents.nullable().optional(),
    capTotalCents: Cents.nullable().optional(),
    firstAt: instant.nullable().optional(),
    resume: scheduleTarget.optional(),
  })
  .refine(plannedOnce)
export type AreaQuoteRequest = z.infer<typeof AreaQuoteRequest>

export const AreaQuote = z.strictObject({
  workspaceId: WorkspaceId,
  offerId,
  pointsCount: z.union([one, gridPoints]),
  unitCount: z.union([one, gridUnits]),
  cadence: Cadence,
  maximumRuns: runCount,
  priced: z.boolean(),
  reason: z.enum(['rates', 'budget', 'balance']).nullable(),
  priceVersion: z.int().positive().nullable(),
  maximumCents: Cents.nullable(),
  totalCents: Cents.nullable(),
  externalUsd: DecimalAmount.nullable(),
  totalExternalUsd: DecimalAmount.nullable(),
  channel: KeywordQuote.shape.channel.nullable(),
  simulated: z.boolean().nullable(),
  validUntil: instant.nullable(),
  breakdown: KeywordQuote.shape.breakdown.nullable(),
  availability: KeywordAvailability.nullable(),
  // When a run accepted now starts, null for right away, and whether its day is likely
  // too short. Never says how busy the installation is.
  start: z
    .strictObject({ startsAt: instant.nullable(), tight: z.boolean(), batches: z.int().positive() })
    .optional(),
})
export type AreaQuote = z.infer<typeof AreaQuote>

const scheduleConsent = {
  offerId,
  maximumRuns: runCount,
  priceVersion: z.int().positive(),
  maximumCents: Cents,
  totalCents: Cents,
  externalUsd: DecimalAmount.nullable(),
  totalExternalUsd: DecimalAmount.nullable(),
  confirmed: z.literal(true),
}

export const SaveAreaSchedule = z
  .strictObject({
    action: z.literal('save'),
    id: AreaScheduleId.optional(),
    version: Revision.optional(),
    config: AreaConfig,
    cadence: Cadence,
    maximumRuns: runCount,
    firstAt: instant.nullable(),
    capPerRunCents: Cents.nullable(),
    capTotalCents: Cents.nullable(),
  })
  .refine(plannedOnce)
  .refine(
    (v) =>
      (v.id === undefined) === (v.version === undefined) &&
      (v.capPerRunCents === null || v.capTotalCents === null || v.capTotalCents >= v.capPerRunCents),
  )
export type SaveAreaSchedule = z.infer<typeof SaveAreaSchedule>

export const AreaScheduleCommand = z.discriminatedUnion('action', [
  SaveAreaSchedule,
  scheduleTarget.extend({
    action: z.literal('activate'),
    firstAt: instant.nullable(),
    ...scheduleConsent,
  }),
  scheduleTarget.extend({
    action: z.literal('resume'),
    resumeAt: instant,
    ...scheduleConsent,
  }),
  scheduleTarget.extend({ action: z.enum(['pause', 'end', 'delete']) }),
])
export type AreaScheduleCommand = z.infer<typeof AreaScheduleCommand>

// The browser must distinguish an explicit choice from a prefilled form.
const confirmation = { centerConfirmed: z.literal(true).optional() }
const selected = (value: { config: AreaConfig; centerConfirmed?: true | undefined }) =>
  isBusinessSearch(value.config) || value.centerConfirmed === true

function withoutConfirmation<T extends { centerConfirmed?: true | undefined }>(value: T) {
  const { centerConfirmed, ...input } = value
  void centerConfirmed
  return input
}

export const AreaPreviewInput = AreaQuoteRequest.safeExtend(confirmation)
  .refine((value) => !!value.resume || selected(value))
  .transform(withoutConfirmation)
export const AreaChangeInput = z.union([
  SaveAreaSchedule.safeExtend(confirmation).refine(selected).transform(withoutConfirmation),
  AreaScheduleCommand.refine((value) => value.action !== 'save'),
])

export type AreaPreviewInput = AreaQuoteRequest & { centerConfirmed?: true }
export type AreaChangeInput = AreaScheduleCommand & { centerConfirmed?: true }

export const AreaScheduleState = z.enum(['draft', 'active', 'paused', 'blocked', 'ended', 'complete'])
export type AreaScheduleState = z.infer<typeof AreaScheduleState>

export const AreaSchedule = scheduleTarget.extend({
  workspaceId: WorkspaceId,
  config: AreaGridConfig,
  pointsCount: gridPoints,
  unitsPerRun: gridUnits,
  cadence: Cadence,
  maximumRuns: runCount,
  admitted: z.int().min(0).max(areaMaxRuns),
  firstAt: instant.nullable(),
  nextAt: instant.nullable(),
  resumeAt: instant.nullable(),
  state: AreaScheduleState,
  reason: z.enum(['permission', 'rates', 'budget', 'selection']).nullable(),
  capPerRunCents: Cents.nullable(),
  capTotalCents: Cents.nullable(),
  quotedPerRunCents: Cents.nullable(),
  quotedTotalCents: Cents.nullable(),
  quotedExternalUsd: DecimalAmount.nullable(),
  quotedTotalExternalUsd: DecimalAmount.nullable(),
  priceVersion: z.int().positive().nullable(),
  validUntil: instant.nullable(),
  channel: KeywordQuote.shape.channel.nullable(),
  simulated: z.boolean().nullable(),
  // The open run. Once nothing new goes out, `until` is when it ends at the latest.
  running: z.strictObject({ collecting: z.boolean(), until: instant.nullable() }).nullable(),
  canResume: z.boolean(),
  canEdit: z.boolean(),
  createdAt: instant,
  updatedAt: instant,
})
export type AreaSchedule = z.infer<typeof AreaSchedule>
// A search uses the same consent and run. The list of schedules never shows it.
export const BusinessSearchSchedule = AreaSchedule.extend({
  config: BusinessSearchConfig,
  pointsCount: one,
  unitsPerRun: one,
  maximumRuns: one,
})
export type BusinessSearchSchedule = z.infer<typeof BusinessSearchSchedule>
export const AnyAreaSchedule = z.union([AreaSchedule, BusinessSearchSchedule])
export type AnyAreaSchedule = z.infer<typeof AnyAreaSchedule>

export const AreaSchedulePage = z.strictObject({
  workspaceId: WorkspaceId,
  items: z.array(AreaSchedule).max(30),
  total: z.int().nonnegative(),
  // Whether anything runs that starts due schedules. Absent where nobody asks.
  service: MarketServiceState.optional(),
})
export type AreaSchedulePage = z.infer<typeof AreaSchedulePage>

export const AreaScheduleResult = z.strictObject({
  removed: z.boolean(),
  item: AnyAreaSchedule.nullable(),
})
export type AreaScheduleResult = z.infer<typeof AreaScheduleResult>
