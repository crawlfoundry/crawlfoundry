import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { AgentArea, AgentRight } from '@crawlfoundry/contracts/agent/common'
import {
  Connection,
  ConnectionActivity,
  ConnectionList,
  ConnectRequest,
  ConnectionTarget,
  type ConnectionPreset,
  type ChangeConnection,
  type ConnectionScope,
} from '@crawlfoundry/contracts/agent/connections'
import { OrgSlug, WorkspaceSlug } from '@crawlfoundry/contracts/slugs'
import type { Tx } from './connection.ts'

// Connections of programs (agent_connections.sql). Every function checks the
// owner, the customer and the websites again.
const Refused = z.strictObject({ error: z.enum(['not_found', 'conflict', 'limit_reached', 'expired']) })
const Written = z.union([Refused, Connection])
export type ConnectionRequest = ConnectionScope & {
  preset: ConnectionPreset
  lifetimeDays: number | null
}
// The titles of the capabilities join at the server, which knows them.
const RecordedActivity = ConnectionActivity.extend({
  changes: z.array(ConnectionActivity.shape.changes.element.omit({ title: true })),
})
const value = async (tx: Tx, query: ReturnType<typeof sql>): Promise<unknown> =>
  (await tx.execute(query)).rows[0]?.value

const Overview = ConnectionList.omit({ organizationId: true }).extend({
  customers: ConnectionTarget.shape.customers,
})
export async function list(tx: Tx, team: OrganizationId) {
  return Overview.parse(await value(tx, sql`SELECT app.connection_overview(${team}) AS value`))
}
export async function targets(tx: Tx) {
  return z.array(ConnectionTarget).parse(await value(tx, sql`SELECT app.connection_targets() AS value`))
}
// The owners to ask in the organizations where this person is none.
export async function owners(tx: Tx) {
  return ConnectRequest.shape.helpers.parse(
    await value(tx, sql`SELECT app.connection_owners() AS value`),
  )
}
export async function create(
  tx: Tx,
  team: OrganizationId,
  input: ConnectionRequest & { kind: 'mcp' | 'api'; requestId: string },
  key: { resource: string; hash: string },
) {
  return Written.parse(
    await value(
      tx,
      sql`SELECT app.create_connection(${team},${JSON.stringify(input)}::jsonb,${key.resource},${key.hash}) AS value`,
    ),
  )
}
export async function change(
  tx: Tx,
  team: OrganizationId,
  id: string,
  input: ChangeConnection & { preset?: ConnectionPreset },
) {
  return Written.parse(
    await value(
      tx,
      sql`SELECT app.change_connection(${team},${id}::uuid,${JSON.stringify(input)}::jsonb) AS value`,
    ),
  )
}
export async function end(tx: Tx, team: OrganizationId, id: string) {
  return (await value(tx, sql`SELECT app.end_connection(${team},${id}::uuid) AS value`)) === true
}
export async function activity(tx: Tx, team: OrganizationId, id: string, since: number) {
  return RecordedActivity.nullable().parse(
    await value(tx, sql`SELECT app.connection_activity(${team},${id}::uuid,${since}::bigint) AS value`),
  )
}
// Whether this call of a connection may ask for its organization.
export async function reachesTeam(tx: Tx, team: OrganizationId) {
  return (await value(tx, sql`SELECT app.grant_opens_team(${team},NULL) AS value`)) === true
}
const Opened = z.strictObject({
  connection: Connection,
  organization: OrgSlug,
  sites: z.record(z.string(), WorkspaceSlug),
})
// The connection of this call. wanted: the only website it asks for, by ID or domain.
export async function open(tx: Tx, wanted?: string) {
  return Opened.nullable().parse(
    await value(tx, sql`SELECT app.open_connection(${wanted ?? null}) AS value`),
  )
}
export async function note(
  tx: Tx,
  call: {
    site: WorkspaceId | null
    area: AgentArea
    right: AgentRight
    capability: string
    outcome: string
    milliseconds: number
    requestId: string
  },
) {
  await tx.execute(
    sql`SELECT app.note_call(${call.site}::uuid,${call.area},${call.right},${call.capability},${call.outcome},${call.milliseconds}::integer,${call.requestId}::uuid)`,
  )
}
// The answer of a person to a program that signs in with the scope mcp.
const Approved = z.union([
  Refused,
  z.strictObject({
    connection: Connection,
    redirect_uri: z.string().min(1).max(512),
    state: z.string().nullable(),
  }),
])
export async function approve(
  tx: Tx,
  team: OrganizationId,
  input: ConnectionRequest,
  secret: { request: string; salt: string; code: string; until: number },
) {
  return Approved.parse(
    await value(
      tx,
      sql`SELECT app.oauth_connect_request(${secret.request},${team},${JSON.stringify(input)}::jsonb,${secret.salt},${secret.code},${secret.until}::bigint) AS value`,
    ),
  )
}
