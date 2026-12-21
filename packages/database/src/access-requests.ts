import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  AccessContact,
  AccessDecisionResult,
  AccessNoticeRead,
  AccessNotices,
  AccessReceipt,
  AccessRequestList,
  type AccessAsk,
  type AccessDecision,
  type AccessRequestInput,
} from '@crawlfoundry/contracts/access-requests'
import type { Tx } from './connection.ts'

// Members ask for more access. Every function checks the live session and the
// organization stamp (expected) itself. Agent grants and API keys never pass.
export const Failure = z.strictObject({
  error: z.enum(['forbidden', 'not_found', 'conflict', 'rate_limited', 'limit_reached']),
})
export type Failure = z.infer<typeof Failure>
async function read<S extends z.ZodType>(tx: Tx, schema: S, statement: SQL): Promise<z.output<S>> {
  return schema.parse((await tx.execute(statement)).rows[0]?.value)
}
export const contact = (tx: Tx, team: OrganizationId, expected: string, ask: AccessAsk) =>
  read(
    tx,
    z.union([AccessContact, Failure]),
    sql`SELECT app.access_request_contact(${team},${expected},${JSON.stringify(ask.target)}::jsonb,${ask.level}) AS value`,
  )
export const ask = (tx: Tx, team: OrganizationId, expected: string, input: AccessRequestInput) =>
  read(
    tx,
    z.union([AccessReceipt, Failure]),
    sql`SELECT app.request_access(${team},${expected},${JSON.stringify(input.target)}::jsonb,${input.level},${input.reason ?? null}::text) AS value`,
  )
export const list = (tx: Tx, team: OrganizationId, expected: string) =>
  read(tx, AccessRequestList, sql`SELECT app.access_requests(${team},${expected}) AS value`)
export const decide = (
  tx: Tx,
  team: OrganizationId,
  expected: string,
  request: string,
  decision: AccessDecision,
) =>
  read(
    tx,
    z.union([AccessDecisionResult, Failure]),
    sql`SELECT app.decide_access_request(${team},${expected},${decision.decision === 'approve' ? decision.revision : null}::integer,
      ${request}::uuid,${JSON.stringify(decision)}::jsonb) AS value`,
  )
export const notices = (tx: Tx) =>
  read(tx, AccessNotices, sql`SELECT app.access_request_notices() AS value`)
export const markRead = (tx: Tx, ids: string[]) => {
  const valid = AccessNoticeRead.parse({ ids })
  return read(
    tx,
    z.int().min(0),
    sql`SELECT app.read_access_request_notices(ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(valid.ids)}::jsonb))::uuid[]) AS value`,
  )
}
