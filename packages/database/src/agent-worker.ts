import { AgentStartReason } from '@crawlfoundry/contracts/reasons'
import { ModelPriceProof } from '@crawlfoundry/contracts/agent-model-catalog'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import type { ConnectAgentReceipt } from '@crawlfoundry/contracts/connect'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { OrgSlug, WorkspaceSlug } from '@crawlfoundry/contracts/slugs'
import { AgentArea } from '@crawlfoundry/contracts/agent/common'
import {
  ActorRef,
  Agent,
  AgentId,
  AgentRun,
  AgentRunId,
  AgentSource,
  AgentType,
  Assignment,
  DismissalCode,
  EvidenceKind,
  Instruction,
  ModelName,
  ModelPolicy,
  ModelProvider,
  OriginKind,
  type ProposalId,
  StartOutcome,
  StepKind,
  StoredBrief,
  TaskStep,
  Wake,
  WakeId,
  type WakeReason,
  WorkBrief,
} from '@crawlfoundry/contracts/agents'
import type { Tx } from './connection.ts'
import { value } from './agent-value.ts'

// Runs, wakes and planned starts use worker-only definer functions.

export async function schedule(tx: Tx) {
  const result = await tx.execute(sql`SELECT * FROM jobs.agent_schedule()`)
  return z
    .array(
      z.object({
        agent_id: AgentId,
        organization_id: OrganizationId,
        workspace_id: WorkspaceId,
        type: AgentType,
        role: z.string(),
        pace: z.string(),
        last_run_at: z.coerce.number().int().positive().nullable(),
        last_any_run_at: z.coerce.number().int().positive().nullable(),
        model: ModelPolicy,
        time_zone: z.string().min(1).max(64),
      }),
    )
    .parse(result.rows)
    .map((r) => ({
      agentId: r.agent_id,
      organizationId: r.organization_id,
      workspaceId: r.workspace_id,
      type: r.type,
      role: Agent.shape.role.parse(r.role),
      pace: Agent.shape.pace.parse(r.pace),
      // Scheduled platform runs only. A wake does not use up the next slot.
      lastRunAt: r.last_run_at,
      lastAnyRunAt: r.last_any_run_at,
      model: r.model,
      timeZone: r.time_zone,
    }))
}
export const OpenWake = Wake.extend({
  instructionVersion: z.int().positive().optional(),
  expiresAt: z.int().positive().nullable().optional(),
  legacyModel: ModelName.optional(),
  approved: ModelPriceProof.optional(),
  workspaceId: WorkspaceId,
  model: ModelPolicy.nullable(),
  assignment: Assignment.nullable(),
  briefVersion: z.int().positive().nullable(),
})
export type OpenWake = z.infer<typeof OpenWake>
export function openWakes(tx: Tx, limit = 20) {
  return value(tx, z.array(OpenWake), sql`jobs.open_wakes(${limit}::integer)`)
}
export const Admission = z.strictObject({
  runId: AgentRunId,
  agentId: AgentId,
  workspaceId: WorkspaceId,
  packageId: PackageId.nullable(),
  wakeId: WakeId.nullable(),
  request: z.uuid(),
  provider: ModelProvider,
  model: ModelName,
  chosenBy: AgentRun.shape.chosenBy,
  connectionId: z.uuid().nullable(),
  playbookVersion: z.string().min(1).max(80),
  knowledgeVersion: z.string().min(1).max(80),
  briefVersion: z.int().positive().nullable(),
  inputDigest: z.string().regex(/^[0-9a-f]{64}$/),
  maximumCents: z.int().min(0).max(1_000_000),
  priceVersion: z.int().positive().nullable(),
  at: z.int().positive(),
})
export type Admission = z.infer<typeof Admission>
export const AdmissionResult = z.enum([
  'admitted',
  'same',
  'conflict',
  'invalid',
  'not_found',
  'disabled',
  'paused',
  'agent_budget',
  'site_cap',
  'limit',
  'balance',
])
// Enqueue agent-v1 (queue.ts enqueueAgentRun) in the same transaction when admitted.
export async function admitRun(tx: Tx, input: Admission) {
  const a = Admission.parse(input)
  const result = await tx.execute(
    sql`SELECT jobs.admit_agent_run(${a.runId},${a.agentId},${a.workspaceId},${a.packageId}::uuid,${a.wakeId}::uuid,
      ${a.request}::uuid,${a.provider},${a.model},${a.chosenBy},${a.connectionId}::uuid,${a.playbookVersion},
      ${a.knowledgeVersion},${a.briefVersion}::integer,${a.inputDigest},${a.maximumCents}::integer,
      ${a.priceVersion}::integer,${a.at}::bigint) AS value`,
  )
  return AdmissionResult.parse(result.rows[0]?.value)
}
export function claimRun(tx: Tx, run: AgentRunId, at: number) {
  return value(tx, z.int().positive().nullable(), sql`jobs.claim_agent_run(${run},${at}::bigint)`)
}
export type Lease = { runId: AgentRunId; generation: number }
// Only the app reads the scope, under a live read-only run identity.
const Catalog = z.strictObject({
  agent_id: AgentId,
  type: AgentType,
  org: OrganizationId,
  site: WorkspaceId,
  domain: z.string(),
  organization_slug: OrgSlug,
  site_slug: WorkspaceSlug,
  areas: z.array(AgentArea),
  modules: z.array(z.string()),
})

