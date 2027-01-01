import { files } from './history.ts'
import { BackupFailure, FutureArchive } from '@crawlfoundry/contracts/session'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { HttpsProfile, PublicHttpsProfile, verificationDigest } from '@crawlfoundry/contracts/fetch'
import { Language, SetupProgress, type Theme } from '@crawlfoundry/contracts/session'
import { ModuleDefaults, type SetModuleDefaults } from '@crawlfoundry/contracts/modules'
import type { Database, Principal, Tx } from './connection.ts'
import { marketApplication } from './market-wait.ts'
import { freeResearchApplication, suggestionsApplication } from './queue.ts'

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
  name?: string,
  language: Language = 'en',
  theme: Theme = 'system',
) {
  return db.entry(async (tx) => {
    const result = await tx.execute(sql`SELECT app.claim_installation(${hash},${email},${passwordHash},
      ${organization ?? null},${domain ?? null},${name ?? null},${language},${theme}) AS ok`)
    return z.boolean().parse(result.rows[0]?.ok)
  })
}

export async function progress(tx: Tx, input?: SetupProgress) {
  const value = input
    ? sql`app.save_setup_progress(${input.version},${input.mode},${sql.param(input.done)}::text[],
    ${sql.param(input.skipped)}::text[],${input.last},${input.finished})`
    : sql`app.setup_progress()`
  return SetupProgress.nullable().parse((await tx.execute(sql`SELECT ${value} AS value`)).rows[0]?.value)
}

export async function defaults(tx: Tx, input?: SetModuleDefaults) {
  const value = input
    ? sql`app.set_module_defaults(${input.version},${sql.param(input.enabled)}::text[],${input.applyExisting ?? false})`
    : sql`app.module_defaults()`
  return ModuleDefaults.nullable().parse(
    (await tx.execute(sql`SELECT ${value} AS value`)).rows[0]?.value,
  )
}

export async function connectReleases(tx: Tx) {
  const { rows } = await tx.execute(
    sql`SELECT app.setup_agents_released() AS agents,app.setup_texts_released() AS texts`,
  )
  const flag = z.boolean().nullable()
  const { agents, texts } = z.strictObject({ agents: flag, texts: flag }).parse(rows[0])
  return agents === null || texts === null ? null : { agents, texts }
}

export async function mailLanguage(tx: Tx, email: string) {
  return Language.nullable().parse(
    (await tx.execute(sql`SELECT app.mail_language(${email}) AS value`)).rows[0]?.value,
  )
}

export function heartbeat(
  db: Database,
  fetchReady: boolean,
  http: boolean | HttpsProfile | PublicHttpsProfile = false,
  renderer?: boolean,
) {
  const profile = fetchReady && typeof http === 'object' ? http : null
  const lab = profile && !('kind' in profile) ? HttpsProfile.parse(profile) : null
  const approved = profile && 'kind' in profile ? PublicHttpsProfile.parse(profile) : null
  return db.process(async (tx) => {
    await tx.execute(sql`SELECT app.beat(${fetchReady}),app.mark_http(${fetchReady && http === true}),
      app.mark_https(${lab && JSON.stringify(lab)}::jsonb),
      app.mark_public_https(${approved && JSON.stringify(approved)}::jsonb)`)
    if (renderer !== undefined) await tx.execute(sql`SELECT app.mark_renderer(${renderer})`)
  })
}
export async function rendererRunning(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT app.renderer_online() AS running`)
  return rows[0]?.running === true
}
// PostgreSQL drops the connection together with the service. Suggestions poll
// on the queue pool even while the regular pool has no open connections.
export const marketRunning = (tx: Tx) => serviceRunning(tx, marketApplication)
export const suggestionsRunning = (tx: Tx) => serviceRunning(tx, suggestionsApplication)
// The research pass opens the regular pool every five seconds, even with no jobs.
export const freeResearchRunning = (tx: Tx) => serviceRunning(tx, freeResearchApplication)
async function serviceRunning(tx: Tx, name: string) {
  const { rows } = await tx.execute(sql`SELECT EXISTS(SELECT FROM pg_stat_activity
    WHERE datname=current_database() AND application_name=${name}) AS running`)
  return rows[0]?.running === true
}
export function operatorAccess(db: Database, actor: Principal) {
  return db.read(actor, async (tx) => {
    const result = await tx.execute(sql`SELECT app.directory()->'operator' AS allowed`)
    return result.rows[0]?.allowed === true
  })
}
export function automaticBackup(db: Database, actor: Principal) {
  return db.read(
    actor,
    async (tx) => (await tx.execute(sql`SELECT app.automatic_backup() AS result`)).rows[0]?.result,
  )
}
export function requestBackup(db: Database, actor: Principal) {
  return db.write(
    actor,
    async (tx) =>
      (await tx.execute(sql`SELECT app.request_backup() AS accepted`)).rows[0]?.accepted === true,
  )
}
export async function backupNotice(tx: Tx, warmedUp: boolean) {
  if (!files.includes('automatic_backups.sql')) return null
  const { rows } = await tx.execute(sql`SELECT app.backup_notice(${warmedUp}) AS notice`)
  return z
    .strictObject({
      reason: BackupFailure,
      day: z.iso.date(),
      operator: z.string().nullable(),
      file: FutureArchive.nullable(),
    })
    .nullable()
    .parse(rows[0]?.notice)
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
