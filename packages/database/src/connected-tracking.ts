import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { SourceId, TrackingChanges, TrackingOffer } from '@crawlfoundry/contracts/sources'
import type { Scope } from './access.ts'
import { StorageError, type Database, type Tx } from './connection.ts'

const Script = z.strictObject({ websiteId: SourceId, proof: z.string().regex(/^[0-9a-f]{64}$/) })
const Installed = z.strictObject({ offer: TrackingOffer, script: Script.nullable() })
const Route = Installed.extend({ link: z.uuid(), after: z.int().nonnegative() })
const Close = z.strictObject({ link: z.uuid(), source: SourceId })

async function value(tx: Tx, query: SQL) {
  return (await tx.execute(sql`SELECT ${query} AS value`)).rows[0]?.value
}

// As with the local Connect client, only an unscoped service transaction
// may process a reply. All interactive setup uses the caller's existing Tx.
async function system<T>(db: Database, run: (tx: Tx) => Promise<T>) {
  try {
    return await db.entry(run)
  } catch (error) {
    if (error instanceof StorageError && error.code === 'forbidden') return db.process(run)
    throw error
  }
}

export async function grant(tx: Tx, s: Scope) {
  return z
    .uuid()
    .nullable()
    .parse(await value(tx, sql`data.tracking_grant(${s.site})`))
}

export async function attach(
  tx: Tx,
  s: Scope,
  id: string,
  fingerprint: string,
  link: string,
  offer: TrackingOffer,
) {
  const valid = TrackingOffer.safeParse(offer)
  if (!valid.success || valid.data.domain !== s.domain) return null
  return SourceId.nullable().parse(
    await value(
      tx,
      sql`data.attach_tracking(${s.site},${id},${fingerprint},${link},${JSON.stringify(valid.data)}::jsonb)`,
    ),
  )
}

export async function installed(tx: Tx, s: Scope, id: string) {
  return Installed.nullable().parse(
    await value(tx, sql`data.tracking_installed(${s.site},${id},${s.domain})`),
  )
}

export async function available(tx: Tx, s: Scope, id: string) {
  return (await value(tx, sql`data.tracking_available(${s.site},${id},${s.domain})`)) === true
}

export function route(db: Database, id: string, site: string, domain: string) {
  return system(db, async (tx) =>
    Route.nullable().parse(await value(tx, sql`data.tracking_route(${id},${site},${domain})`)),
  )
}

export async function install(
  db: Database,
  id: string,
  site: string,
  domain: string,
  link: string,
  script: { websiteId: string; proof: string },
) {
  if (!Script.safeParse(script).success) return false
  return system(
    db,
    async (tx) =>
      (await value(
        tx,
        sql`data.install_tracking(${id},${site},${domain},${link},${script.websiteId},${script.proof})`,
      )) === true,
  )
}

export async function sync(
  db: Database,
  id: string,
  site: string,
  domain: string,
  link: string,
  changes: TrackingChanges,
) {
  const valid = TrackingChanges.safeParse(changes)
  if (!valid.success) return false
  return system(
    db,
    async (tx) =>
      (await value(
        tx,
        sql`data.sync_tracking(${id},${site},${domain},${link},${JSON.stringify(valid.data)}::jsonb)`,
      )) === true,
  )
}

const Pending = z.strictObject({ source: SourceId, site: z.uuid(), domain: TrackingOffer.shape.domain })

export function resume(db: Database) {
  return system(db, async (tx) =>
    Pending.optional().parse((await tx.execute(sql`SELECT * FROM data.tracking_resume()`)).rows[0]),
  )
}

export function outbox(db: Database, only?: string) {
  return system(db, async (tx) =>
    Close.array().parse(
      (await tx.execute(sql`SELECT link,source FROM data.tracking_outbox(${only ?? null})`)).rows,
    ),
  )
}

const Pause = Close.extend({
  domain: TrackingOffer.shape.domain,
  version: z.coerce.number().int().positive(),
  paused: z.boolean(),
})

export function pauses(db: Database) {
  return system(db, async (tx) =>
    Pause.array().parse((await tx.execute(sql`SELECT * FROM data.tracking_pauses()`)).rows),
  )
}

export function applied(db: Database, link: string, source: string, version: number) {
  return system(db, async (tx) => {
    await value(tx, sql`data.tracking_applied(${link},${source},${version}::bigint)`)
  })
}

export function retry(db: Database, link: string, source: string) {
  return system(db, async (tx) => {
    await value(tx, sql`data.tracking_retry(${link},${source})`)
  })
}

export function closed(db: Database, link: string, source: string) {
  return system(db, async (tx) => {
    await value(tx, sql`data.tracking_closed(${link},${source})`)
  })
}
