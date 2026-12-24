import {
  areaCompetitorLimit,
  coordinateKey,
  findBusiness,
  projectPoint,
  sameMapsScope,
  type Coordinate,
  type DocumentInfo,
  type MapsIdentity,
  type MapsInfo,
  type MapsMeasurement,
  type MapsPlace,
} from '@crawlfoundry/contracts/documents'
import type { Band, Share } from './area-data.ts'

export type MapsRecord = DocumentInfo & { maps: MapsInfo }
export type MapsPoint = Coordinate & {
  metres: number
  index: number
  key: string
  // Listings this result is known for. Null is a failed point. Zero is an answer
  // without any listing, so the business was looked for and not found.
  checked: number | null
  // Listings the supplier returned here. More than checked when the list is stored shortened.
  delivered: number | null
  rank: number | null
  // Whether a missing rank proves the absence. The own rank always counts every
  // delivered listing, another business only the stored ones.
  whole: boolean
}
type Reading = Pick<MapsPoint, 'checked' | 'rank'>

export const placeKey = ({ cid, placeId }: MapsIdentity) =>
  cid !== null ? 'c' + cid : placeId !== null ? 'p' + placeId : null

// The places of one result in their order.
export const listedAt = (body: MapsMeasurement, index: number): MapsPlace[] =>
  body.points[index]?.result?.places.flatMap((place) => body.places[place] ?? []) ?? []

function averageOf(ranks: number[]) {
  return ranks.length ? ranks.reduce((sum, rank) => sum + rank, 0) / ranks.length : null
}

function summarize(points: MapsPoint[]) {
  const measured = points.filter((p) => p.checked !== null)
  const share = (target: number): Share => {
    const known = measured.filter((p) => p.whole || (p.checked ?? 0) >= target)
    return {
      eligible: known.length,
      hits: known.filter((p) => p.rank !== null && p.rank <= target).length,
    }
  }
  const ranks = points.flatMap((p) => p.rank ?? [])
  return {
    planned: points.length,
    measured: measured.length,
    found: ranks.length,
    top3: share(3),
    top10: share(10),
    average: averageOf(ranks),
    points,
  }
}
export type MapsStats = ReturnType<typeof summarize>

// Without a rival these are the stored ranks of the own business. A rival is only
// known from the listings the measurement keeps, so it needs the document itself.
export function mapsStats(
  info: MapsInfo,
  band: Band,
  rival?: { place: MapsIdentity; body: MapsMeasurement },
): MapsStats {
  return summarize(
    info.points.flatMap((point, index): MapsPoint[] => {
      const { metres } = projectPoint(info.center, point)
      if (band !== 'all' && metres <= info.radiusM / 2 !== (band === 'inner')) return []
      const base = {
        lat: point.lat,
        lon: point.lon,
        metres,
        index,
        key: coordinateKey(point),
        delivered: point.checked,
      }
      if (!rival || point.checked === null)
        return [{ ...base, checked: point.checked, rank: point.rank, whole: true }]
      const kept = listedAt(rival.body, index)
      return [
        {
          ...base,
          checked: kept.length,
          rank: findBusiness(kept, rival.place) + 1 || null,
          whole: kept.length === point.checked,
        },
      ]
    }),
  )
}

// The businesses seen most often near the front, without the own one.
export function mapsRivals(info: MapsInfo, body: MapsMeasurement) {
  const seen = new Map<string, MapsPlace>()
  for (const place of body.places) {
    const key = placeKey(place)
    if (key && place.name && findBusiness([place], body.business) < 0 && !seen.has(key))
      seen.set(key, place)
  }
  return Array.from(seen, ([key, place]) => ({
    key,
    place,
    stats: mapsStats(info, 'all', { place, body }),
  }))
    .sort(
      (a, b) =>
        b.stats.top3.hits - a.stats.top3.hits ||
        b.stats.top10.hits - a.stats.top10.hits ||
        b.stats.found - a.stats.found ||
        (a.stats.average ?? Infinity) - (b.stats.average ?? Infinity) ||
        a.key.localeCompare(b.key),
    )
    .slice(0, areaCompetitorLimit)
}
export type MapsRival = ReturnType<typeof mapsRivals>[number]

