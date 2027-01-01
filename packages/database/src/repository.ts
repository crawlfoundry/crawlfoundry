import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, PackageId, Site, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentId, AgentRunId, Instruction, ProposalId } from '@crawlfoundry/contracts/agents'
import {
  GithubAccounts,
  GithubGuest,
  GithubProject,
  PublicationReason,
  PublicationState,
  RepositoryConnection,
  RepositorySettings,
  type ProjectHint,
  type GithubAccount,
} from '@crawlfoundry/contracts/repository'
import { RepositoryFiles } from '@crawlfoundry/contracts/repository-source'
import type { Scope } from './access.ts'
import type { Database, Principal, Tx } from './connection.ts'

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
  outdated: z.boolean().optional(),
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
  // Files of an agent. Without them the branch must already exist.
  change: z
    .strictObject({ repositoryId: id, base: sha, createdAt: id, files: RepositoryFiles })
    .optional(),
  // Why the previous approval of this proposal ended.
  last: PublicationReason.optional(),
  previous: z.strictObject({ base: sha, head: sha, pullNumber: id.optional() }).optional(),
  publication: publication.nullable(),
})
const progress = z.strictObject({
  packageId: PackageId,
  proposalId: ProposalId,
  state: PublicationState.nullable(),
  reason: PublicationReason.nullable(),
  expiresAt: id.nullable(),
  pullNumber: id.nullable(),
  mergedAt: id.nullable(),
  checkedAt: id.nullable(),
  access: RepositoryConnection.shape.access.nullable(),
  repository: z.string().nullable(),
  summary: z.string().optional(),
  manager: z.boolean(),
})
export type RepositoryContext = z.infer<typeof context> & {
  mergedAt: number | null
  checkedAt: number | null
}
export type Publication = z.infer<typeof publication>
export type Intent =
  | { state: 'draft_pending' | 'draft'; ticketHash: string; override?: true }
  | { state: 'merge_pending'; previewId: number }
export type Transition =
  | ({ state: 'review' } & Omit<
      Publication,
      'state' | 'current' | 'recoverable' | 'previewId' | 'mergeCommit'
    >)
  | Intent
  | { state: 'draft'; pullNumber: number }
  // external: a person did this on GitHub.
  | { state: 'merged'; mergeCommit: string; external?: true }
  | { state: 'verified'; deploymentId: number | null }
  | { state: 'stale'; reason: PublicationReason; external?: true }

