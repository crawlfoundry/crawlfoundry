import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { HttpsProfile, PublicHttpsProfile, verificationDigest } from '@crawlfoundry/contracts/fetch'
import type { Database, Principal, Tx } from './connection.ts'
import { marketApplication } from './market-wait.ts'

export function needsSetup(db: Database) {
  return db.entry(async (tx) =>
    z.boolean().parse((await tx.execute(sql`SELECT app.needs_setup() AS ok`)).rows[0]?.ok),
  )
}
export function checkTicket(db: Database, hash: string) {
  return db.entry(async (tx) =>
    z.boolean().parse((await tx.execute(sql`SELECT app.valid_setup(${hash}) AS ok`)).rows[0]?.ok),
  )
}
export function provision(
  db: Database,
  hash: string,
  email: string,
  passwordHash: string,
  organization?: string,
  domain?: string,
) {
  return db.entry(async (tx) =>
    z
      .boolean()
      .parse(
        (
          await tx.execute(
            organization
              ? sql`SELECT app.complete_setup_site(${hash},${email},${passwordHash},${organization},${domain ?? null}) AS ok`
              : sql`SELECT app.complete_setup_account(${hash},${email},${passwordHash}) AS ok`,
          )
        ).rows[0]?.ok,
      ),
  )
}
export function heartbeat(
  db: Database,
  fetchReady: boolean,
  http: boolean | HttpsProfile | PublicHttpsProfile = false,
) {
  const profile = fetchReady && typeof http === 'object' ? http : null
  const lab = profile && !('kind' in profile) ? HttpsProfile.parse(profile) : null
  const approved = profile && 'kind' in profile ? PublicHttpsProfile.parse(profile) : null
  return db.process(async (tx) => {
    await tx.execute(sql`SELECT app.beat(${fetchReady}),app.mark_http(${fetchReady && http === true}),
      app.mark_https(${lab && JSON.stringify(lab)}::jsonb),
      app.mark_public_https(${approved && JSON.stringify(approved)}::jsonb)`)
  })
}
// An open connection of the market service proves that it is running. PostgreSQL
// shows the name to every role and drops it together with the process.
export async function marketRunning(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT EXISTS(SELECT FROM pg_stat_activity
    WHERE datname=current_database() AND application_name=${marketApplication}) AS running`)
  return rows[0]?.running === true
}
export function operatorAccess(db: Database, actor: Principal) {
  return db.read(actor, async (tx) => {
    const result = await tx.execute(sql`SELECT app.directory()->'operator' AS allowed`)
    return result.rows[0]?.allowed === true
  })
}
export function operatorStatus(db: Database, actor: Principal, release?: string) {
  const details = release ? sql`app.operator_status(${release}::text)` : sql`app.operator_status()`
  return db.read(
    actor,
    async (tx) => (await tx.execute(sql`SELECT ${details} AS details`)).rows[0]?.details,
  )
}

export function claimFile(db: Database, profile: PublicHttpsProfile) {
  return db.process(async (tx) => {
    const result = await tx.execute(
      profile.cadence
        ? sql`SELECT jobs.claim_slot_file(${JSON.stringify(profile)}::jsonb) AS receipt`
        : sql`SELECT app.claim_file(${JSON.stringify(profile)}::jsonb) AS receipt`,
    )
    return z
      .strictObject({ lease: z.uuid(), digest: verificationDigest })
      .nullable()
      .parse(result.rows[0]?.receipt)
  })
}
export function permitsFile(db: Database, profile: PublicHttpsProfile, lease: string) {
  return db.process(async (tx) => {
    const result = await tx.execute(
      profile.cadence
        ? sql`SELECT jobs.permits_slot_proof(${profile.approvalId},${lease}) AS allowed`
        : sql`SELECT app.permits_file(${profile.approvalId},${lease}) AS allowed`,
    )
    return result.rows[0]?.allowed === true
  })
}
export function finishFile(
  db: Database,
  profile: PublicHttpsProfile,
  lease: string,
  outcome: 'verified' | 'denied' | 'unavailable',
) {
  return db.process(async (tx) => {
    await tx.execute(
      profile.cadence
        ? sql`SELECT jobs.finish_slot_proof(${profile.approvalId},${lease},${outcome})`
        : sql`SELECT app.finish_file(${profile.approvalId},${lease},${outcome})`,
    )
  })
}
