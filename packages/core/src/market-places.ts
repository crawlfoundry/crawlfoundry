import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  type Place,
  type PlaceBlock,
  PlacePage,
  type PlaceList,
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
const afterFailure = 5 * 60000
const month = 30 * 86400000

export function placeList(load: marketPlaces.PlaceLoad | undefined, now: number): PlaceList {
  if (!load) return { state: 'none', reason: null, usable: false, edition: null, retryAt: null }
  const { edition } = load
  const usable = load.loaded_at !== null
  // A delivery that never reported back counts as failed after 15 minutes.
  const lost = load.state === 'requested' && load.requested_at + running <= now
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
export type HasAccount = () => boolean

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
    : !hasAccount()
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
    if (hasAccount()) await marketPlaces.request(tx, queue, market)
    return page(db, tx, s, { market }, [], hasAccount)
  })
}
