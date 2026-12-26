import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  Place,
  type PlaceBlock,
  PlacePage,
  PlaceList,
  type PlaceQuery,
  type PlaceService,
  type RequestPlaces,
} from '@crawlfoundry/contracts/market-places'
import { marketPlaces, type Database, type Principal, type Scope, type Tx } from '@crawlfoundry/database'
import { marketServiceState, requireMarketService } from './market-service.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

export { readPlaces, demoPlaces, type PlaceAccount } from './providers/dataforseo-places.ts'

// The same intervals as data.request_places (market_place.sql).
const running = 15 * 60000
// Three attempts of two minutes each. After that nobody works on the delivery any more.
const answered = 7 * 60000
const afterFailure = 5 * 60000
const month = 30 * 86400000

export function placeList(load: marketPlaces.PlaceLoad | undefined, now: number): PlaceList {
  if (!load) return { state: 'none', reason: null, usable: false, edition: null, retryAt: null }
  const { edition } = load
  const usable = load.loaded_at !== null
  // A delivery that never reported back counts as failed, and is due again after 15 minutes.
  const lost = load.state === 'requested' && load.requested_at + answered <= now
  const next =
    load.state === 'requested'
      ? load.requested_at + running
      : load.state === 'failed'
        ? (load.attempted_at ?? 0) + afterFailure
        : (load.loaded_at ?? 0) + month
  return {
    state: lost ? 'failed' : load.state,
    reason: lost ? 'unavailable' : load.reason,
    usable,
    edition,
    retryAt: next > now ? next : null,
  }
}

export function placeOf(row: NonNullable<Awaited<ReturnType<typeof marketPlaces.find>>>): Place {
  const parts = row.name.split(',')
  return {
    code: row.code,
    name: row.name,
    town: parts[0] || row.name,
    labelDe: row.label_de,
    region: (parts.length > 2 && parts.at(-2)) || null,
    kind: row.kind,
  }
}

// The installation holds an account that may read the lists.
const Towns = z.strictObject({ list: PlaceList, towns: z.array(Place) })
export type HasAccount = (s: Scope) => boolean

async function page(
  db: Database,
  tx: Tx,
  s: Scope,
  query: Pick<PlaceQuery, 'market'>,
  places: Place[],
  hasAccount: HasAccount,
) {
  const loads = await marketPlaces.loads(tx, query.market)
  const now = Date.now()
  const list = (service: PlaceService) =>
    placeList(
      loads.find((load) => load.service === service),
      now,
    )
  const service = await marketServiceState(db, tx)
  const blocked: PlaceBlock | null = !(await marketPlaces.ownSource(tx))
    ? 'connect'
    : !hasAccount(s)
      ? 'account'
      : s.writable
        ? null
        : 'permission'
  return {
    workspaceId: s.site,
    market: query.market,
    ...(service && { service }),
    canLoad: blocked === null,
    blocked,
    lists: { volume: list('volume'), results: list('results') },
    places,
  }
}

export function findPlaces(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  query: PlaceQuery,
  hasAccount: HasAccount,
) {
  return moduleQuery('keywords', db, actor, site, PlacePage, async (tx, s) =>
    page(db, tx, s, query, (await marketPlaces.search(tx, query)).map(placeOf), hasAccount),
  )
}

// One town by its code, for a search in exactly that place.
export async function townOf(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  market: PlaceQuery['market'],
  code: number,
) {
  const [town] = await moduleQuery('keywords', db, actor, site, z.array(Place), async (tx) => {
    const row = await marketPlaces.find(tx, market, 'results', code)
    return row ? [placeOf(row)] : []
  })
  return town
}

// Opening the choice of a town, or asking again after a failure, marks the country.
// A stopped service would leave it marked for 15 minutes, so it refuses first.
export function requestPlaces(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { market }: RequestPlaces,
  hasAccount: HasAccount,
) {
  return moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
    await requireMarketService(db, tx)
    // Without an account nothing could answer, so nothing is marked. The page says why.
    if (hasAccount(s)) await marketPlaces.request(tx, queue, market)
    return page(db, tx, s, { market }, [], hasAccount)
  })
}

// Towns by name with the code an order for local search volume names. Programs only read
// the list: without one its state says so.
export function townsNamed(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  query: Pick<PlaceQuery, 'market' | 'q'>,
) {
  return moduleQuery('keywords', db, actor, site, Towns, async (tx) => {
    const loads = await marketPlaces.loads(tx, query.market)
    return {
      list: placeList(
        loads.find((load) => load.service === 'volume'),
        Date.now(),
      ),
      towns: (await marketPlaces.search(tx, { ...query, for: 'volume' })).map(placeOf),
    }
  })
}
