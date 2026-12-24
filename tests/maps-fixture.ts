import {
  LocalBusinessId,
  buildAreaPoints,
  mapsZoom,
  type MapsMeasurement,
  type MapsPlace,
} from '@crawlfoundry/contracts/documents'

export const businessId = LocalBusinessId.parse('5b0f7a52-6c1d-4f7e-9a53-0d1c2b3a4f5e')
export const ownPlace = {
  cid: '12368344280360434538',
  placeId: 'ChIJSe0feYkFsocRajueupcvpas',
  name: 'Gärtnerei Beispiel',
  address: 'Musterstraße 1, 10115 Berlin',
  domain: 'garten.example',
  category: 'Gärtnerei',
  rating: 4.7,
  reviews: 118,
  position: { lat: 52.51, lon: 13.4 },
} satisfies MapsPlace
export const rivalPlace = {
  ...ownPlace,
  cid: '16232860371934609307',
  placeId: 'ChIJ5QKOJR6KXIYRm3-tvYC0RuE',
  name: 'Blumen Beet',
  address: null,
  domain: 'beet.example',
  rating: 4,
  reviews: 21,
} satisfies MapsPlace
// The same name as the own business, but another listing without a Place ID.
export const namesake = {
  ...ownPlace,
  cid: '777',
  placeId: null,
  domain: null,
  rating: null,
  reviews: null,
} satisfies MapsPlace
export const anonymous = { ...namesake, cid: null, name: null } satisfies MapsPlace

export const mapsConfig = {
  location: 'Mitte',
  market: 'DE',
  language: 'de',
  engine: 'google',
  center: { lat: 52.51, lon: 13.4 },
  radiusM: 1000,
  grid: '3x3',
  keywords: ['Gärtnerei'],
  devices: ['mobile'],
  depth: 20,
  surface: 'maps',
  business: { id: businessId, cid: ownPlace.cid, placeId: ownPlace.placeId, name: ownPlace.name },
} as const

// Nine points: four hits, one listing beyond the kept ones, two checked points
// without the business, one empty search and one failed point.
export function mapsFixture(observedAt = Date.parse('2025-11-02T18:00:00Z')): MapsMeasurement {
  const results = [
    { checked: 20, rank: 1, places: [0, 1, 2] },
    { checked: 20, rank: 2, places: [1, 0] },
    { checked: 20, rank: 3, places: [1, 2, 0] },
    { checked: 3, rank: 3, places: [1, 3, 0] },
    { checked: 20, rank: 12, places: [1, 2] },
    { checked: 20, rank: null, places: [2, 1] },
    { checked: 2, rank: null, places: [3, 1] },
    { checked: 0, rank: null, places: [] },
    null,
  ]
  const { center, radiusM, grid, location, market, language } = mapsConfig
  return {
    kind: 'mapsMeasurement',
    domain: 'garten.example',
    business: { ...mapsConfig.business },
    phrase: 'Gärtnerei',
    market: { engine: 'google', market, language, device: 'mobile', location },
    observedAt,
    source: 'Local Tracking',
    sourceVersion: '1',
    center,
    radiusM,
    grid,
    depth: 20,
    zoom: mapsZoom(mapsConfig, 'mobile'),
    places: [ownPlace, rivalPlace, namesake, anonymous],
    points: buildAreaPoints(center, radiusM, grid).map((point, index) => ({
      ...point,
      result: results[index] ?? null,
    })),
  }
}
