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
export const measuredPlace = (place: MapsPlace): MapsPlace =>
  place.reviews === 0 && place.rating !== null ? { ...place, rating: null } : place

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

export const MapsResolution = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('identity'),
      ...identity,
      name: z.string().max(120),
      position: position.nullable(),
    })
    .refine(identified),
  z.strictObject({
    kind: z.literal('search'),
    name: line(120),
    place: line(160).nullable(),
    position: position.nullable(),
  }),
])
export type MapsResolution = z.infer<typeof MapsResolution>

// Only exact Google domains, including the country-specific Maps sites.
const googleDomains = new Set(
  `com ad ae com.af com.ag com.ai al am co.ao com.ar as com.au at az ba com.bd com.bh be bf bg
  com.bn com.bo com.br bs bt co.bw by com.bz ca cd cf cg ch ci co.ck cl cm cn com.co co.cr com.cu
  cv com.cy cz de dj dk dm com.do dz com.ec ee com.eg es com.et fi com.fj fm fr ga ge gg com.gh
  com.gi gl gm gr com.gt gy com.hk hn hr ht hu co.id ie co.il im co.in iq is it je com.jm jo co.jp
  co.ke com.kh ki kg co.kr com.kw kz la com.lb li lk co.ls lt lu lv com.ly co.ma md me mg mk ml
  com.mm mn com.mt mu mv mw com.mx com.my co.mz com.na com.ng com.ni ne nl no com.np nr nu co.nz
  com.om com.pa com.pe com.pg com.ph com.pk pl pn com.pr ps pt com.py com.qa ro ru rw com.sa
  com.sb sc se com.sg sh si sk com.sl sn so sm sr st com.sv td tg co.th com.tj tk tl tm tn to
  com.tr tt com.tw co.tz com.ua co.ug co.uk com.uy co.uz com.vc co.ve vg co.vi com.vn vu ws rs
  co.za co.zm co.zw cat`.split(/\s+/),
)

export function googleMapsUrl(url: URL) {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
  const domain = /^(?:www\.|maps\.)?google\.(.+)$/.exec(url.hostname)?.[1]
  return (
    !!domain &&
    googleDomains.has(domain) &&
    (url.pathname === '/' || /^\/(?:maps|search|localservices|local)(?:\/|$)/.test(url.pathname))
  )
}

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
  if (/^(?:ChIJ|GhIJ|EhI|ElI)[\w-]+$/.test(text)) return found(null, text)
  if (text.startsWith('place_id:')) return found(null, text.slice(9))
  const url = URL.parse(text)
  if (!url || !googleMapsUrl(url)) return null
  // The identifiers are plain ASCII. A name in another encoding stays as it is.
  const place = url.pathname.replace(/%[0-7][0-9a-f]/gi, (code) => decodeURIComponent(code))
  const cids = new Set(
    Array.from(place.matchAll(/!1s0x[0-9a-f]{1,16}:0x([0-9a-f]{1,16})/gi), (m) =>
      BigInt('0x' + m[1]).toString(),
    ),
  )
  const ids = new Set(Array.from(place.matchAll(/!19s([\w-]{10,255})/g), (m) => m[1] ?? ''))
  for (const match of place.matchAll(/!1s((?:ChIJ|GhIJ)[\w-]{6,251})/g)) ids.add(match[1] ?? '')
  for (const [key, value] of url.searchParams) {
    if (key === 'cid' || key === 'ludocid') cids.add(value)
    if (key === 'query_place_id' || key === 'place_id') ids.add(value)
    if ((key === 'q' || key === 'query') && value.startsWith('place_id:')) ids.add(value.slice(9))
  }
  if (cids.size > 1 || ids.size > 1) return null
  return found([...cids][0] ?? null, [...ids][0] ?? null)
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
  const label = /\/maps\/(?:place|search)\/([^/@]+)/.exec(path)?.[1]?.replaceAll('+', ' ')
  let name = ''
  try {
    name = label ? decodeURIComponent(label) : ''
  } catch {
    // A damaged address still identifies the place. The person types its name.
  }
  return { name: name.replace(/\s+/gu, ' ').trim().slice(0, 120), position }
}
