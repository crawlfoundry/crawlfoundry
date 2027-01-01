import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { ActivityGroup, Trigger } from '@crawlfoundry/contracts/activity'
import type { ReportPeriod } from '@crawlfoundry/contracts/periods'
import { StorageError, type Tx } from './connection.ts'

// What a connection reads of its organization (team_opening.sql).
const count = z.int().nonnegative()
async function known<S extends z.ZodType>(tx: Tx, schema: S, query: SQL) {
  const { rows } = await tx.execute(sql`SELECT ${query} AS value`)
  const value = rows[0]?.value
  if (value === null || value === undefined) throw new StorageError('forbidden')
  return schema.parse(value)
}

// Without fields the organization has no prepaid balance.
const Balance = z.strictObject({
  availableCents: count.optional(),
  reservedCents: count.optional(),
})
export const balance = (tx: Tx, team: OrganizationId) =>
  known(tx, Balance, sql`billing.team_balance(${team})`)
const Limit = z.strictObject({
  domain: z.string().nullable(),
  unit: z.enum(['cents', 'jobs', 'pages']),
  period: z.enum(['daily', 'monthly', 'lifetime', 'parallel']),
  maximum: count,
  used: count,
})
export const limits = (tx: Tx, team: OrganizationId) =>
  known(
    tx,
    z.array(z.union([Limit, Limit.omit({ domain: true }).extend({ customer: z.uuid() })])),
    sql`billing.team_limits(${team}) || billing.team_customer_limits(${team})`,
  )

export type ActivityQuery = {
  zone: string
  period: ReportPeriod
  workspaceId?: string
  term?: string
  group?: ActivityGroup
  by?: Trigger['by']
  after?: { at: number; key: string }
  // One row more tells that another page follows.
  limit: number
}
const ActivityRow = z.strictObject({
  id: z.uuid(),
  at: z.int().positive(),
  group: ActivityGroup,
  event: z.string(),
  workspaceId: z.uuid(),
  status: z.string().nullable(),
  number: z.int().positive().nullable(),
  trigger: Trigger,
})
export type ActivityRow = z.infer<typeof ActivityRow>
export const activity = (tx: Tx, team: OrganizationId, query: ActivityQuery) =>
  known(
    tx,
    z.strictObject({ total: count, rows: z.array(ActivityRow) }),
    sql`app.activity_list(${team},${JSON.stringify(query)}::jsonb)`,
  )

const Person = z.strictObject({
  id: z.uuid(),
  name: z.string().nullable(),
  role: z.enum(['owner', 'admin', 'member']),
  level: z.enum(['manage', 'edit', 'read', 'customer']),
  sites: z.array(z.uuid()),
})
export const people = (tx: Tx, team: OrganizationId) =>
  known(tx, z.array(Person), sql`app.team_people(${team})`)

export async function whole(
  tx: Tx,
  team: OrganizationId,
  area: 'team' | 'actions',
  right: 'read' | 'run',
) {
  return known(tx, z.boolean(), sql`app.whole_connection(${team},${area},${right})`)
}
export const records = (
  tx: Tx,
  team: OrganizationId,
  part: 'members' | 'modules' | 'installations' | 'closures',
) => known(tx, z.array(z.unknown()), sql`app.program_team(${team},${part})`)
