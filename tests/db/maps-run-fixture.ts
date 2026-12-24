// The followed place and the two kinds of Google Maps orders for tests of purchases.
import assert from 'node:assert/strict'
import type { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AreaGridConfig,
  BusinessSearchConfig,
  type LocalBusinessCommand,
} from '@crawlfoundry/contracts/documents'
import { changeBusiness } from '@crawlfoundry/core/local-businesses'
import type { Database } from '@crawlfoundry/database'
import { single } from './area-run-fixture.ts'

export const ownBusiness: LocalBusinessCommand = {
  action: 'save',
  cid: '1001',
  placeId: null,
  name: 'Own shop',
  address: null,
  position: { lat: 52.51, lon: 13.4 },
}
export async function followed(
  db: Database,
  who: Parameters<typeof changeBusiness>[1],
  site: WorkspaceId,
) {
  const [item] = (await changeBusiness(db, who, site, ownBusiness)).items
  assert.ok(item)
  return item
}
// Nine points around the place, so one batch and one measurement.
export async function mapsGrid(...where: Parameters<typeof followed>) {
  const { id, cid, placeId, name } = await followed(...where)
  return AreaGridConfig.parse({
    ...single,
    depth: 20,
    surface: 'maps',
    business: { id, cid, placeId, name },
  })
}
// One lookup by name. The town has to be on the stored list.
export async function businessSearch(admin: Client) {
  await admin.query(
    `INSERT INTO data.market_place(code,country,name,kind,search,volume,results,edition)
     VALUES(1,'DE','Berlin,Berlin,Germany','City','berlin',true,true,'2026-12-01') ON CONFLICT DO NOTHING`,
  )
  return BusinessSearchConfig.parse({
    surface: 'maps',
    grid: 'point',
    place: { code: 1, name: 'Berlin' },
    market: 'DE',
    language: 'de',
    engine: 'google',
    keywords: ['garden'],
    devices: ['mobile'],
    depth: 20,
  })
}
