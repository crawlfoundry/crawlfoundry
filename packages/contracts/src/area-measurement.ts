import { z } from 'zod'
import { Description, Market, Phrase, PublicPage } from './keywords.ts'
import { belongsTo, sameMarket } from './market-snapshots.ts'
import { WebsiteDomain } from './settings.ts'

export const areaBytes = 1_000_000
const pointLimit = 225
const depth = z.int().min(1).max(100)
const coordinate = z.strictObject({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).lt(180),
})
type Coordinate = z.infer<typeof coordinate>
export const coordinateKey = (p: Coordinate) => p.lat + ',' + p.lon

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
  const metres = 6_371_008.8 * Math.atan2(length, dot)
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
  center: coordinate,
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
const point = coordinate.extend({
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
const reading = coordinate.extend({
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
