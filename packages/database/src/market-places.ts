import { sql } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import {
  PlaceFailure,
  PlaceJob,
  PlaceService,
  placeLimit,
  type PlaceQuery,
  type PlaceRow,
} from '@crawlfoundry/contracts/market-places'
import { sqlState, type Database, type Tx } from './connection.ts'
import { placeQueue } from './queue.ts'

type Country = PlaceQuery['market']
const Stored = z.object({
  code: z.int(),
  name: z.string(),
  kind: z.string(),
  label_de: z.string().nullable(),
})
const time = z.coerce.number().int().nullable()
const Load = z.object({
  service: PlaceService,
  state: z.enum(['requested', 'ready', 'failed']),
  reason: PlaceFailure.nullable(),
  edition: z.string().nullable(),
  requested_at: z.coerce.number().int(),
  attempted_at: time,
  loaded_at: time,
})
export type PlaceLoad = z.infer<typeof Load>

const known = (service: PlaceService) => (service === 'volume' ? sql`p.volume` : sql`p.results`)

// The town itself comes first, then names that start with the input, then the rest.
// Without this order New York disappears behind the towns of its state.
export async function search(tx: Tx, { market, for: service, q }: PlaceQuery) {
  if (!q) return []
  const { rows } = await tx.execute(sql`
    WITH input AS MATERIALIZED (SELECT data.place_fold(${q}) AS q), hit AS MATERIALIZED (
      SELECT p.code,p.name,p.kind,p.label_de FROM data.market_place p,input
      WHERE p.country=${market} AND p.retired_at IS NULL AND ${known(service)}
        AND input.q<>'' AND strpos(p.search,input.q)>0)
    SELECT hit.* FROM hit,input,LATERAL (SELECT data.place_fold(split_part(hit.name,',',1)) AS town,
      data.place_fold(coalesce(hit.label_de,'')) AS label) f
    ORDER BY CASE WHEN input.q IN (f.town,f.label) THEN 0
        WHEN starts_with(f.town,input.q) OR starts_with(f.label,input.q) THEN 1 ELSE 2 END,
      (hit.kind='City') DESC,hit.name,hit.code LIMIT ${placeLimit}`)
  return Stored.array().parse(rows)
}
// A chosen town counts only while the current list still carries it.
export async function find(tx: Tx, market: Country, service: PlaceService, code: number) {
  const { rows } = await tx.execute(sql`SELECT p.code,p.name,p.kind,p.label_de FROM data.market_place p
    WHERE p.code=${code} AND p.country=${market} AND p.retired_at IS NULL AND ${known(service)}`)
  return Stored.optional().parse(rows[0])
}
// German names of towns that a stored page only knows by the name of the supplier.
export async function germanNames(tx: Tx, names: string[]) {
  if (!names.length) return new Map<string, string>()
  const { rows } = await tx.execute(sql`SELECT DISTINCT ON (p.name) p.name,p.label_de AS label
    FROM data.market_place p WHERE p.name=ANY(${sql.param(names)}::text[]) AND p.label_de IS NOT NULL
    ORDER BY p.name,p.code`)
  const found = z.array(z.object({ name: z.string(), label: z.string() })).parse(rows)
  return new Map(found.map(({ name, label }) => [name, label]))
}
export async function loads(tx: Tx, market: Country) {
  const { rows } = await tx.execute(sql`SELECT service,state,reason,edition::text AS edition,
    requested_at,attempted_at,loaded_at FROM data.market_place_load WHERE country=${market}`)
  return Load.array().parse(rows)
}
// A connected installation has no account of its own and receives no copy of the list.
export async function ownSource(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT app.supply_source('data')<>'connect' AS own`)
  return rows[0]?.own === true
}

// Marks what is due and queues one delivery in the same transaction.
export async function request(tx: Tx, boss: Database['queue'], market: Country) {
  const { rows } = await tx.execute(sql`SELECT to_json(data.request_places(${market})) AS due`)
  const services = PlaceService.array().parse(rows[0]?.due)
  if (!services.length) return false
  const message = PlaceJob.parse({ v: 1, market, services })
  const delivery = await boss.send(placeQueue, message, { db: fromDrizzle(tx, sql) })
  if (!delivery) throw new Error('Delivery was not recorded')
  return true
}
// Countries that were loaded once. SQL decides which of them are due again.
export async function loadedCountries(db: Database) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT DISTINCT country FROM data.market_place_load WHERE loaded_at IS NOT NULL ORDER BY country`,
    )
    return rows.map((row) => PlaceJob.shape.market.parse(row.country))
  })
}
export async function store(
  db: Database,
  market: Country,
  service: PlaceService,
  rows: readonly PlaceRow[],
) {
  const now = Date.now()
  const edition = new Date(now).toISOString().slice(0, 10)
  try {
    await db.process((tx) =>
      tx.execute(
        sql`SELECT data.load_places(${market},${service},${edition}::date,${JSON.stringify(rows)}::jsonb,${now})`,
      ),
    )
    return true
  } catch (error) {
    // An empty or halved list is an error of the source and changes nothing.
    if (sqlState(error) === '22023') return false
    throw error
  }
}
export async function fail(db: Database, market: Country, service: PlaceService, reason: PlaceFailure) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT data.fail_places(${market},${service},${reason}) AS done`,
    )
    return rows[0]?.done === true
  })
}
const Notice = z.object({ day: z.string(), operator: z.string().nullable() }).nullable()
export async function notice(tx: Tx, market: string, reason: string) {
  const { rows } = await tx.execute(sql`SELECT data.place_notice(${market},${reason}) AS value`)
  return Notice.parse(rows[0]?.value ?? null)
}