export type OwnCatalog = z.infer<typeof Catalog>
export async function ownCatalog(tx: Tx): Promise<OwnCatalog | undefined> {
  const result =
    await tx.execute(sql`SELECT agent_id,type,org,site,domain,organization_slug,site_slug,areas,modules
    FROM app.own_agent_catalog()`)
  return Catalog.optional().parse(result.rows[0])
}

export function bindAgentProof(tx: Tx, lease: Lease, proofHash: string) {
  if (!/^[0-9a-f]{64}$/.test(proofHash)) return Promise.resolve(false)
  return value(
    tx,
    z.boolean(),
    sql`jobs.bind_agent_proof(${lease.runId},${lease.generation}::integer,${proofHash})`,
  )
}
export function pauseDeadline(tx: Tx, lease: Lease) {
  return value(
    tx,
    z.coerce.number().int().nonnegative().nullable(),
    sql`jobs.agent_pause_deadline(${lease.runId},${lease.generation}::integer)`,
  )
}
export function authorizeClose(tx: Tx, lease: Lease, ref: string) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.authorize_agent_close(${lease.runId},${lease.generation}::integer,${ref})`,
  )
}
export function recoverPauses(tx: Tx) {
  return value(tx, z.int().nonnegative(), sql`jobs.recover_agent_pauses()`)
}
export type AgentCall = {
  closing?: boolean
  lease: Lease
  ref: string
  round: number
  model: string
  channel: 'cloud' | 'connect' | 'selfhost'
  eurPerUsd: string
  priorCents: number
  maximumCents: number
  operatorMaximum: number
}
export function reserveCall(tx: Tx, call: AgentCall) {
  const { runId, generation } = call.lease
  return value(
    tx,
    z.enum(['ok', 'limit', 'conflict', 'not_configured', 'stopped']),
    sql`${call.closing ? sql`jobs.reserve_agent_close` : sql`jobs.reserve_agent_call`}(${runId},${generation}::integer,${call.ref},${call.round}::integer,
      ${call.model},${call.channel},${call.eurPerUsd},${call.priorCents}::integer,${call.maximumCents}::integer,${call.operatorMaximum}::integer)`,
  )
}
export function recordReceipt(tx: Tx, lease: Lease, ref: string, receipt: ProviderReceipt) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.record_agent_receipt(${lease.runId},${lease.generation}::integer,${ref},${JSON.stringify(receipt)}::jsonb)`,
  )
}
export function holdRun(tx: Tx, lease: Lease) {
  return value(
    tx,
    z.literal(true),
    sql`jobs.hold_agent_run(${lease.runId},${lease.generation}::integer)`,
  )
}
// Commits the intent before a request may leave for Connect.
export function openConnectRun(tx: Tx, lease: Lease) {
  return value(tx, z.boolean(), sql`jobs.open_connect_run(${lease.runId},${lease.generation}::integer)`)
}
export function recordConnectReceipt(tx: Tx, lease: Lease, receipt: ConnectAgentReceipt) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.record_connect_receipt(${lease.runId},${lease.generation}::integer,${JSON.stringify(receipt)}::jsonb)`,
  )
}
export function heldConnectRuns(tx: Tx, limit: number) {
  return value(
    tx,
    z.array(z.strictObject({ runId: AgentRunId, grantId: z.uuid() })),
    sql`jobs.held_connect_runs(${limit}::integer)`,
  )
}
export function recoverConnectRun(tx: Tx, runId: AgentRunId, receipt: ConnectAgentReceipt) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.recover_connect_run(${runId},${JSON.stringify(receipt)}::jsonb)`,
  )
}
export function renewRun(tx: Tx, lease: Lease, at: number) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.renew_agent_run(${lease.runId},${lease.generation}::integer,${at}::bigint)`,
  )
}
export function authorizeSandbox(tx: Tx, lease: Lease) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.authorize_agent_sandbox(${lease.runId},${lease.generation}::integer)`,
  )
}
// Diagnostics only. Never pass tokens, keys or model secrets.
export function runEvent(
  tx: Tx,
  lease: Lease,
  kind: 'model' | 'tool' | 'note' | 'policy',
  detail: Record<string, unknown>,
  at: number,
) {
  return value(
    tx,
    z.int().positive().nullable(),
    sql`jobs.agent_event(${lease.runId},${lease.generation}::integer,${kind},${JSON.stringify(detail)}::jsonb,${at}::bigint)`,
  )
}
export function writeBrief(
  tx: Tx,
  lease: Lease,
  task: PackageId,
  reason: 'created' | 'assigned' | 'handed_back' | 'replanned' | 'woken',
  body: WorkBrief,
  expected: number,
  at: number,
) {
  return value(
    tx,
    z.int().positive().nullable(),
    sql`data.agent_brief(${lease.runId},${lease.generation}::integer,${task},${reason},${JSON.stringify(WorkBrief.parse(body))}::jsonb,${expected}::integer,${at}::bigint)`,
  )
}
export function writeStep(
  tx: Tx,
  lease: Lease,
  task: PackageId,
  step: { kind: StepKind; summary: string; result?: string; toActor?: ActorRef; costCents?: number },
  at: number,
) {
  return value(
    tx,
    z.int().positive().nullable(),
    sql`data.agent_step(${lease.runId},${lease.generation}::integer,${task},${StepKind.parse(step.kind)},${step.summary},
      ${step.result ?? null}::text,${step.toActor ?? null}::text,${step.costCents ?? null}::integer,${at}::bigint)`,
  )
}
// The one step a paused run may still write. It belongs to the run's own task.
export function writeClosingStep(
  tx: Tx,
  lease: Lease,
  step: Parameters<typeof writeStep>[3],
  at: number,
) {
  return value(
    tx,
    z.int().positive().nullable(),
    sql`data.agent_closing_step(${lease.runId},${lease.generation}::integer,${StepKind.parse(step.kind)},${step.summary},
      ${step.result ?? null}::text,${step.toActor ?? null}::text,${step.costCents ?? null}::integer,${at}::bigint)`,
  )
}
export function wakeAgent(
  tx: Tx,
  lease: Lease,
  task: PackageId | null,
  target: AgentId,
  reason: Extract<WakeReason, 'agent' | 'handback'>,
  note: string | null,
  at: number,
) {
  return value(
    tx,
    z.strictObject({
      status: z.enum(['ok', 'invalid', 'not_found']),
      wakeId: WakeId.optional(),
      created: z.boolean().optional(),
    }),
    sql`jobs.agent_wake(${lease.runId},${lease.generation}::integer,${task}::uuid,${target},${reason},${note}::text,${at}::bigint)`,
  )
}
export function propose(
  tx: Tx,
  lease: Lease,
  task: PackageId,
  proposal: ProposalId,
  summary: string,
  instruction: Instruction,
  at: number,
) {
  return value(
    tx,
    z.enum(['ready', 'same', 'conflict', 'invalid', 'not_found']),
    sql`data.agent_propose(${lease.runId},${lease.generation}::integer,${task},${proposal},${summary},${JSON.stringify(Instruction.parse(instruction))}::jsonb,${at}::bigint)`,
  )
}
export function settleRun(
  tx: Tx,
  lease: Lease,
  outcome: {
    state: 'completed' | 'failed' | 'timed_out' | 'budget_exhausted' | 'cancelled'
    chargedCents: number
    tokensIn?: number
    tokensOut?: number
    failure?: string
    repositoryExplanation?: string
  },
  at: number,
) {
  if (outcome.repositoryExplanation !== undefined)
    return value(
      tx,
      z.enum(['settled', 'cancelled', 'conflict']),
      sql`jobs.settle_repository_check(${lease.runId},${lease.generation}::integer,${outcome.chargedCents}::integer,
        ${outcome.tokensIn ?? null}::integer,${outcome.tokensOut ?? null}::integer,${outcome.repositoryExplanation},${at}::bigint)`,
    )
  return value(
    tx,
    z.enum([
      'settled',
      'same',
      'conflict',
      'invalid',
      'not_found',
      'cancelled',
      'waived',
      'cancelled_free',
    ]),
    sql`jobs.settle_agent_run(${lease.runId},${lease.generation}::integer,${outcome.state},${outcome.chargedCents}::integer,
      ${outcome.tokensIn ?? null}::integer,${outcome.tokensOut ?? null}::integer,${outcome.failure ?? null}::text,${at}::bigint)`,
  )
}
const modelRate = z.strictObject({
  grantId: z.uuid(),
  eurPerUsd: z.string(),
  inputUsdPer1M: z.string(),
  outputUsdPer1M: z.string(),
})
export const RunInfo = z.strictObject({
  repositoryCheck: z.literal('html_canonical').optional(),
  direct: modelRate.optional(),
  connect: z.strictObject({ grantId: z.uuid() }).optional(),
  sale: modelRate.extend({ version: z.int().positive() }).optional(),
  cloud: modelRate.extend({ version: z.int().positive() }).optional(),
  // Kept at admission. Every call and the settlement use exactly this price.
  price: ModelPriceProof.optional(),
  runId: AgentRunId,
  packageId: PackageId.nullable(),
  wakeId: WakeId.nullable(),
  provider: ModelProvider,
  model: ModelName,
  chosenBy: AgentRun.shape.chosenBy,
  connectionId: z.uuid().nullable(),
  maximumCents: z.int().nonnegative(),
  // Sum of the step costs of this run so far.
  spentCents: z.int().nonnegative(),
  priceVersion: z.int().positive().nullable(),
  playbookVersion: z.string(),
  knowledgeVersion: z.string(),
  briefVersion: z.int().positive().nullable(),
  generation: z.int().positive(),
  leaseUntil: z.int().positive().nullable(),
  createdAt: z.int().positive(),
})
export type RunInfo = z.infer<typeof RunInfo>
export const Agenda = z.strictObject({
  workspaceId: WorkspaceId,
  agent: Agent,
  domain: z.string(),
  run: RunInfo,
  // Every agent of the organization that serves this website, paused ones included.
  team: z.array(Agent),
  tasks: z.array(
    z.strictObject({
      packageId: PackageId,
      createdAt: z.int().positive(),
      fingerprint: z.string(),
      origin: z.strictObject({ kind: OriginKind, requester: ActorRef }),
      brief: StoredBrief.nullable(),
      progress: z.strictObject({ handbacks: z.int().nonnegative(), waitingForUser: z.boolean() }),
      steps: z.array(TaskStep),
    }),
  ),
  dismissals: z.array(
    z.strictObject({
      packageId: PackageId,
      code: DismissalCode,
      note: z.string().nullable(),
      at: z.int().positive(),
      until: z.int().positive().nullable(),
      source: ActorRef,
    }),
  ),
})
export type Agenda = z.infer<typeof Agenda>
export function agenda(tx: Tx, lease: Lease) {
  return value(tx, Agenda, sql`data.run_agenda(${lease.runId},${lease.generation}::integer)`)
}
export function restoreDeferred(tx: Tx, at: number) {
  return value(tx, z.int().nonnegative(), sql`data.restore_deferred(${at}::bigint)`)
}
export function recoverRuns(tx: Tx, at: number) {
  return value(tx, z.int().nonnegative(), sql`jobs.recover_agent_runs(${at}::bigint)`)
}
export async function maintain(tx: Tx, at: number) {
  await tx.execute(sql`SELECT data.agent_maintain(${at}::bigint)`)
}
export function backfillBriefs(tx: Tx) {
  return value(tx, z.int().nonnegative(), sql`data.backfill_briefs()`)
}

