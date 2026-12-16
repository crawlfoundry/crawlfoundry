import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, Prompt, type Answer } from '@crawlfoundry/contracts/documents'
import {
  VisibilityState,
  type VisibilityAction,
  type VisibilityOffer,
} from '@crawlfoundry/contracts/visibility'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { files } from './history.ts'

export const supported = files.includes('visibility_execution.sql')
type Schedule = Extract<VisibilityAction, { action: 'schedule' | 'pause' }>
type Run = Extract<VisibilityAction, { action: 'run' }>
const Ticket = z.strictObject({
  workspaceId: WorkspaceId,
  id: DocumentId,
  prompt: DocumentId,
  input: Prompt,
})
export type Ticket = z.infer<typeof Ticket>
export type Outcome =
  | Pick<Answer, 'response' | 'citations' | 'sources'>
  | 'invalid'
  | 'unavailable'
  | 'interrupted'
  | 'revoked'

export async function status(tx: Tx, s: Scope, prompt: DocumentId, offer: VisibilityOffer | null) {
  const r = await tx.execute(
    sql`SELECT data.visibility_status(${s.site},${prompt},${offer?.profile ?? null}) AS state`,
  )
  return VisibilityState.omit({ offer: true, issue: true }).nullable().parse(r.rows[0]?.state)
}
export async function schedule(tx: Tx, s: Scope, input: Schedule, offer: VisibilityOffer | null) {
  const enabled = input.action === 'schedule'
  const r = await tx.execute(sql`SELECT data.set_visibility_plan(
    ${s.site},${input.prompt},${input.version},${input.previous},${offer?.profile ?? null},${offer?.model ?? null},
    ${enabled ? input.days : null},${enabled ? input.runs : 0}) AS ok`)
  return r.rows[0]?.ok === true
}
export async function claim(tx: Tx, offer: VisibilityOffer, manual?: { scope: Scope; input: Run }) {
  const r = await tx.execute(sql`SELECT data.take_visibility(
    ${offer.profile},${offer.model},${manual?.scope.site ?? null},${manual?.input.prompt ?? null},
    ${manual?.input.version ?? null},${manual?.input.request ?? null}) AS ticket`)
  return Ticket.or(z.enum(['quota', 'busy', 'replay']))
    .nullable()
    .parse(r.rows[0]?.ticket)
}
export async function active(tx: Tx, id: DocumentId, profile: string) {
  const r = await tx.execute(sql`SELECT data.continue_visibility(${id},${profile}) AS ok`)
  return r.rows[0]?.ok === true
}
export async function finish(tx: Tx, id: DocumentId, profile: string, outcome: Outcome) {
  const r = await tx.execute(sql`SELECT data.finish_visibility(
    ${id},${profile},${typeof outcome === 'string' ? null : JSON.stringify(outcome)}::jsonb,
    ${typeof outcome === 'string' ? outcome : null}) AS ok`)
  return r.rows[0]?.ok === true
}
