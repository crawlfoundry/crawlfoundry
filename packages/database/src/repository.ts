import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { PackageId, Site } from '@crawlfoundry/contracts/access'
import { AgentRunId, Instruction, ProposalId } from '@crawlfoundry/contracts/agents'
import {
  PublicationState,
  RepositoryConnection,
  RepositorySettings,
} from '@crawlfoundry/contracts/repository'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

const hex = z.string().regex(/^[a-f0-9]{64}$/)
const sha = z.string().regex(/^[a-f0-9]{40}$/)
const id = z.int().positive()
const publication = z.strictObject({
  state: PublicationState.exclude(['stale']),
  operationKey: z.uuid(),
  expiresAt: id,
  base: sha,
  head: sha,
  diffDigest: hex,
  ticketHash: hex,
  pullNumber: id.nullable(),
  previewId: id.nullable(),
  mergeCommit: sha.nullable(),
  current: z.boolean(),
  recoverable: z.boolean(),
})
const context = z.strictObject({
  connection: RepositoryConnection,
  domain: Site.shape.domain,
  packageId: PackageId,
  proposalId: ProposalId,
  runId: AgentRunId,
  summary: z.string().max(4000),
  instruction: Instruction,
  digest: hex,
  publication: publication.nullable(),
})
export type RepositoryContext = z.infer<typeof context>
export type Publication = z.infer<typeof publication>
export type Intent =
  | { state: 'draft_pending' | 'draft'; ticketHash: string }
  | { state: 'merge_pending'; previewId: number }
export type Transition =
  | ({ state: 'review' } & Omit<
      Publication,
      'state' | 'current' | 'recoverable' | 'previewId' | 'mergeCommit'
    >)
  | Intent
  | { state: 'draft'; pullNumber: number }
  | { state: 'merged'; mergeCommit: string }
  | { state: 'verified'; deploymentId: number }
  | { state: 'stale' }

export async function settings(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.repository_settings(${s.site}) AS value`)
  return RepositorySettings.parse(result.rows[0]?.value)
}

export async function change(
  tx: Tx,
  s: Scope,
  revision: number,
  connection: RepositoryConnection | null,
) {
  const result = await tx.execute(sql`SELECT app.set_repository(${s.site},${revision},
    ${connection ? JSON.stringify(connection) : null}::jsonb) AS value`)
  return RepositorySettings.nullable().parse(result.rows[0]?.value)
}

export async function read(tx: Tx, s: Scope, task: PackageId) {
  const result = await tx.execute(sql`SELECT data.repository_context(${s.site},${task}) AS value`)
  return context.nullable().parse(result.rows[0]?.value)
}

export async function move(tx: Tx, s: Scope, ctx: RepositoryContext, event: Transition) {
  const p = ctx.publication
  const result = await tx.execute(sql`SELECT data.repository_move(${s.site},${ctx.packageId},
    ${ctx.digest},${p?.operationKey ?? null},${p?.state ?? null},${JSON.stringify(event)}::jsonb) AS ok`)
  return result.rows[0]?.ok === true
}
