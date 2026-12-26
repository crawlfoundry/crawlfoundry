import { z } from 'zod'
import { Cents, Revision, WorkspaceId } from './access.ts'
import { Description, Market, Phrase } from './keywords.ts'
import { PlaceCode } from './market-places.ts'
import { DecimalAmount } from './order-money.ts'
import { WebsiteDomain } from './settings.ts'

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)

// A listing is identified by its CID or its Place ID, never by its name.
// The largest one has 64 bits. This check also runs on text that is no number, so it
// compares digits: BigInt would throw and take a paid answer with it.
export const MapsCid = z
  .string()
  .regex(/^[1-9]\d{0,19}$/)
  .refine((value) => value.length < 20 || value <= '18446744073709551615')
export const MapsPlaceId = z.string().regex(/^[A-Za-z0-9_-]{10,255}$/)
const identity = { cid: MapsCid.nullable(), placeId: MapsPlaceId.nullable() }
export type MapsIdentity = { cid: string | null; placeId: string | null }
const identified = ({ cid, placeId }: MapsIdentity) => cid !== null || placeId !== null

// The CID decides. A Place ID can change, so it only counts when no listing of
// the result carries the CID. Returns -1 when the business is not listed.
export function findBusiness(places: readonly MapsIdentity[], { cid, placeId }: MapsIdentity) {
  const exact = cid === null ? -1 : places.findIndex((place) => place.cid === cid)
  if (exact >= 0 || placeId === null) return exact
  return places.findIndex((place) => place.placeId === placeId)
}

// Names a listing in an address or a list.
export const listingKey = ({ cid, placeId }: MapsIdentity) =>
  cid !== null ? 'c' + cid : placeId !== null ? 'p' + placeId : null

export const LocalBusinessId = z.uuid().toLowerCase().brand<'LocalBusiness'>()
export type LocalBusinessId = z.infer<typeof LocalBusinessId>
// The stored ID keeps a series together. Name, CID and Place ID may change.
export const MapsBusiness = z
  .strictObject({ id: LocalBusinessId, ...identity, name: line(120) })
  .refine(identified)
export type MapsBusiness = z.infer<typeof MapsBusiness>

const position = z.strictObject({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).lt(180),
})
// One listing of a Maps result. Unknown values stay null. A name of which
// nothing readable is left is unknown too, the listing keeps its rank.
export const MapsPlace = z.strictObject({
  ...identity,
  name: line(120).nullable(),
  address: line(160).nullable(),
  domain: WebsiteDomain.nullable(),
  category: line(80).nullable(),
  rating: z.number().min(0).max(5).nullable(),
  reviews: z.int().nonnegative().nullable(),
  position: position.nullable(),
})
export type MapsPlace = z.infer<typeof MapsPlace>

export const localBusinessLimit = 100

const details = {
  ...identity,
  name: line(120),
  address: line(160).nullable(),
  position: position.nullable(),
}
export const LocalBusiness = z
  .strictObject({
    id: LocalBusinessId,
    version: Revision,
    ...details,
    // An unfinished schedule measures this listing, so it cannot be removed.
    tracked: z.boolean(),
    updatedAt: z.int().positive(),
  })
  .refine(identified)
export type LocalBusiness = z.infer<typeof LocalBusiness>

// Saving an already known identity updates its details and never adds a copy.
export const LocalBusinessCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), ...details }).refine(identified),
  z.strictObject({ action: z.literal('remove'), id: LocalBusinessId, version: Revision }),
])
export type LocalBusinessCommand = z.infer<typeof LocalBusinessCommand>

// The last run of a schedule. A refusal before the first run is reported the
// same way, with the reason of the schedule. usd is the exact amount of the own
// supplier account and absent for customers of a hosted account.
export const AreaRunReport = z.strictObject({
  scheduleId: z.uuid(),
  state: z.enum(['waiting', 'running', 'ready', 'partial', 'failed', 'unresolved', 'refused']),
  reason: z.enum(['permission', 'rates', 'budget', 'selection']).nullable(),
  at: z.int().positive().nullable(),
  chargedCents: Cents.nullable(),
  chargedUsd: DecimalAmount.nullable().optional(),
})
export type AreaRunReport = z.infer<typeof AreaRunReport>