export const mapsRankText = ({ checked, rank }: Reading) =>
  checked === null ? '–' : rank === null ? '>' + checked : String(rank)

export type MapsChange = {
  key: string
  index: number
  previous: Reading
  current: Reading
  delta: number | null
  status: 'improved' | 'declined' | 'same' | 'outside' | 'gap'
}

function change(now: MapsPoint, before: MapsPoint | undefined): MapsChange {
  const previous = before ?? { checked: null, rank: null, whole: true }
  const row = { key: now.key, index: now.index, previous, current: now, delta: null }
  if (previous.checked === null || now.checked === null) return { ...row, status: 'gap' }
  if (previous.rank !== null && now.rank !== null) {
    const delta = previous.rank - now.rank
    return { ...row, delta, status: delta > 0 ? 'improved' : delta < 0 ? 'declined' : 'same' }
  }
  // A shortened list cannot prove that a business was missing.
  if ((previous.rank === null && !previous.whole) || (now.rank === null && !now.whole))
    return { ...row, status: 'gap' }
  if (previous.rank !== null) return { ...row, status: 'declined' }
  return { ...row, status: now.rank !== null ? 'improved' : 'outside' }
}

// Two dates of one series, always at the same points. A failed point is a gap and
// never a loss.
export function compareMaps(current: MapsInfo, earlier: MapsInfo, now: MapsStats, before: MapsStats) {
  if (!sameMapsScope(current, earlier)) return null
  const prior = new Map(before.points.map((p) => [p.key, p]))
  const pairs = now.points.flatMap((point) => {
    const old = prior.get(point.key)
    return old && old.checked !== null && point.checked !== null ? [{ point, old }] : []
  })
  const share = (target: number) => {
    const known = pairs.filter((pair) =>
      [pair.point, pair.old].every((p) => p.whole || (p.checked ?? 0) >= target),
    )
    const hits = (side: 'point' | 'old') =>
      known.filter((pair) => (pair[side].rank ?? Infinity) <= target).length
    return { eligible: known.length, currentHits: hits('point'), previousHits: hits('old') }
  }
  const both = pairs.filter((pair) => pair.point.rank !== null && pair.old.rank !== null)
  return {
    top3: share(3),
    top10: share(10),
    average: {
      matched: both.length,
      current: averageOf(both.flatMap((pair) => pair.point.rank ?? [])),
      previous: averageOf(both.flatMap((pair) => pair.old.rank ?? [])),
    },
    rows: now.points.map((point) => change(point, prior.get(point.key))),
  }
}
export type MapsComparison = NonNullable<ReturnType<typeof compareMaps>>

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

const mapsCsvHeader = [
  'location',
  'phrase',
  'business',
  'engine',
  'market',
  'language',
  'device',
  'observed_at',
  'zoom',
  'point',
  'lat',
  'lon',
  'distance_m',
  'checked',
  'delivered',
  'position',
  'result_rank',
  'result_name',
  'result_category',
  'result_rating',
  'result_reviews',
  'stored',
] as const

export function mapsCsvFileName(body: MapsMeasurement, business: string) {
  const slug = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}.-]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'maps'
  return `google-maps-${slug(body.market.location)}-${slug(body.phrase)}-${slug(business)}`
}

// One row per stored listing, and one row for a point without any. A failed point
// keeps its place with empty values, so it never reads as "not found".
export function mapsCsvRows(body: MapsMeasurement, stats: MapsStats, business: string) {
  const rows: (string | number | null)[][] = [[...mapsCsvHeader]]
  for (const point of stats.points) {
    const listed = listedAt(body, point.index)
    const base = [
      body.market.location,
      body.phrase,
      business,
      body.market.engine,
      body.market.market,
      body.market.language,
      body.market.device,
      new Date(body.observedAt).toISOString(),
      body.zoom,
      point.index + 1,
      point.lat,
      point.lon,
      Math.round(point.metres),
      point.checked,
      point.delivered,
      point.checked === null ? null : mapsRankText(point),
    ]
    if (!listed.length)
      rows.push([...base, null, null, null, null, null, point.checked === null ? null : 0])
    listed.forEach((place, index) =>
      rows.push([
        ...base,
        index + 1,
        place.name,
        place.category,
        place.rating,
        place.reviews,
        listed.length,
      ]),
    )
  }
  return rows
}
