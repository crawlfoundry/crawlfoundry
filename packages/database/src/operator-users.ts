import { randomInt } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  OperatorCredited,
  OperatorOrganizations,
  OperatorUser,
  OperatorUsers,
  type OperatorCredit,
  type OperatorInvite,
  type OperatorOrganizationSearch,
  type OperatorUserChange,
  type OperatorUserSearch,
} from '@crawlfoundry/contracts/operator-users'
import type { Database, Tx } from './connection.ts'
import { spendCents } from './spending.ts'

const Failure = z.strictObject({
  error: z.enum([
    'forbidden',
    'not_found',
    'conflict',
    'duplicate',
    'rate_limited',
    'limit_reached',
    'mail_unavailable',
  ]),
})
export type Failure = z.infer<typeof Failure>
async function read<S extends z.ZodType>(tx: Tx, schema: S, statement: SQL): Promise<z.output<S>> {
  return schema.parse((await tx.execute(statement)).rows[0]?.value ?? null)
}

// Null for everyone but the operator.
export const users = (tx: Tx, search: OperatorUserSearch) =>
  read(
    tx,
    OperatorUsers.nullable(),
    sql`SELECT app.operator_users(${search.term ?? null},${search.state ?? null},
      ${search.sort ?? 'name'},${search.descending ?? false},${search.page}) AS value`,
  )
export const user = (tx: Tx, id: string) =>
  read(
    tx,
    OperatorUser.nullable(),
    sql`SELECT app.operator_user(${id})||jsonb_build_object('factor',app.operator_factor(${id})) AS value`,
  )
export const organizations = (tx: Tx, search: OperatorOrganizationSearch) =>
  read(
    tx,
    OperatorOrganizations.nullable(),
    sql`SELECT app.operator_organizations(${search.term ?? null},${search.sort ?? 'name'},
      ${search.descending ?? false},${search.page}) AS value`,
  )

const Contact = z.strictObject({ email: z.string(), name: z.string() })
type Change = Exclude<OperatorUserChange, { action: 'delete' | 'resetFactor' }>
export const change = (tx: Tx, id: string, revision: number, input: Change, ticket: string | null) =>
  read(
    tx,
    z.union([Contact, Failure]),
    sql`SELECT app.operator_change(${id},${revision}::integer,${input.action},
      ${'reason' in input ? input.reason : null},${ticket}) AS value`,
  )
export const remove = (tx: Tx, id: string, revision: number, reason: string, email: string) =>
  read(
    tx,
    z.union([z.strictObject({ deleted: z.literal(true) }), Failure]),
    sql`SELECT app.operator_delete(${id},${revision}::integer,${reason},${email}) AS value`,
  )
export const clearFactor = (tx: Tx, id: string, revision: number, reason: string) =>
  read(
    tx,
    z.union([z.strictObject({ cleared: z.literal(true) }), Failure]),
    sql`SELECT app.operator_clear_factor(${id},${revision}::integer,${reason}) AS value`,
  )
export const invite = (tx: Tx, input: OperatorInvite, ticket: string) =>
  read(
    tx,
    z.union([z.strictObject({ expiresAt: z.int().positive(), organization: z.string() }), Failure]),
    sql`SELECT app.operator_invite(${input.organizationId},${input.email},${JSON.stringify(input.permission)}::jsonb,
      ${spendCents(input.spending ?? { mode: 'none' })}::integer,${ticket}) AS value`,
  )
export const credit = (tx: Tx, organizationId: string, input: OperatorCredit) =>
  read(
    tx,
    z.union([OperatorCredited, Failure]),
    sql`SELECT app.operator_credit(${organizationId},${input.requestId},${input.cents}::integer,${input.reason}) AS value`,
  )

// The person who holds the mailed link, without a session.
export const resetOpen = (db: Database, ticket: string) =>
  db.entry((tx) => read(tx, z.boolean(), sql`SELECT app.password_reset_open(${ticket}) AS value`))
// Only the hash of the new password reaches the database.
export async function resetPassword(db: Database, ticket: string, replacement: string) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const status = await db.entry((tx) =>
      read(
        tx,
        z.enum(['busy', 'done', 'gone']),
        sql`SELECT app.reset_password(${ticket},${replacement}) AS value`,
      ),
    )
    if (status !== 'busy') return status
    // Let pending logins finish, as a password change does.
    await delay(randomInt(20, 100))
  }
  return 'busy' as const
}
