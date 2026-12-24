import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { reasonEnum } from './errors.ts'
import { Preferences } from './settings.ts'

// Whether the service runs that buys data and starts due schedules.
export const MarketServiceState = z.enum(['ready', 'stopped', 'missing'])
export type MarketServiceState = z.infer<typeof MarketServiceState>

// The towns the supplier knows, per country and service. volume: local search
// volume. results: rankings and Maps. The list is loaded once per installation.
export const PlaceService = z.enum(['volume', 'results'])
export type PlaceService = z.infer<typeof PlaceService>
export const placeLimit = 20

// Why the last attempt loaded no list (data.market_place_load.reason).
export const placeFailureFamily = {
  unavailable: 'transient',
  incomplete: 'transient',
  account: 'operator',
} as const
export const PlaceFailure = reasonEnum(placeFailureFamily)
export type PlaceFailure = z.infer<typeof PlaceFailure>

export const PlaceQuery = z.strictObject({
  market: Preferences.shape.market,
  for: PlaceService,
  q: z
    .string()
    .trim()
    .max(100)
    .regex(/^[^\p{Cc}\p{Cs}]*$/u)
    .optional(),
})
export type PlaceQuery = z.infer<typeof PlaceQuery>
export const RequestPlaces = z.strictObject({ market: Preferences.shape.market })
export type RequestPlaces = z.infer<typeof RequestPlaces>

export const PlaceCode = z.int().positive().max(2147483647)
export const Place = z.strictObject({
  code: PlaceCode,
  // Exactly as the supplier writes it. Requests by name send this text.
  name: z.string().min(1).max(200),
  // The town alone and a German name where it differs, such as München.
  town: z.string().min(1).max(200),
  labelDe: z.string().min(1).max(120).nullable(),
  region: z.string().min(1).max(200).nullable(),
  // The supplier's type, such as City or County. Names repeat across types.
  kind: z.string().min(1).max(60),
})
export type Place = z.infer<typeof Place>

const instant = z.int().positive()
export const PlaceList = z
  .strictObject({
    state: z.enum(['none', 'requested', 'ready', 'failed']),
    reason: PlaceFailure.nullable(),
    // An older list stays usable while a new one loads or after a failure.
    usable: z.boolean(),
    edition: z.iso.date().nullable(),
    // The earliest time another request has an effect. null: at once.
    retryAt: instant.nullable(),
  })
  .refine((list) => (list.state === 'failed') === (list.reason !== null))
export type PlaceList = z.infer<typeof PlaceList>
// Why nobody can load a list here right now. connect: Crawl Foundry supplies the data
// and passes on no copy. account: no usable supplier account. permission: no edit level.
export const PlaceBlock = z.enum(['connect', 'account', 'permission'])
export type PlaceBlock = z.infer<typeof PlaceBlock>
export const PlacePage = z
  .strictObject({
    workspaceId: WorkspaceId,
    market: Preferences.shape.market,
    // Absent where purchases run in the same process.
    service: MarketServiceState.optional(),
    // Loading needs the edit level and an own supplier account.
    canLoad: z.boolean(),
    blocked: PlaceBlock.nullable(),
    lists: z.strictObject({ volume: PlaceList, results: PlaceList }),
    places: z.array(Place).max(placeLimit),
  })
  .refine((page) => page.canLoad === (page.blocked === null))
export type PlacePage = z.infer<typeof PlacePage>

// One delivery loads the named lists of one country.
export const PlaceJob = z.strictObject({
  v: z.literal(1),
  market: Preferences.shape.market,
  services: z.array(PlaceService).min(1).max(2),
})
export type PlaceJob = z.infer<typeof PlaceJob>
export const PlaceRow = z.strictObject({
  code: PlaceCode,
  parent: PlaceCode.nullable(),
  name: Place.shape.name,
  kind: Place.shape.kind,
  label: Place.shape.labelDe,
})
export type PlaceRow = z.infer<typeof PlaceRow>
