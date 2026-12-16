import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { StoredAppearance } from '@crawlfoundry/contracts/account'
import { Directory } from '@crawlfoundry/contracts/organization'
import { Site, WorkspaceId, OrganizationId } from '@crawlfoundry/contracts/access'
import { StorageError, identifier, type Tx } from './connection.ts'

const scopeShape = z.strictObject({
  actor: identifier,
  binding: identifier,
  site: WorkspaceId,
  org: OrganizationId,
  customer: z.uuid(),
  domain: Site.shape.domain,
  organization: Site.shape.organization,
  stamp: Site.shape.accessRevision,
  writable: z.boolean(),
  revision: Site.shape.revision,
})
export type Scope = z.infer<typeof scopeShape>
export function site(scope: Scope): Site {
  return {
    workspaceId: scope.site,
    organizationId: scope.org,
    organization: scope.organization,
    domain: scope.domain,
    revision: scope.revision,
    accessRevision: scope.stamp,
    canStart: scope.writable,
  }
}
export async function listScopes(tx: Tx, id?: WorkspaceId) {
  const result =
    await tx.execute(sql`SELECT actor,binding,site,org,customer,domain,organization,stamp,writable,revision
    FROM app.sites(${id ?? null}::uuid)`)
  return z.array(scopeShape).parse(result.rows)
}
// app.sites is already authorized and ordered. Keep the directory even for
// customer and finance sessions which have no site at all.
export async function sessionScope(tx: Tx) {
  const result =
    await tx.execute(sql`SELECT app.directory() AS directory,app.personal_appearance() AS appearance,
    coalesce((SELECT jsonb_agg(s ORDER BY s.organization,s.domain,s.site)
      FROM app.sites(NULL) s),'[]'::jsonb) AS scopes`)
  const row = result.rows[0]
  if (!row?.directory) throw new StorageError('forbidden')
  return {
    directory: Directory.parse(row.directory),
    scopes: z.array(scopeShape).parse(row.scopes),
    appearance: StoredAppearance.nullable().parse(row.appearance),
  }
}
export async function bind(tx: Tx, s: Scope, action: 'read' | 'start') {
  if (action === 'start' && !s.writable) throw new StorageError('forbidden')
  const pin = action === 'start' ? sql`,app.pin_site_for_work(${s.site},${s.stamp})` : sql``
  await tx.execute(sql`SELECT set_config('cf.site',${s.site},true),set_config('cf.org',${s.org},true),
   set_config('cf.actor',${s.actor},true),set_config('cf.action',${action},true),set_config('cf.stamp',${s.stamp},true)${pin}`)
}
export async function changed(tx: Tx, workspaceId: WorkspaceId) {
  const result = await tx.execute(sql`SELECT app.changed(${workspaceId}) AS revision`)
  return Site.shape.revision.parse(result.rows[0]?.revision)
}