// Worker. The channel (cloud, connect, selfhost) comes from the core rate card.
export const AgentPrice = z.strictObject({
  direct: z.literal(true).optional(),
  cloud: z.literal(true).optional(),
  sale: z.literal(true).optional(),
  connect: z.literal(true).optional(),
  // An own key in Connect mode, chosen by the operator.
  connectMode: z.literal(true).optional(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  customerId: z.uuid(),
  priceVersion: z.int().positive().nullable(),
  balanceCents: z.coerce.number().int().nullable(),
  reservedCents: z.coerce.number().int().nullable(),
  availableCents: z.coerce.number().int().nullable(),
})
export type AgentPrice = z.infer<typeof AgentPrice>
export function agentPrice(tx: Tx, workspaceId: WorkspaceId) {
  return value(tx, AgentPrice.nullable(), sql`jobs.agent_price(${workspaceId})`)
}
// Stored data of the run's own website, at most 50 rows. Shapes per kind are
// documented in action_agents_2.sql. Nothing is fetched from a provider.
export function evidence(
  tx: Tx,
  lease: Lease,
  kind: EvidenceKind,
  input: { url?: string; search?: string; limit?: number } = {},
) {
  return value(
    tx,
    z.record(z.string(), z.unknown()),
    sql`data.agent_evidence(${lease.runId},${lease.generation}::integer,${EvidenceKind.parse(kind)},${input.url ?? null}::text,
      ${input.search ?? null}::text,${input.limit ?? 50}::integer)`,
  )
}
const taskKey = z.string().regex(/^[a-z0-9][a-z0-9:._/-]{0,199}$/)
export const CreateTaskInput = z.strictObject({
  fingerprint: taskKey,
  prior: z.strictObject({ legacy: taskKey, subject: z.string().min(1).max(1000) }).optional(),
  origin: OriginKind.exclude(['user']),
  title: z.string().min(1).max(500),
  brief: WorkBrief.partial(),
})
export const CreateTaskResult = z.strictObject({
  status: z.enum(['created', 'same', 'dismissed', 'limit', 'invalid']),
  packageId: PackageId.nullable().optional(),
  briefVersion: z.int().positive().optional(),
  code: DismissalCode.optional(),
  until: z.int().positive().nullable().optional(),
})
// Strategists and watchers only. A dismissed fingerprint stays locked.
export function createTask(tx: Tx, lease: Lease, input: z.input<typeof CreateTaskInput>, at: number) {
  const t = CreateTaskInput.parse(input)
  return value(
    tx,
    CreateTaskResult,
    sql`data.agent_create_task(${lease.runId},${lease.generation}::integer,${t.fingerprint},${t.origin},${t.title},
      ${JSON.stringify({ ...t.brief, ...t.prior })}::jsonb,${at}::bigint)`,
  )
}
export const PlannedAgent = z.strictObject({
  agentId: AgentId,
  workspaceId: WorkspaceId,
  role: Agent.shape.role,
  pace: Agent.shape.pace,
  timeZone: z.string().min(1).max(64),
  slot: z.int().positive().nullable(),
  outcome: StartOutcome.nullable(),
  checkedAt: z.int().positive().nullable(),
})
export type PlannedAgent = z.infer<typeof PlannedAgent>
export function plannedAgents(tx: Tx, own: boolean) {
  return value(tx, z.array(PlannedAgent), sql`jobs.agent_starts(${own})`)
}
export const StartCandidate = z.union([
  z.strictObject({ blocked: StartOutcome }),
  z.strictObject({
    packageId: PackageId,
    brief: z.int().positive(),
    own: z.boolean(),
    source: AgentSource.nullable(),
    model: ModelPolicy,
    role: Agent.shape.role,
    capCents: z.int().nonnegative().nullable(),
    assignment: Assignment.nullable(),
    // Null leaves the choice to the source.
    models: z.array(z.string()).nullable(),
  }),
])
export type StartCandidate = z.infer<typeof StartCandidate>
export function nextStart(tx: Tx, agent: AgentId, site: WorkspaceId, at: number) {
  return value(tx, StartCandidate, sql`jobs.next_start(${agent},${site},${at}::bigint)`)
}
export type BeginStart = {
  agentId: AgentId
  workspaceId: WorkspaceId
  slot: number
  packageId: PackageId
  model: string | null
  // With a stored list the whole price is part of the approval.
  rates: { inputUsdPer1M: string; outputUsdPer1M: string; price?: ModelPriceProof } | null
  maximumCents: number
  at: number
}
// Null when the start was approved, else what stands in its way.
export function beginStart(tx: Tx, s: BeginStart) {
  return value(
    tx,
    StartOutcome.nullable(),
    sql`jobs.begin_start(${s.agentId},${s.workspaceId},${s.slot}::bigint,${s.packageId},${s.model}::text,
      ${s.rates && JSON.stringify(s.rates)}::jsonb,${s.maximumCents}::integer,${s.at}::bigint)`,
  )
}
export async function noteStart(
  tx: Tx,
  s: Pick<BeginStart, 'agentId' | 'workspaceId' | 'slot' | 'at'>,
  outcome: StartOutcome,
  reason?: AgentStartReason,
) {
  await tx.execute(
    sql`SELECT jobs.note_agent_reason(${s.agentId},${s.workspaceId},${s.slot}::bigint,${outcome},${s.at}::bigint,${reason ?? null}::text)`,
  )
}
export async function refuseStart(
  tx: Tx,
  wake: WakeId,
  outcome: StartOutcome,
  at: number,
  reason: AgentStartReason,
) {
  await tx.execute(sql`SELECT jobs.end_agent_start(${wake},${outcome},${reason},${at}::bigint)`)
}
export async function reviewActions(tx: Tx) {
  await tx.execute(sql`SELECT jobs.review_existing_actions()`)
}
export async function expireStarts(tx: Tx) {
  await tx.execute(sql`SELECT jobs.expire_agent_starts()`)
}
export function notices(tx: Tx) {
  return value(
    tx,
    z.strictObject({
      operator: z.string().nullable(),
      day: z.iso.date(),
      items: z.array(z.strictObject({ runId: AgentRunId, reason: AgentStartReason })),
    }),
    sql`jobs.agent_notices()`,
  )
}
