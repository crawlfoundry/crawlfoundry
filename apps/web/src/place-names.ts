import type { Place } from '@crawlfoundry/contracts/market-places'
import type { Suggestion } from '@crawlfoundry/ui'
import type { usePage } from './context.ts'

type T = ReturnType<typeof usePage>['t']

// The supplier lists regions in English only.
const regions: Readonly<Record<string, string>> = {
  Bavaria: 'Bayern',
  Hesse: 'Hessen',
  'Lower Saxony': 'Niedersachsen',
  'North Rhine-Westphalia': 'Nordrhein-Westfalen',
  'Rhineland-Palatinate': 'Rheinland-Pfalz',
  Saxony: 'Sachsen',
  'Saxony-Anhalt': 'Sachsen-Anhalt',
  Thuringia: 'Thüringen',
  'Mecklenburg-Vorpommern': 'Mecklenburg-Vorpommern',
  'Baden-Wurttemberg': 'Baden-Württemberg',
  Vienna: 'Wien',
  'Lower Austria': 'Niederösterreich',
  'Upper Austria': 'Oberösterreich',
  Carinthia: 'Kärnten',
  Styria: 'Steiermark',
  Tyrol: 'Tirol',
  Zurich: 'Zürich',
  Geneva: 'Genf',
  Lucerne: 'Luzern',
}
const kinds = {
  City: 'plCity',
  County: 'plCounty',
  State: 'plState',
  Region: 'plRegion',
  Province: 'plProvince',
  Canton: 'plCanton',
  Municipality: 'plMunicipality',
  District: 'plDistrict',
  Neighborhood: 'plNeighborhood',
  Department: 'plDepartment',
  Airport: 'plAirport',
  University: 'plUniversity',
} as const

export const placeName = (place: Pick<Place, 'town' | 'labelDe'>, locale: 'de' | 'en') =>
  (locale === 'de' && (place.labelDe ?? regions[place.town])) || place.town

// Names repeat: Augsburg is a town and a county. The kind and region tell them apart.
export function placeDetail(place: Pick<Place, 'kind' | 'region'>, locale: 'de' | 'en', t: T) {
  const kind = place.kind in kinds ? t(kinds[place.kind as keyof typeof kinds]) : place.kind
  const region = place.region && ((locale === 'de' && regions[place.region]) || place.region)
  return region ? kind + ', ' + region : kind
}
export const placeSuggestion = (place: Place, locale: 'de' | 'en', t: T): Suggestion => ({
  id: String(place.code),
  label: placeName(place, locale),
  detail: placeDetail(place, locale, t),
})
