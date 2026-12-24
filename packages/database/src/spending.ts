import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  AccessDecisionResult,
  AccessReceipt,
  MySpending,
  SpendingRequestList,
  type SpendingAsk,
  type SpendingDecision,
} from '@crawlfoundry/contracts/access-requests'
import type { Spending } from '@crawlfoundry/contracts/organization'
import { Failure } from './access-requests.ts'
import type { Tx } from './connection.ts'

// Stored in billing.budget like every other limit: 0 may not spend, the
// largest integer is without a limit.
export function spendCents(value: Spending) {
  if (value.mode === 'limited') return value.maximumCents
  return value.mode === 'none' ? 0 : 2147483647
}
async function read<S extends z.ZodType>(tx: Tx, schema: S, statement: SQL): Promise<z.output<S>> {
  return schema.parse((await tx.execute(statement)).rows[0]?.value)
}
// What the current person has left this month, null without a personal limit.
export const remaining = (tx: Tx) =>
  read(
    tx,
    z.coerce.number().int().nullable(),
    sql`SELECT (SELECT * FROM billing.member_remaining()) AS value`,
  )
export const mine = (tx: Tx, team: OrganizationId, expected: string) =>
  read(tx, MySpending, sql`SELECT app.my_spending(${team},${expected}) AS value`)
export const ask = (tx: Tx, team: OrganizationId, expected: string, input: SpendingAsk) =>
  read(
    tx,
    z.union([AccessReceipt, Failure]),
    sql`SELECT app.request_spending(${team},${expected},${input.maximumCents}::integer,${input.reason ?? null}::text) AS value`,
  )
export const requests = (tx: Tx, team: OrganizationId, expected: string) =>
  read(tx, SpendingRequestList, sql`SELECT app.spending_requests(${team},${expected}) AS value`)
export const decide = (
  tx: Tx,
  team: OrganizationId,
  expected: string,
  request: string,
  decision: SpendingDecision,
) =>
  read(
    tx,
    z.union([AccessDecisionResult, Failure]),
    decision.decision === 'approve'
      ? sql`SELECT app.decide_spending_request(${team},${expected},${decision.revision}::integer,${request}::uuid,${spendCents(decision.spending)}::integer,NULL) AS value`
      : sql`SELECT app.decide_spending_request(${team},${expected},NULL,${request}::uuid,NULL,${decision.reason ?? null}::text) AS value`,
  )
