import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { ConnectionOverview } from '@crawlfoundry/contracts/connections'
import { WorkspaceId, type OrganizationId } from '@crawlfoundry/contracts/access'
import {
  Preferences,
  Settings,
  Reader,
  TrackingDefaults,
  type AccessRequest,
} from '@crawlfoundry/contracts/settings'
import { StorageError, type Tx } from './connection.ts'
import type { Scope } from './access.ts'

export async function connections(tx: Tx, team: OrganizationId, search: string) {
  const result = await tx.execute(sql`SELECT app.service_overview(${team},${search}) AS value`)
  return ConnectionOverview.shape.items.parse(result.rows[0]?.value)
}

const BaseSettings = Settings.omit({ tracking: true, domain: true, canCorrectDomain: true })
export async function preferences(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.preferences(${s.site}) AS value`)
  const value = result.rows[0]?.value
  if (!value) throw new StorageError('forbidden')
  return BaseSettings.parse(value)
}

export async function options(tx: Tx, s: Scope) {
  const result = await tx.execute(
    sql`SELECT app.preferences(${s.site}) || app.domain_options(${s.site}) ||
      jsonb_build_object('tracking',data.tracking_defaults(${s.site})) AS value`,
  )
  const value = result.rows[0]?.value
  if (!value) throw new StorageError('forbidden')
  return Settings.parse(value)
}
// Whether the caller may change what everybody relies on, such as the profile. Preferences
// belong to a person, so this also answers for a connection (content_opening.sql).
export async function manages(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.may_manage(${s.site}) AS value`)
  return z.boolean().parse(result.rows[0]?.value)
}
// Whether the person is the operator of the installation and may set up a
// missing data provider in place (blocked_contact.sql).
const ProviderContact = z.strictObject({ operator: z.boolean() })
export async function providerContact(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.provider_contact(${s.site}) AS value`)
  const value: unknown = result.rows[0]?.value
  if (!value) throw new StorageError('forbidden')
  return ProviderContact.parse(value)
}
// Whom a blocked fetch names: the operator for a missing provider, a person who
// may grant the right to buy otherwise. Null for keys, agents and the operator.
const BlockedContact = z
  .strictObject({ name: z.string().min(1).max(150), kind: z.enum(['operator', 'admin']) })
  .nullable()
export async function blockedContact(tx: Tx, s: Scope, reason: 'provider' | 'rights') {
  const result = await tx.execute(sql`SELECT app.blocked_contact(${s.site},${reason}) AS value`)
  return BlockedContact.parse(result.rows[0]?.value ?? null)
}
// The same record without the figures only a person sees (website_opening.sql).
export async function crawlDefaults(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT data.crawl_settings(${s.site}) AS value`)
  const value = result.rows[0]?.value
  if (!value) throw new StorageError('forbidden')
  return Preferences.parse(value)
}
export async function save(tx: Tx, s: Scope, p: Preferences) {
  return (await store(tx, s, p)) ? options(tx, s) : undefined
}
// False after a change in between.
export async function store(tx: Tx, s: Scope, p: Preferences) {
  const result = await tx.execute(
    sql`SELECT app.save_preferences(${s.site},${p.revision},${p.name},${p.market},${p.language},${p.pageLimit},${JSON.stringify(p.crawl)}::jsonb) AS saved`,
  )
  return result.rows[0]?.saved === true
}
export async function trackingDefaults(tx: Tx, site: string) {
  const result = await tx.execute(sql`SELECT data.tracking_defaults(${site}) AS value`)
  return TrackingDefaults.parse(result.rows[0]?.value)
}

export async function saveTracking(tx: Tx, s: Scope, value: TrackingDefaults, expected?: number) {
  const { device, place, depth, excludeTerms, revision } = value
  const result = await tx.execute(
    sql`SELECT app.save_tracking(${s.site},${revision},${device},${place},${depth},
      ${sql.param(excludeTerms)}::text[],${expected ?? null}::integer) AS saved`,
  )
  return result.rows[0]?.saved === true
}

export async function correctDomain(tx: Tx, s: Scope, revision: number, domain: string) {
  const result = await tx.execute(
    sql`SELECT app.correct_domain(${s.site},${revision},${domain}) AS saved`,
  )
  return result.rows[0]?.saved === true
}

export async function register(tx: Tx, s: Scope, domain: string) {
  const result = await tx.execute(
    sql`SELECT app.add_offline_site(${s.site},${s.org},${domain}) AS value`,
  )
  return z
    .union([
      z.strictObject({ workspaceId: WorkspaceId }),
      z.strictObject({ error: z.enum(['conflict', 'limit_reached']) }),
    ])
    .parse(result.rows[0]?.value)
}
export async function readers(tx: Tx, s: Scope) {
  const result = await tx.execute(
    sql`SELECT id,kind,client,resource,expires,market,measurements,used FROM app.reader_connections(${s.site})`,
  )
  return {
    workspaceId: s.site,
    readers: result.rows.map(({ id, kind, client, resource, expires, market, measurements, used }) =>
      Reader.parse({
        workspaceId: s.site,
        id,
        kind,
        client,
        resource,
        expires: expires === null ? null : Number(expires),
        lastUsed: used === null ? null : Number(used),
        scope: market === true ? 'audit:read market:read' : 'audit:read',
        ...(measurements !== null && { measurements }),
        maximumCents: 0,
      }),
    ),
  }
}
export const Issuance = z.union([
  z.strictObject({ id: z.uuid(), expires: z.int().positive().nullable() }),
  z.strictObject({ error: z.enum(['conflict', 'limit_reached']) }),
])
export function resourceFor(origin: string, kind: AccessRequest['kind']) {
  if (new URL(origin).origin !== origin) throw new Error('Invalid origin')
  return origin + (kind === 'mcp' ? '/mcp' : '/api/v1')
}
export async function issue(tx: Tx, s: Scope, request: AccessRequest, resource: string, hash: string) {
  const args = sql`${s.actor},${s.site},${request.kind},${request.client},${resource},${hash},${request.requestId}`
  const market = request.scope === 'audit:read market:read'
  const result = await tx.execute(
    request.measurements
      ? sql`SELECT app.issue_measurement_reader(${args},${request.domain},${market},${JSON.stringify(request.measurements)}::jsonb) AS value`
      : market
        ? sql`SELECT app.issue_market_reader(${args},${request.domain}) AS value`
        : sql`SELECT app.issue_reader(${args}) AS value`,
  )
  const issued = Issuance.parse(result.rows[0]?.value)
  if ('error' in issued || request.lifetimeDays === undefined) return issued
  const limited = await tx.execute(
    sql`SELECT app.limit_reader(${s.site},${issued.id},${request.lifetimeDays}) AS expires`,
  )
  return { id: issued.id, expires: z.int().positive().parse(Number(limited.rows[0]?.expires)) }
}
// Records use of the presented key. The database coarsens writes to one per minute.
export async function touch(tx: Tx) {
  await tx.execute(sql`SELECT app.touch_reader()`)
}
export async function revoke(tx: Tx, s: Scope, id: string) {
  return (
    (await tx.execute(sql`SELECT app.revoke_reader(${s.site},${id}) AS revoked`)).rows[0]?.revoked ===
    true
  )
}
