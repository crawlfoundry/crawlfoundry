import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { StoredAppearance } from '@crawlfoundry/contracts/account'
import { Directory } from '@crawlfoundry/contracts/organization'
import { Site, WorkspaceId, OrganizationId } from '@crawlfoundry/contracts/access'
import { StorageError, identifier, type Tx } from './connection.ts'
import { Slugs } from './addresses.ts'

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
  // Readable address parts. Only the session payload carries them (ADR 0010).
  slug: Site.shape.slug,
  slugWindow: Site.shape.slugWindow,
  orgSlug: Site.shape.orgSlug,
})
export type Scope = z.infer<typeof scopeShape>
const Archive = z.strictObject({ sites: z.array(WorkspaceId), organizations: z.array(OrganizationId) })
export function site(scope: Scope): Site {
  return {
    workspaceId: scope.site,
    organizationId: scope.org,
    organization: scope.organization,
    domain: scope.domain,
    revision: scope.revision,
    accessRevision: scope.stamp,
    canStart: scope.writable,
    ...(scope.slug && { slug: scope.slug }),
    ...(scope.slugWindow && { slugWindow: scope.slugWindow }),
    ...(scope.orgSlug && { orgSlug: scope.orgSlug }),
  }
}
export async function listScopes(tx: Tx, id?: WorkspaceId) {
  const result =
    await tx.execute(sql`SELECT actor,binding,site,org,customer,domain,organization,stamp,writable,revision
    FROM app.sites(${id ?? null}::uuid)`)
  return z.array(scopeShape).parse(result.rows)
}
// Everyone who sees a price has to know who pays, not only the operator.
export const directoryRow = sql`app.directory()||CASE app.supply_source('data')
  WHEN 'connect' THEN '{"linked":true}'::jsonb
  WHEN 'cloud' THEN '{"linked":"cloud"}'::jsonb ELSE '{}'::jsonb END`
// app.sites is already authorized and ordered. Keep the directory even for
// customer and finance sessions which have no site at all.
export async function sessionScope(tx: Tx, purpose: 'directory' | 'revisions' = 'directory') {
  // Revision signals never expose addresses. They still resolve the current
  // directory, policy and site memberships inside their own fresh snapshot.
  const slugs = purpose === 'directory' ? sql`app.address_slugs()` : sql`NULL`
  const archive = purpose === 'directory' ? sql`app.archive_scope()` : sql`NULL`
  const result =
    await tx.execute(sql`SELECT ${directoryRow} AS directory,app.personal_appearance() AS appearance,
    app.header_balance_hidden() AS balance_hidden,app.ai_hidden() AS ai_hidden,
    coalesce((SELECT jsonb_agg(s ORDER BY s.organization,s.domain,s.site)
      FROM app.sites(NULL) s),'[]'::jsonb) AS scopes,${slugs} AS slugs,${archive} AS archive`)
  const row = result.rows[0]
  if (!row?.directory) throw new StorageError('forbidden')
  const directory = Directory.parse(row.directory)
  const scopes = z.array(scopeShape).parse(row.scopes)
  const appearance = StoredAppearance.nullable().parse(row.appearance)
  const balanceHidden = row.balance_hidden === true
  const aiHidden = row.ai_hidden === true
  if (purpose === 'revisions') return { directory, scopes, appearance, balanceHidden, aiHidden }
  const names = Slugs.parse(row.slugs)
  const archived = Archive.parse(row.archive)
  return {
    directory: {
      ...directory,
      organizations: directory.organizations.map((o) => {
        const slug = names.organizations[o.organizationId]
        return {
          ...o,
          ...(slug && { slug }),
          slugWindow: names.organizationWindows[o.organizationId],
          ...(archived.organizations.includes(o.organizationId) && { archived: true as const }),
        }
      }),
    },
    scopes: scopes.map((s) => {
      const slug = names.sites[s.site]
      const orgSlug = names.organizations[s.org]
      return {
        ...s,
        ...(slug && { slug }),
        ...(orgSlug && { orgSlug }),
        slugWindow: names.siteWindows[s.site],
      }
    }),
    appearance,
    balanceHidden,
    aiHidden,
    archived: new Set(archived.sites),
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