// A finished search only proposes listings. Nothing is saved without a choice.
export const BusinessSearch = z.strictObject({
  run: AreaRunReport,
  phrase: Phrase,
  place: Description,
  // With phrase, market and language this tells whether two searches are the same.
  placeCode: PlaceCode,
  market: Market.shape.market,
  language: Market.shape.language,
  createdAt: z.int().positive(),
  places: z.array(MapsPlace).max(20),
})
export type BusinessSearch = z.infer<typeof BusinessSearch>
export const LocalBusinessPage = z.strictObject({
  workspaceId: WorkspaceId,
  items: z.array(LocalBusiness).max(localBusinessLimit),
  searches: z.array(BusinessSearch).max(5),
})
export type LocalBusinessPage = z.infer<typeof LocalBusinessPage>

// Reads a CID, a Place ID or a long Google Maps address without any request.
// The feature ID "0x…:0x…" carries the CID as its second hexadecimal number.
// A link that names several listings, such as a route, identifies none of them.
export function readMapsReference(raw: string): MapsIdentity | null {
  const text = raw.trim()
  const found = (cid: string | null, placeId: string | null) => {
    const value = {
      cid: MapsCid.safeParse(cid).data ?? null,
      placeId: MapsPlaceId.safeParse(placeId).data ?? null,
    }
    return identified(value) ? value : null
  }
  if (/^\d+$/.test(text)) return found(text, null)
  if (/^(?:ChIJ|GhIJ)[\w-]+$/.test(text)) return found(null, text)
  const url = URL.parse(text)
  if (
    !url ||
    url.protocol !== 'https:' ||
    !/^(?:www\.|maps\.)?google\.(?:[a-z]{2,3}|com?\.[a-z]{2})$/.test(url.hostname)
  )
    return null
  // The identifiers are plain ASCII. A name in another encoding stays as it is.
  const place = url.pathname.replace(/%[0-7][0-9a-f]/gi, (code) => decodeURIComponent(code))
  const cids = new Set(
    Array.from(place.matchAll(/!1s0x[0-9a-f]{1,16}:0x([0-9a-f]{1,16})/gi), (m) =>
      BigInt('0x' + m[1]).toString(),
    ),
  )
  const ids = new Set(Array.from(place.matchAll(/!19s([\w-]{10,255})/g), (m) => m[1] ?? ''))
  if (cids.size > 1 || ids.size > 1) return null
  const query = url.searchParams
  const named = /^place_id:([\w-]+)$/.exec(query.get('q') ?? '')?.[1]
  return found(
    [...cids][0] ?? query.get('cid'),
    [...ids][0] ?? query.get('query_place_id') ?? named ?? null,
  )
}

// A long Google Maps address also names the place and its position. Both only fill
// the form, the identity comes from readMapsReference.
export function readMapsDetails(raw: string) {
  const path = URL.parse(raw.trim())?.pathname ?? ''
  const positions = Array.from(path.matchAll(/!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/g))
  const only = positions.length === 1 ? positions[0] : undefined
  const lat = Number(only?.[1])
  const lon = Number(only?.[2])
  const position = only && Math.abs(lat) <= 90 && lon >= -180 && lon < 180 ? { lat, lon } : null
  const label = /\/maps\/place\/([^/@]+)/.exec(path)?.[1]?.replaceAll('+', ' ')
  let name = ''
  try {
    name = label ? decodeURIComponent(label) : ''
  } catch {
    // A damaged address still identifies the place. The person types its name.
  }
  return { name: name.replace(/\s+/gu, ' ').trim().slice(0, 120), position }
}
