import { PagePath } from '@crawlfoundry/contracts/fetch'
import { SourceId, TrackingChanges, type Interaction } from '@crawlfoundry/contracts/sources'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { Caller } from './connect-links.ts'
import type { Database } from './connection.ts'

const opened = z.strictObject({ websiteId: SourceId, active: z.boolean() })
const by = (c: Caller) => sql`${c.link}::uuid,${c.installation}::uuid,${c.key}::text,${c.epoch}::uuid`

function read(db: Database, query: SQL) {
  return db.entry(async (tx) => {
    const { rows } = await tx.execute(sql`SELECT ${query} AS result`)
    return rows[0]?.result
  })
}

function binding(
  db: Database,
  caller: Caller,
  source: string,
  domain: string | null,
  action: 'open' | 'lookup' | 'activate' | 'close',
  websiteId: string | null = null,
) {
  return read(
    db,
    sql`data.relay_tracking_binding(${by(caller)},${source}::uuid,${domain},${action},${websiteId}::uuid)`,
  )
}

export async function open(db: Database, caller: Caller, source: string, domain: string) {
  return opened.nullable().parse(await binding(db, caller, source, domain, 'open'))
}

export async function lookup(db: Database, caller: Caller, source: string, domain: string) {
  return SourceId.nullable().parse(await binding(db, caller, source, domain, 'lookup'))
}

export async function activate(
  db: Database,
  caller: Caller,
  source: string,
  domain: string,
  websiteId: string,
) {
  return (await binding(db, caller, source, domain, 'activate', websiteId)) === true
}

export async function close(db: Database, caller: Caller, source: string) {
  return (await binding(db, caller, source, null, 'close')) === true
}

export async function pause(
  db: Database,
  caller: Caller,
  source: string,
  domain: string,
  version: number,
  paused: boolean,
) {
  return (
    (await read(
      db,
      sql`data.relay_tracking_binding(${by(caller)},${source}::uuid,${domain},'pause',NULL,${version}::bigint,${paused}::boolean)`,
    )) === true
  )
}

export async function purgeDue(db: Database): Promise<string[]> {
  return z
    .array(SourceId)
    .max(4)
    .parse(await read(db, sql`data.relay_tracking_purge_due()`))
}

// A failed or interrupted deletion is retried without an acknowledgement.
export async function purged(db: Database, websiteId: string): Promise<void> {
  await read(db, sql`data.relay_tracking_purged(${SourceId.parse(websiteId)}::uuid)`)
}

export async function accepts(db: Database, websiteId: string, host: string) {
  return (await read(db, sql`data.relay_tracking_accepts(${websiteId}::uuid,${host})`)) === true
}

export async function collect(
  db: Database,
  websiteId: string,
  host: string,
  path: string,
  rows: Interaction[],
) {
  if (!PagePath.max(500).safeParse(path).success) return false
  return (
    (await read(
      db,
      sql`data.relay_tracking_collect(${websiteId}::uuid,${host},${path},${JSON.stringify(rows)}::jsonb)`,
    )) === true
  )
}

export async function changes(
  db: Database,
  caller: Caller,
  source: string,
  domain: string,
  after: number,
) {
  const result = await read(
    db,
    sql`data.relay_tracking_changes(${by(caller)},${source}::uuid,${domain},${after}::bigint)`,
  )
  return TrackingChanges.nullable().parse(result)
}
