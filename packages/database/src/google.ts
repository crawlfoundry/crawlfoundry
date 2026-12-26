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
  type GoogleProvider,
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
const Pending = GoogleDraft.extend({
  provider: LoginPurpose,
  site: WorkspaceId,
  org: OrganizationId,
  stamp: Version.shape.accessRevision,
  renews: z.uuid().optional(),
})
export async function finish(tx: Tx, digest: string) {
  const result = await tx.execute(sql`SELECT app.finish_google(${digest}) AS value`)
  return Pending.nullable().parse(result.rows[0]?.value)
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
