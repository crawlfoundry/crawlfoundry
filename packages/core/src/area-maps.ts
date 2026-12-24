import {
  MapsMeasurement,
  areaBytes,
  findBusiness,
  mapsDepth,
  type Coordinate,
  type MapsIdentity,
  type MapsPlace,
} from '@crawlfoundry/contracts/documents'

// The result of one point as the run keeps it: how many listings there were, where
// the own business stands and as many listings as fit.
export type MapsAnswer = { checked: number; rank: number | null; places: MapsPlace[] }
// 100 points stay below the limit of one batch in jobs.area_step.
const pointBytes = 10_000

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

// The count and the own rank are exact, whatever is cut from the end of the list.
// A search has no business yet, its rank stays empty.
export function mapsAnswer(places: MapsPlace[] | null, business?: MapsIdentity): MapsAnswer | null {
  if (!places) return null
  const own = business ? findBusiness(places, business) : -1
  let left = pointBytes
  const cut = places.findIndex((place) => (left -= bytes(place) + 1) < 0)
  return {
    checked: places.length,
    rank: own < 0 ? null : own + 1,
    places: cut < 0 ? places : places.slice(0, cut),
  }
}

type Header = Omit<MapsMeasurement, 'kind' | 'places' | 'points'>
// Neighbouring points show mostly the same businesses, so the document names each
// listing once. If it is still too large, every list ends earlier.
export function mapsBody(
  header: Header,
  coordinates: readonly Coordinate[],
  answers: readonly (MapsAnswer | null)[],
): MapsMeasurement {
  for (let limit: number = mapsDepth; limit >= 0; limit--) {
    const places: MapsPlace[] = []
    const known = new Map<string, number>()
    const index = (place: MapsPlace) => {
      const key = JSON.stringify(place)
      const at = known.get(key) ?? places.push(place) - 1
      known.set(key, at)
      return at
    }
    const points = coordinates.map(({ lat, lon }, i) => {
      const answer = answers[i]
      if (!answer) return { lat, lon, result: null }
      const { checked, rank } = answer
      return { lat, lon, result: { checked, rank, places: answer.places.slice(0, limit).map(index) } }
    })
    const body = { kind: 'mapsMeasurement' as const, ...header, places, points }
    if (bytes(body) <= areaBytes) return MapsMeasurement.parse(body)
  }
  throw new Error('Maps measurement exceeds its limit')
}
