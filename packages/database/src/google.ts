import { sql } from 'drizzle-orm'
import { files } from './history.ts'
import type { SourceFailure } from '@crawlfoundry/contracts/sources'
import { z } from 'zod'
import { WorkspaceId, OrganizationId, Version } from '@crawlfoundry/contracts/access'
import {
  GoogleDraft,
  SavedInspection,
  type IndexObservation,
  GoogleAccount,
  type GoogleChange,
  GoogleProvider,
  GoogleProviders,
  type GoogleRequest,
  LoginPurpose,
  type Forget,
} from '@crawlfoundry/contracts/google'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

type LoginRequest = { provider: LoginPurpose } & ({ label: string; shared: boolean } | { renew: string })
export async function begin(tx: Tx, s: Scope, input: LoginRequest, digest: string) {
  if ('renew' in input) {
    await tx.execute(
      sql`SELECT app.begin_google_renewal(${s.site},${input.provider},${digest},${input.renew})`,
    )
    return
  }
  await tx.execute(
    sql`SELECT app.begin_google(${s.site},${input.provider},${digest},${input.label},${input.shared})`,
  )
}
export async function allowed(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.module_site('googleSearch',true) AS gsc,
    app.module_site('monitoring',true) AS ga4`)
  return GoogleProvider.options.filter((provider) => result.rows[0]?.[provider] === s.site)
}

export async function start(
  tx: Tx,
  s: Scope,
  input: GoogleRequest,
  providers: GoogleProvider[],
  hash: string,
) {
  const renew = 'renew' in input
  const result = await tx.execute(sql`SELECT app.start_google_sources(
    ${s.site},${providers[0]},${hash},${renew ? null : input.label},${renew ? null : input.shared},
    ${renew ? input.renew : null},${providers.length === 2}) AS providers`)
  // Null while a revocation may still be on its way to Google.
  return GoogleProviders.nullable().parse(result.rows[0]?.providers)
}

const Pending = GoogleDraft.extend({
  provider: LoginPurpose,
  site: WorkspaceId,
  org: OrganizationId,
  stamp: Version.shape.accessRevision,
  renews: z.uuid().optional(),
  paired: z.boolean().optional(),
  peer: z.uuid().optional(),
})
export async function finish(tx: Tx, digest: string) {
  const result = await tx.execute(sql`SELECT app.finish_google(${digest}) AS value`)
  return Pending.nullable().parse(result.rows[0]?.value)
}
// One property per renewed account that it read last. Only for the server, never for an answer.
const Proof = z.array(
  z.strictObject({ provider: GoogleProvider, target: z.string(), domain: z.string() }),
)
export async function proof(tx: Tx, s: Scope, hash: string) {
  const result = await tx.execute(sql`SELECT app.google_proof(${s.site},${hash}) AS items`)
  return Proof.parse(result.rows[0]?.items)
}
export async function saveSources(
  tx: Tx,
  s: Scope,
  hash: string,
  client: string,
  fingerprint: string,
  accounts: { provider: GoogleProvider; id: string; sealed: string }[],
) {
  await tx.execute(sql`SELECT app.save_google_sources(${s.site},${hash},${client},${fingerprint},
    ${JSON.stringify(accounts)}::jsonb)`)
}

const Release = z.strictObject({
  fingerprint: z.string(),
  sealed: z.string(),
  context: z.tuple([z.uuid(), z.uuid(), GoogleProvider, z.string().nullable()]),
})
export async function nextRelease(tx: Tx, deliver: boolean) {
  const result = await tx.execute(sql`SELECT app.google_release_next(${deliver}) AS value`)
  return Release.nullable().parse(result.rows[0]?.value)
}
export async function released(tx: Tx, fingerprint: string) {
  await tx.execute(sql`SELECT app.google_released(${fingerprint})`)
}

export async function register(
  tx: Tx,
  s: Scope,
  provider: LoginPurpose,
  id: string,
  digest: string,
  sealed: string,
) {
  await tx.execute(sql`SELECT app.register_google(${s.site},${provider},${id},${digest},${sealed})`)
}
export async function renew(
  tx: Tx,
  s: Scope,
  provider: LoginPurpose,
  id: string,
  digest: string,
  sealed: string,
) {
  await tx.execute(sql`SELECT app.renew_google(${s.site},${provider},${id},${digest},${sealed})`)
}
export async function change(tx: Tx, s: Scope, input: GoogleChange) {
  await tx.execute(
    sql`SELECT app.change_google(${s.site},${input.provider},${input.account},${input.label},${input.shared})`,
  )
}
export async function list(tx: Tx, s: Scope, provider: GoogleProvider) {
  const result = await tx.execute(sql`SELECT app.google_accounts(${s.site},${provider}) AS items`)
  return z.array(GoogleAccount).parse(result.rows[0]?.items)
}
export async function use(tx: Tx, s: Scope, login: Forget, source?: string) {
  const result = await tx.execute(
    sql`SELECT app.use_google(${s.site},${login.provider},${login.account},${source ?? null}) AS value`,
  )
  return z.string().parse(result.rows[0]?.value)
}
export async function source(tx: Tx, s: Scope, provider: GoogleProvider, id: string) {
  const result = await tx.execute(sql`SELECT app.google_source(${s.site},${provider},${id}) AS value`)
  return z
    .strictObject({ account: z.uuid(), target: z.string().min(1).max(500) })
    .nullable()
    .parse(result.rows[0]?.value)
}
export async function bind(tx: Tx, s: Scope, login: Forget, source: string) {
  await tx.execute(sql`SELECT data.bind_google(${s.site},${login.provider},${login.account},${source})`)
}
export async function forget(tx: Tx, s: Scope, input: Forget) {
  const result = await tx.execute(
    sql`SELECT app.forget_google(${s.site},${input.provider},${input.account}) AS ok`,
  )
  return result.rows[0]?.ok === true
}

export const canSaveInspections = files.includes('inspection_write.sql')
export async function inspectionAuthority(tx: Tx, s: Scope, id: string) {
  const r = await tx.execute(
    sql`SELECT data.inspection_authority(${s.site},${id}) AS stamp, floor(extract(epoch FROM clock_timestamp())*1000)::float8 AS time`,
  )
  return z
    .strictObject({ stamp: Version.shape.accessRevision.nullable(), time: z.int().positive() })
    .parse(r.rows[0])
}
export async function inspections(tx: Tx, s: Scope, id: string) {
  const r = await tx.execute(sql`SELECT data.list_inspections(${s.site},${id}) AS value`)
  return z.array(SavedInspection).max(200).nullable().parse(r.rows[0]?.value)
}
export async function saveInspections(
  tx: Tx,
  s: Scope,
  id: string,
  stamp: string,
  started: number,
  items: { url: string; observation?: IndexObservation }[],
  issue: SourceFailure | null,
) {
  if (!canSaveInspections) return false
  const r = await tx.execute(
    sql`SELECT data.save_inspections(${s.site},${id},${stamp},${started},${JSON.stringify(items)}::jsonb,${issue}) AS ok`,
  )
  return r.rows[0]?.ok === true
}
