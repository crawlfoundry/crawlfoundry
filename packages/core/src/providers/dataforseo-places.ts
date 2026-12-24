import { z } from 'zod'
import {
  PlaceRow,
  type PlaceFailure,
  type PlaceQuery,
  type PlaceService,
} from '@crawlfoundry/contracts/market-places'
import { ProviderError } from '../fault.ts'

import { statusOf } from './dataforseo-client.ts'
import { apiRoot } from './dataforseo-products.ts'
import { placeLabels } from './place-labels.ts'
import { providerHttp, type Transport } from './provider-http.ts'

type Country = PlaceQuery['market']
// The two free lists of towns. This way has no other address and no body, so it
// can never buy anything.
const paths = {
  volume: 'keywords_data/google_ads/locations/',
  results: 'serp/google/locations/',
} as const satisfies Record<PlaceService, string>
// The list of a large country with its postal codes has several megabytes. Both
// lists load side by side and must fit into one delivery of 120 seconds.
const listTimeout = 50000
const listBytes = 48 * 1024 * 1024

const entry = z.object({
  location_code: z.int(),
  location_name: z.string(),
  location_code_parent: z.int().nullish(),
  country_iso_code: z.string(),
  location_type: z.string(),
})
const reply = z.object({ tasks: z.tuple([z.object({ result: z.array(z.unknown()).nullable() })]) })

export type PlaceAccount = {
  simulated: boolean
  config: { dataforseo?: { login: string; password: string } | undefined }
}
export type PlaceAnswer = { rows: PlaceRow[]; long: number } | { reason: PlaceFailure }
// Rankings store the name of a town with at most this many characters.
const rankingName = 64

export async function readPlaces(
  account: PlaceAccount,
  market: Country,
  service: PlaceService,
  override?: Transport,
): Promise<PlaceAnswer> {
  if (account.simulated && !override) return { rows: demoPlaces(market), long: 0 }
  const settings = account.config.dataforseo
  // Only an answer of the supplier proves a refused account.
  if (!settings) return { reason: 'unavailable' }
  const send = override ?? providerHttp(undefined, listTimeout, true, undefined, listBytes)
  const authorization =
    'Basic ' + Buffer.from(settings.login + ':' + settings.password).toString('base64')
  let raw: string
  try {
    raw = await send({
      method: 'GET',
      url: apiRoot + paths[service] + market.toLowerCase(),
      headers: { authorization },
    })
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
    return { reason: error.issue === 'access' ? 'account' : 'unavailable' }
  }
  const status = statusOf(raw)
  if (status === 'account') return { reason: 'account' }
  if (status !== 'ok') return { reason: 'unavailable' }
  const list = reply.safeParse(JSON.parse(raw)).data?.tasks[0].result
  if (!list) return { reason: 'incomplete' }
  const rows = new Map<number, PlaceRow>()
  for (const item of list) {
    const found = entry.safeParse(item).data
    // Google Ads knows no postal codes in our countries, and the country itself is
    // the value without a town.
    if (
      !found ||
      found.country_iso_code !== market ||
      found.location_type === 'Postal Code' ||
      found.location_type === 'Country'
    )
      continue
    const row = PlaceRow.safeParse({
      code: found.location_code,
      parent: found.location_code_parent ?? null,
      name: found.location_name,
      kind: found.location_type,
      label: placeLabels[found.location_name] ?? null,
    }).data
    if (row) rows.set(row.code, row)
  }
  const kept = [...rows.values()]
  return kept.length
    ? { rows: kept, long: kept.filter((row) => row.name.length > rankingName).length }
    : { reason: 'incomplete' }
}

// Invented towns for the demo and the tests. No supplier list is part of the product.
export function demoPlaces(market: Country): PlaceRow[] {
  const base = 900_000_000 + (market.charCodeAt(0) * 100 + market.charCodeAt(1)) * 100
  const region = 'Beispielregion,' + market
  return [
    { code: base, parent: null, name: region, kind: 'State', label: null },
    { code: base + 1, parent: base, name: 'Sample City,' + region, kind: 'City', label: 'Musterstadt' },
    { code: base + 2, parent: base, name: 'Sample City,' + region, kind: 'County', label: null },
    { code: base + 3, parent: base, name: 'Beispielhausen,' + region, kind: 'City', label: null },
  ]
}