export async function settings(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.repository_settings(${s.site}) AS value`)
  return RepositorySettings.parse(result.rows[0]?.value)
}

export async function change(
  tx: Tx,
  s: Scope,
  revision: number,
  connection: RepositoryConnection | null,
  projectHint?: ProjectHint | null,
) {
  const result = await tx.execute(sql`SELECT app.set_repository(${s.site},${revision},
    ${connection ? JSON.stringify({ ...connection, projectHint: projectHint ?? undefined }) : null}::jsonb) AS value`)
  return RepositorySettings.nullable().parse(result.rows[0]?.value)
}

export async function read(tx: Tx, s: Scope, task: PackageId) {
  const result = await tx.execute(sql`SELECT data.repository_context(${s.site},${task}) AS value`)
  const value = context.nullable().parse(result.rows[0]?.value)
  if (!value) return null
  const [row] = await publications(tx, s, task)
  return { ...value, mergedAt: row?.mergedAt ?? null, checkedAt: row?.checkedAt ?? null }
}

// The rule behind a task, null for work that did not start with an audit.
export async function topic(tx: Tx, s: Scope, task: PackageId) {
  const result = await tx.execute(sql`SELECT w.language,
    (SELECT p.proof#>>'{snapshot,rule}' FROM data.read_proofs(${s.site},${task}) p WHERE p.baseline LIMIT 1) AS rule
    FROM app.workspace w WHERE w.id=${s.site}`)
  return z
    .strictObject({ language: z.enum(['de', 'en']), rule: z.string().nullable() })
    .parse(result.rows[0])
}

// Without a task: every change of the website, unfinished ones first.
export async function publications(tx: Tx, s: Scope, task?: PackageId) {
  const result = await tx.execute(
    sql`SELECT data.publications(${s.site},${task ?? null}::uuid) AS value`,
  )
  return z.array(progress).parse(result.rows[0]?.value)
}

export async function move(
  tx: Tx,
  s: Scope,
  ctx: RepositoryContext,
  event: Transition,
  gate?: { seal: string; checksum: string },
) {
  const p = ctx.publication
  const result = await tx.execute(sql`SELECT data.repository_move(${s.site},${ctx.packageId},
    ${ctx.digest},${p?.operationKey ?? null},${p?.state ?? null},${JSON.stringify({ ...event, ...gate })}::jsonb) AS ok`)
  return result.rows[0]?.ok === true
}

// GitHub accounts ------------------------------------------------------------

const accounts = GithubAccounts.pick({ canManage: true, accounts: true, links: true }).extend({
  projects: z.array(GithubProject.extend({ installationId: id })),
})
export type StoredAccounts = z.infer<typeof accounts>
// Null for everyone who manages no website of this organization.
// With a website its current project is among the projects as well.
export async function githubAccounts(tx: Tx, team: string, site: string | null = null) {
  const result = await tx.execute(sql`SELECT app.github_accounts(${team},${site}::uuid) AS value`)
  return accounts.nullable().parse(result.rows[0]?.value ?? null)
}

// taken: the account works with another organization. ending: it is being removed.
export async function confirmAccount(tx: Tx, s: Scope, row: ConfirmedAccount) {
  const result = await tx.execute(sql`SELECT app.confirm_github(${s.site},${row.installationId}::bigint,
    ${row.account},${row.kind}::text,${row.all},${JSON.stringify(row.projects)}::jsonb) AS value`)
  return z.enum(['stored', 'taken', 'ending']).parse(result.rows[0]?.value)
}
export type ConfirmedAccount = Omit<GithubAccount, 'kind'> & { kind: GithubAccount['kind'] | null }

// Without a digest: the open link of this website ends.
export async function inviteCustomer(tx: Tx, s: Scope, digest: string | null) {
  const result = await tx.execute(sql`SELECT app.invite_github(${s.site},${digest}::text) AS value`)
  return z.coerce
    .number()
    .int()
    .nullable()
    .parse(result.rows[0]?.value ?? null)
}
const invitation = GithubGuest.pick({ organization: true, domain: true }).extend({ expiresAt: id })
export async function openInvite(tx: Tx, digest: string) {
  const result = await tx.execute(sql`SELECT app.github_invite(${digest}) AS value`)
  return invitation.nullable().parse(result.rows[0]?.value ?? null)
}
export async function acceptInvite(tx: Tx, digest: string, row: GithubAccount) {
  const result = await tx.execute(sql`SELECT app.accept_github(${digest},${row.installationId}::bigint,
    ${row.account},${row.kind},${JSON.stringify(row.projects)}::jsonb,${row.all}) AS value`)
  return z
    .discriminatedUnion('state', [
      z.strictObject({
        state: z.literal('shared'),
        organizationId: OrganizationId,
        person: z.uuid(),
      }),
      z.strictObject({ state: z.enum(['expired', 'empty', 'taken', 'ending']) }),
    ])
    .parse(result.rows[0]?.value)
}

// False: the organization or the shown websites changed in the meantime.
export async function removeAccount(
  tx: Tx,
  team: string,
  stamp: string,
  removal: { revision: number; installationId: number; sites: string[] },
) {
  const result = await tx.execute(sql`SELECT app.remove_github(${team},${stamp},${removal.revision},
    ${removal.installationId}::bigint,${'{' + removal.sites.join(',') + '}'}::uuid[]) AS value`)
  return z.enum(['conflict', 'ending']).parse(result.rows[0]?.value) === 'ending'
}
export const endAccount = (tx: Tx, installationId: number) =>
  tx.execute(sql`SELECT app.end_github(${installationId}::bigint)`)
const ending = z.strictObject({
  organization: OrganizationId,
  installation: z.string().transform(Number).pipe(id),
})
export async function endingAccounts(tx: Tx) {
  const result = await tx.execute(sql`SELECT * FROM app.ending_github()`)
  return z.array(ending).parse(result.rows)
}

// Agents ---------------------------------------------------------------------

type Claim = { runId: string; generation: number; packageId: PackageId }
export type ProjectProof = {
  runId: AgentRunId
  generation: number
  packageId: PackageId
  proof: string
  organizationId: OrganizationId
  workspaceId: WorkspaceId
}
export async function agentProject(tx: Tx, proof: ProjectProof, discovery = false) {
  const result = await tx.execute(
    sql`SELECT data.agent_project(${JSON.stringify({ ...proof, discovery })}::jsonb) AS value`,
  )
  return z
    .strictObject({ agentId: AgentId, connection: RepositoryConnection })
    .nullable()
    .parse(result.rows[0]?.value)
}
export type AgentSubmission = {
  proof: ProjectProof
  connection: RepositoryConnection
  summary: string
  instruction: Instruction
}
export async function source(tx: Tx, site: WorkspaceId, claim: Claim) {
  const result = await tx.execute(sql`SELECT data.proposer_source(${site},${claim.runId},
    ${claim.generation}::integer,${claim.packageId}) AS value`)
  return z
    .discriminatedUnion('status', [
      z.strictObject({ status: z.literal('ready'), connection: RepositoryConnection }),
      z.strictObject({ status: z.enum(['conflict', 'not_found']) }),
    ])
    .parse(result.rows[0]?.value)
}

export async function attach(
  tx: Tx,
  site: WorkspaceId,
  claim: Claim & { proposalId: ProposalId; fresh: boolean },
  change: { repositoryId: number; base: string; files: RepositoryFiles },
  agent?: AgentSubmission,
) {
  const files = JSON.stringify(RepositoryFiles.parse(change.files))
  const result = await tx.execute(
    agent
      ? sql`SELECT data.agent_change(${JSON.stringify(agent.proof)}::jsonb,
        ${JSON.stringify(agent.connection)}::jsonb,${claim.proposalId},${agent.summary},
        ${JSON.stringify(agent.instruction)}::jsonb,${change.base},${files}::jsonb) AS ok`
      : sql`SELECT data.attach_change(${site},${claim.runId},
    ${claim.generation}::integer,${claim.packageId},${claim.proposalId},${claim.fresh},
    ${change.repositoryId}::bigint,${change.base},${files}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}

// Background -----------------------------------------------------------------

const open = z.strictObject({
  workspace: WorkspaceId,
  package: PackageId,
  subject: z.string(),
  name: z.string(),
  session: z.string(),
  stamp: z.string(),
})
// Each row acts as the approver with the rights of that approval, nothing more.
export function openPublications(db: Database) {
  return db.entry(async (tx) => {
    const result = await tx.execute(sql`SELECT * FROM app.open_publications()`)
    return z
      .array(open)
      .parse(result.rows)
      .map((row) => ({
        workspaceId: row.workspace,
        packageId: row.package,
        actor: {
          kind: 'session',
          sessionId: row.session,
          subject: row.subject,
          name: row.name,
          expectedAccess: row.stamp,
        } satisfies Principal,
      }))
  })
}
