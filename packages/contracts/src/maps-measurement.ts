import { z } from 'zod'
import {
  AreaGridSize,
  AreaPosition,
  areaBytes,
  areaMaxRadiusM,
  buildAreaPoints,
  coordinateKey,
  gridPointCount,
  mapsDepth,
  projectPoint,
  type AreaGridConfig,
  type Coordinate,
} from './area-measurement.ts'
import { Description, Market, Phrase } from './keywords.ts'
import { MapsBusiness, MapsPlace, findBusiness } from './local-business.ts'
import { sameMarket } from './market-snapshots.ts'
import { WebsiteDomain } from './settings.ts'

// Google draws 256 px tiles. At zoom z one tile spans 40075·cos(lat)/2^z km.
const equatorKm = 40_075
// Share of a tile from the centre of the view to its nearer edge. A phone in
// portrait is about 1.5 tiles wide, so its width is the limit. On a desktop the
// height is the limit: about 2.5 tiles beside the result list. Both are
// conservative estimates, because the supplier does not document its viewport.
const halfView = { mobile: 0.75, desktop: 1.25 } as const
// The business may stand a little off the centre of the grid.
const margin = 1.25
const kmPerDegree = 111.2

// Maps lists only what the visible section shows. Every point of a grid uses the
// same zoom, wide enough that the centre of the grid is still visible from its
// outermost points. Otherwise the business would look missing at the edge, and
// ranks of one grid would not be comparable. The needed reach comes from the
// points themselves: a square ends at radius/√2 per axis, a ring at the radius.

// The rule follows localGridZoom of OpenSEO (docs/licenses/openseo.txt), extended
// by the grid shape, the desktop view and the outermost latitude.
export function mapsZoom(
  { center, radiusM, grid }: Pick<AreaGridConfig, 'center' | 'radiusM' | 'grid'>,
  device: Market['device'],
) {
  const reachKm =
    Math.max(
      ...buildAreaPoints(center, radiusM, grid).map((point) => {
        const { east, north } = projectPoint(center, point)
        return Math.max(Math.abs(east), Math.abs(north))
      }),
    ) / 1000
  // Tiles cover less ground towards the poles. The outermost point decides.
  const latitude = Math.abs(center.lat) + reachKm / kmPerDegree
  const worldKm = equatorKm * Math.cos((latitude * Math.PI) / 180)
  const zoom = Math.floor(Math.log2((halfView[device] * worldKm) / (margin * reachKm)))
  // The supplier accepts 3 to 21.
  return Math.min(21, Math.max(3, zoom))
}

const header = z.strictObject({
  domain: WebsiteDomain,
  business: MapsBusiness,
  phrase: Phrase,
  market: Market.extend({ location: Description }),
  observedAt: z.int().min(631152000000).max(253402300799999),
  source: Description,
  sourceVersion: Description,
  center: AreaPosition,
  radiusM: z.int().min(1).max(areaMaxRadiusM),
  grid: AreaGridSize,
  depth: z.literal(mapsDepth),
  zoom: z.int().min(3).max(21),
})
type Header = z.infer<typeof header>
const validGrid = ({ center, radiusM, grid, points }: Header & { points: Coordinate[] }) =>
  points.length === gridPointCount(grid) &&
  new Set(points.map(coordinateKey)).size === points.length &&
  points.every((point) => projectPoint(center, point).metres <= radiusM)

const rank = z.int().min(1).max(mapsDepth).nullable()
const checked = z.int().min(0).max(mapsDepth)
// checked is the number of listings delivered at this point. Only it proves that
// a business was absent, so a failed point has no result at all. places refers
// to the shared list in the order of the result and may end early.
const point = AreaPosition.extend({
  result: z
    .strictObject({ checked, rank, places: z.array(z.int().nonnegative()).max(mapsDepth) })
    .refine((r) => r.places.length <= r.checked && (r.rank === null || r.rank <= r.checked))
    .nullable(),
})
export const MapsMeasurement = header
  .extend({
    kind: z.literal('mapsMeasurement'),
    places: z.array(MapsPlace).max(4500),
    points: z.array(point).min(9).max(225),
  })
  .refine(validGrid)
  .refine(({ business, places, points }) =>
    points.every(({ result }) => {
      if (!result) return true
      if (result.places.some((index) => index >= places.length)) return false
      const kept = result.places.flatMap((index) => places[index] ?? [])
      const shown = findBusiness(kept, business)
      const beyond = result.rank !== null && result.rank > kept.length
      if (shown < 0) return result.rank === null || beyond
      // The listing with the CID may stand behind the kept part. A kept one with
      // only the Place ID then loses against it.
      return result.rank === shown + 1 || (beyond && kept[shown]?.cid !== business.cid)
    }),
  )
  .refine((body) => new TextEncoder().encode(JSON.stringify(body)).length <= areaBytes)
export type MapsMeasurement = z.infer<typeof MapsMeasurement>

// The catalogue carries the own rank only. Opening the document shows the listings.
export const MapsInfo = header
  .extend({
    points: z
      .array(
        AreaPosition.extend({ checked: checked.nullable(), rank }).refine(
          (p) => p.rank === null || (p.checked !== null && p.rank <= p.checked),
        ),
      )
      .min(9)
      .max(225),
  })
  .refine(validGrid)
export type MapsInfo = z.infer<typeof MapsInfo>
const catalogueFields = z.object(header.shape)
export function mapsInfo(body: MapsMeasurement): MapsInfo {
  return {
    ...catalogueFields.parse(body),
    points: body.points.map(({ lat, lon, result }) => ({
      lat,
      lon,
      checked: result?.checked ?? null,
      rank: result?.rank ?? null,
    })),
  }
}

// A series never mixes businesses, grids, sections or devices. Only the stored ID
// names the business, so a changed name or identifier does not start a new one.
export function sameMapsScope(a: Header, b: Header) {
  return (
    a.domain === b.domain &&
    a.business.id === b.business.id &&
    sameMarket(a.market, b.market) &&
    a.phrase === b.phrase &&
    a.source === b.source &&
    a.sourceVersion === b.sourceVersion &&
    a.grid === b.grid &&
    a.zoom === b.zoom &&
    coordinateKey(a.center) === coordinateKey(b.center) &&
    a.radiusM === b.radiusM
  )
}
