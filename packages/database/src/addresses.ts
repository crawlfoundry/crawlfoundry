import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { Resolved, WorkspaceNumbers, type ResolveQuery } from '@crawlfoundry/contracts/addresses'
import { OrgSlug, SlugWindow, WorkspaceSlug } from '@crawlfoundry/contracts/slugs'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Slugs of the caller's organizations and authorized workspaces (address_slugs.sql).
export const Slugs = z.strictObject({
  organizations: z.record(z.string(), OrgSlug),
  sites: z.record(z.string(), WorkspaceSlug),
  organizationWindows: z.record(z.string(), SlugWindow),
  siteWindows: z.record(z.string(), SlugWindow),
})
export async function slugs(tx: Tx) {
  const result = await tx.execute(sql`SELECT app.address_slugs() AS value`)
  return Slugs.parse(result.rows[0]?.value)
}
export async function numbers(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.workspace_numbers(${s.site}) AS value`)
  return WorkspaceNumbers.parse(result.rows[0]?.value)
}
export async function resolve(tx: Tx, query: ResolveQuery) {
  const org = 'org' in query ? query.org : null
  const ws = 'ws' in query ? query.ws : null
  const job = 'job' in query ? query.job : null
  const operation = 'operation' in query ? query.operation : null
  const result = await tx.execute(
    sql`SELECT app.resolve_address(${org},${ws},${job}::integer,${operation}::uuid) AS value`,
  )
  return Resolved.nullable().parse(result.rows[0]?.value ?? null)
}
const Outcome = z.enum(['ok', 'conflict', 'invalid_request', 'limit_reached'])
export async function renameOrganization(tx: Tx, team: OrganizationId, slug: string) {
  const result = await tx.execute(sql`SELECT app.rename_organization_slug(${team},${slug}) AS value`)
  return Outcome.parse(result.rows[0]?.value)
}
export async function renameWorkspace(tx: Tx, s: Scope, slug: string) {
  const result = await tx.execute(sql`SELECT app.rename_workspace_slug(${s.site},${slug}) AS value`)
  return Outcome.parse(result.rows[0]?.value)
}
