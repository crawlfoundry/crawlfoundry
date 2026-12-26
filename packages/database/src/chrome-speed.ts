import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  SpeedHost,
  SpeedReading,
  SpeedWeek,
  type SpeedDevice,
} from '@crawlfoundry/contracts/chrome-speed'
import type { Scope } from './access.ts'
import { StorageError, type Database, type Tx } from './connection.ts'

// Loading times of Chrome users (chrome_speed.sql). SQL knows which hosts belong to a website.
export type SpeedPlace = { host: string; path: string | null }
export async function read(
  tx: Tx,
  s: Scope,
  { host, path }: { host: string | null; path: string | null },
  weeks: number,
) {
  const found = await tx.execute(
    sql`SELECT app.permits(${s.site},false) AS open,data.could_run(${s.site}) AS runs,
      ARRAY(SELECT c.host FROM data.competitor c WHERE c.workspace_id=${s.site} AND c.state='confirmed'
        ORDER BY c.confirmed_at,c.host) AS pool,
      data.read_chrome_speed(${s.site},${host},${path},${weeks}) AS value`,
  )
  const row = z
    .object({ open: z.boolean(), runs: z.boolean(), pool: z.array(z.string()), value: z.unknown() })
    .parse(found.rows[0])
  if (!row.open) throw new StorageError('forbidden')
  const hosts = z
    .array(SpeedHost)
    .nullable()
    .parse(row.value ?? null)
  // In the order hosts joined, as in the competitor analysis, so each keeps its colour.
  const order = ({ host, own }: SpeedHost) => (own ? -1 : row.pool.indexOf(host))
  return hosts && { hosts: hosts.toSorted((a, b) => order(a) - order(b)), mayRun: row.runs }
}
// Pages of the own website that were asked for, with the course of the main value.
const Page = z.strictObject({
  path: z.string(),
  checkedAt: SpeedReading.shape.checkedAt,
  reason: SpeedReading.shape.reason,
  newest: SpeedWeek.nullable(),
  course: z.array(z.strictObject({ to: z.iso.date(), lcp: z.number().nullable() })),
})
export type SpeedPageRow = z.infer<typeof Page>
export async function pages(tx: Tx, s: Scope, device: SpeedDevice, weeks: number) {
  const found = await tx.execute(
    sql`SELECT data.could_run(${s.site}) AS runs,data.read_chrome_pages(${s.site},${device},${weeks}) AS value`,
  )
  const { runs, value } = z
    .object({ runs: z.boolean(), value: z.array(Page).nullable() })
    .parse(found.rows[0])
  if (!value) throw new StorageError('forbidden')
  return { mayRun: runs, rows: value }
}
const Opened = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['fresh', 'limit_reached', 'busy']) }),
  z.strictObject({ status: z.literal('open'), origin: z.string().nullable() }),
])
// null: neither the website nor one of its competitors.
export async function open(tx: Tx, s: Scope, { host, path }: SpeedPlace, requests: number) {
  const found = await tx.execute(
    sql`SELECT data.open_chrome_speed(${s.site},${host},${path},${requests}) AS value`,
  )
  return Opened.nullable().parse(found.rows[0]?.value ?? null)
}
export async function store(
  tx: Tx,
  s: Scope,
  { host, path }: SpeedPlace,
  readings: Omit<SpeedReading, 'checkedAt'>[],
) {
  await tx.execute(
    sql`SELECT data.store_chrome_speed(${s.site},${host},${path},${JSON.stringify(readings)}::jsonb)`,
  )
}

// Free services that refused the access of the installation today, Bing among them.
const Notice = z.strictObject({
  ...{ service: z.enum(['bing', 'chrome']), day: z.string(), operator: z.string().nullable() },
})
export async function notices(tx: Tx) {
  const found = await tx.execute(sql`SELECT service,day,operator FROM jobs.webmaster_notices()`)
  return z.array(Notice).parse(found.rows)
}

// The weekly fetch of the server, without a session (webmaster_timers.sql): take the next website
// or competitor, continue before each request, finish.
const Turn = z.strictObject({
  ...{ site: WorkspaceId, host: z.string(), origin: z.string().nullable(), lease: z.uuid() },
})
export type Turn = z.infer<typeof Turn>
export const take = (db: Database, requests: number) =>
  db.entry(async (tx) => {
    const found = await tx.execute(sql`SELECT data.take_chrome_speed(${requests}) AS value`)
    return Turn.nullable().parse(found.rows[0]?.value ?? null)
  })
export const active = (db: Database, { site, host, lease }: Turn) =>
  db.entry(async (tx) => {
    const found = await tx.execute(
      sql`SELECT data.continue_chrome_speed(${site},${host},${lease}) AS value`,
    )
    return found.rows[0]?.value === true
  })
export const finish = (
  db: Database,
  { site, host, lease }: Turn,
  readings: Omit<SpeedReading, 'checkedAt'>[],
) =>
  db.entry(async (tx) => {
    const found = await tx.execute(
      sql`SELECT data.finish_chrome_speed(${site},${host},${lease},${JSON.stringify(readings)}::jsonb) AS value`,
    )
    return found.rows[0]?.value === true
  })
