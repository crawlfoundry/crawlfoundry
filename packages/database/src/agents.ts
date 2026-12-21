import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ActorRef,
  Agent,
  AgentEnvironment,
  AgentId,
  AgentRun,
  AgentRunId,
  AgentType,
  AgentName,
  AgentState,
  Assignment,
  type AssignTask,
  type ApproveTask,
  ChangeProposal,
  ConfigureAgent,
  Dismissal,
  DismissalCode,
  EvidenceKind,
  ImpactMeasurement,
  Instruction,
  ModelName,
  ModelPolicy,
  ModelProvider,
  OriginKind,
  ProposalId,
  ProposerGrant,
  type ReviewTask,
  TaskReview,
  PulledTask,
  type PullTask,
  SearchMetrics,
  SearchTerm,
  StepKind,
  StoredBrief,
  TaskAssigned,
  TaskStep,
  Wake,
  WakeId,
  type WakeReason,
  WorkBrief,
  type Environment,
} from '@crawlfoundry/contracts/agents'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Agents, tasks and runs of the Action Center (action_agents.sql). Every call
// goes through a definer function that checks the actor again in SQL.
// Organization calls need an authenticated session, website calls a bound
// scope (bind with 'read' or 'start'), worker calls the worker role.

async function value<T extends z.ZodType>(tx: Tx, schema: T, query: ReturnType<typeof sql>) {
  const result = await tx.execute(sql`SELECT ${query} AS value`)
  return schema.parse(result.rows[0]?.value)
}
const status = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values)

// Organization --------------------------------------------------------------

const AgentChange = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['created', 'changed', 'same', 'removed']), agent: Agent }),
  z.strictObject({ status: z.literal('conflict'), agent: Agent.optional() }),
  z.strictObject({ status: z.enum(['not_found', 'invalid', 'strategist_exists']) }),
])
export type AgentChange = z.infer<typeof AgentChange>
export function configureAgent(tx: Tx, team: OrganizationId, input: ConfigureAgent) {
  const a = ConfigureAgent.parse(input)
  const settings = {
    type: a.type,
    name: a.name,
    instructions: a.instructions,
    workTypes: a.workTypes,
    pace: a.pace,
    state: a.state,
    budgetCents: a.budgetCents,
    model: a.model,
  }
  return value(
    tx,
    AgentChange,
    sql`app.configure_agent(${team},${a.agentId},${a.workspaceId}::uuid,${JSON.stringify(settings)}::jsonb,${a.revision ?? null}::integer)`,
  )
}
export function removeAgent(tx: Tx, team: OrganizationId, agent: AgentId, revision: number) {
  return value(tx, AgentChange, sql`app.remove_agent(${team},${agent},${revision}::integer)`)
}
const EnvironmentChange = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['changed', 'same', 'conflict']), environment: AgentEnvironment }),
  z.strictObject({ status: z.literal('invalid') }),
])
export function setEnvironment(tx: Tx, team: OrganizationId, kind: Environment, revision: number) {
  return value(
    tx,
    EnvironmentChange,
    sql`app.set_agent_environment(${team},${kind},${revision}::integer)`,
  )
}
export const AgentRecords = z.strictObject({
  organizationId: OrganizationId,
  canManage: z.boolean(),
  automaticStarts: z.boolean(),
  costs: z.boolean(),
  timeZone: z.string().min(1).max(64),
  environment: AgentEnvironment,
  agents: z.array(
    Agent.extend({
      monthUsedCents: z.int().nonnegative().nullable(),
      lastRunAt: z.int().positive().nullable(),
    }),
  ),
  siteCaps: z.array(z.strictObject({ workspaceId: WorkspaceId, monthlyCents: z.int().nonnegative() })),
})
export type AgentRecords = z.infer<typeof AgentRecords>
export function overview(tx: Tx, team: OrganizationId) {
  return value(tx, AgentRecords, sql`app.agent_overview(${team})`)
}
export function modelsReady(tx: Tx, team: OrganizationId, grant: string, version: number) {
  return value(tx, z.boolean(), sql`app.agent_models_ready(${team},${grant}::uuid,${version}::integer)`)
}

// Website: person actions (bound scope) ------------------------------------------

export function setSiteCap(tx: Tx, s: Scope, monthlyCents: number | null) {
  return value(
    tx,
    z.union([
      z.strictObject({
        status: z.literal('changed'),
        cap: z.strictObject({
          workspaceId: WorkspaceId,
          monthlyCents: z.int().nonnegative().nullable(),
        }),
      }),
      z.strictObject({ status: z.literal('invalid') }),
    ]),
    sql`app.set_site_cap(${s.site},${monthlyCents}::integer)`,
  )
}
export const StartResult = z.strictObject({
  status: status([
    'requested',
    'same',
    'conflict',
    'invalid',
    'not_found',
    'deferred',
    'no_agent',
    'paused',
  ]),
  wakeId: WakeId.nullable().optional(),
  agentId: AgentId.optional(),
})
const Funding = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('wallet') }),
  z.strictObject({
    kind: z.literal('direct'),
    profile: z.string().regex(/^[a-f0-9]{64}$/),
    eurPerUsd: z.string(),
    models: z.array(ModelName).min(1),
    remaining: z.int().nonnegative(),
  }),
])
export function funding(tx: Tx, s: Scope) {
  return value(tx, Funding.nullable(), sql`data.agent_funding(${s.site})`)
}
export type DirectApproval = {
  repositoryCheck?: string
  agentId: AgentId
  revision: number
  brief: number
  model: string
  profile: string
  expiresAt: number
  inputUsdPer1M: string
  outputUsdPer1M: string
}
export function startTask(
  tx: Tx,
  s: Scope,
  task: PackageId,
  maximumCents: number,
  key: string,
  direct?: DirectApproval,
) {
  return value(
    tx,
    StartResult,
    sql`data.direct_agent_start(${s.site},${task},${maximumCents}::integer,${key}::uuid,${direct ? JSON.stringify(direct) : null}::jsonb)`,
  )
}
export function addInstruction(tx: Tx, s: Scope, task: PackageId, text: string, key: string) {
  return value(
    tx,
    z.strictObject({
      status: status(['added', 'same', 'conflict', 'invalid', 'not_found', 'limit_reached']),
      briefVersion: z.int().positive().optional(),
    }),
    sql`data.task_instruct(${s.site},${task},${text},${key}::uuid)`,
  )
}
const approvalFailure = z.strictObject({ status: z.enum(['conflict', 'not_found']) })
export function assignTask(tx: Tx, s: Scope, task: PackageId, input: AssignTask) {
  const choice = input.agentId ? input : undefined
  return value(
    tx,
    z.union([
      TaskAssigned.pick({ status: true, briefVersion: true }),
      z.strictObject({ status: z.enum(['conflict', 'not_found', 'limit_reached']) }),
    ]),
    sql`data.external_assignment(${s.site},${task},${input.revision}::integer,${input.briefVersion}::integer,
    ${input.environmentRevision}::integer,${input.key}::uuid,${input.agentId}::uuid,${choice?.agentRevision ?? null}::integer,
    ${input.model},${choice?.grantId ?? null}::uuid,${choice?.text ?? null})`,
  )
}
export function reviewTask(tx: Tx, s: Scope, task: PackageId, input: ReviewTask) {
  return value(
    tx,
    z.union([TaskReview.extend({ status: z.literal('review') }), approvalFailure]),
    sql`data.task_result(${s.site},${task},${input.proposalId},${input.briefVersion}::integer,${input.revision}::integer,NULL,NULL)`,
  )
}
export function approveTask(tx: Tx, s: Scope, task: PackageId, input: ApproveTask) {
  return value(
    tx,
    z.strictObject({ status: status(['approved', 'same', 'conflict', 'not_found']) }),
    input.target === 'start'
      ? sql`data.task_approve(${s.site},${task},'start')`
      : sql`data.task_result(${s.site},${task},${input.proposalId},${input.briefVersion}::integer,${input.revision}::integer,${input.key}::uuid,${input.expiresAt}::bigint)`,
  )
}
export function removeTask(
  tx: Tx,
  s: Scope,
  task: PackageId,
  code: DismissalCode,
  note: string | null,
  key: string,
) {
  return value(
    tx,
    z.strictObject({
      status: status(['removed', 'same', 'conflict', 'invalid', 'not_found']),
      until: z.int().positive().nullable().optional(),
    }),
    sql`data.dismiss_work(${s.site},${task},${DismissalCode.parse(code)},${note},${key}::uuid)`,
  )
}
export function recordLive(tx: Tx, s: Scope, task: PackageId, pages: string[], before: SearchMetrics) {
  const urls = z.array(z.string().min(1).max(1024)).min(1).max(50).parse(pages)
  return value(
    tx,
    z.strictObject({
      status: status(['measuring', 'same', 'conflict', 'invalid', 'not_found']),
      dueAt: z.int().positive().optional(),
    }),
    sql`data.record_live(${s.site},${task},ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(urls)}::jsonb)),${JSON.stringify(SearchMetrics.parse(before))}::jsonb)`,
  )
}

// Website: reading (bound scope) ------------------------------------------------

export const TaskRecord = z.strictObject({
  packageId: PackageId,
  createdAt: z.int().positive(),
  decision: z.enum(['applied', 'declined']).nullable(),
  approvedAt: z.int().positive().nullable(),
  costs: z.boolean(),
  origin: z.strictObject({ kind: OriginKind, requester: ActorRef }),
  // Server only. Build the public summary from it.
  brief: StoredBrief.nullable(),
  steps: z.array(TaskStep),
  proposal: ChangeProposal.nullable(),
  runs: z.array(AgentRun),
  wake: Wake.nullable(),
  dismissal: Dismissal.nullable(),
  agents: z.array(
    z.strictObject({ agentId: AgentId, type: AgentType, name: AgentName.nullable(), state: AgentState }),
  ),
})
export type TaskRecord = z.infer<typeof TaskRecord>
export function taskRecord(tx: Tx, s: Scope, task: PackageId) {
  return value(tx, TaskRecord.nullable(), sql`data.task_record(${s.site},${task})`)
}
export const TaskOverlay = z.strictObject({
  packageId: PackageId,
  requester: ActorRef,
  agentId: AgentId.nullable(),
  assignment: Assignment.pick({ agent: true, provider: true, model: true, chosenBy: true }).nullable(),
  briefVersion: z.int().nonnegative(),
  steps: z.strictObject({ count: z.int().nonnegative(), handedBack: z.int().nonnegative() }),
  lastStep: StepKind.nullable(),
  waitingForUser: z.boolean(),
  wake: z.boolean(),
  running: z.boolean(),
  deferredUntil: z.int().positive().nullable(),
  proposal: z.enum(['ready', 'approved']).nullable(),
})
export type TaskOverlay = z.infer<typeof TaskOverlay>
export function taskOverlay(tx: Tx, s: Scope) {
  return value(tx, z.array(TaskOverlay), sql`data.task_overlay(${s.site})`)
}
export const RunRecords = z.strictObject({
  workspaceId: WorkspaceId,
  costs: z.boolean(),
  runs: z.array(AgentRun),
  week: z.array(
    z.strictObject({ agentId: AgentId, cents: z.int().nonnegative(), runs: z.int().nonnegative() }),
  ),
})
export function runs(tx: Tx, s: Scope, limit = 50) {
  return value(tx, RunRecords, sql`jobs.agent_runs(${s.site},${limit}::integer)`)
}
export const ImpactRecord = ImpactMeasurement.extend({
  agentId: AgentId.nullable(),
  chargedCents: z.int().nonnegative().nullable(),
})
export function impact(tx: Tx, s: Scope) {
  return value(tx, z.array(ImpactRecord), sql`data.impact_list(${s.site})`)
}

// Worker ----------------------------------------------------------------------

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
export type AgentCall = {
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
    sql`jobs.reserve_agent_call(${runId},${generation}::integer,${call.ref},${call.round}::integer,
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
    z.enum(['settled', 'same', 'conflict', 'invalid', 'not_found']),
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
  cloud: modelRate.extend({ version: z.int().positive() }).optional(),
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
export function measureDue(tx: Tx, at: number, limit = 50) {
  return value(
    tx,
    z.array(
      ImpactMeasurement.pick({
        packageId: true,
        liveAt: true,
        dueAt: true,
        pages: true,
        before: true,
      }).extend({
        workspaceId: WorkspaceId,
      }),
    ),
    sql`data.measure_due(${at}::bigint,${limit}::integer)`,
  )
}
export function completeMeasurement(
  tx: Tx,
  workspaceId: WorkspaceId,
  task: PackageId,
  outcome: { state: 'done'; after: SearchMetrics; terms: SearchTerm[] } | { state: 'not_measurable' },
  at: number,
) {
  const after = outcome.state === 'done' ? JSON.stringify(SearchMetrics.parse(outcome.after)) : null
  const terms =
    outcome.state === 'done' ? JSON.stringify(z.array(SearchTerm).max(100).parse(outcome.terms)) : null
  return value(
    tx,
    z.enum(['done', 'not_measurable', 'invalid', 'not_found']),
    sql`data.complete_measurement(${workspaceId},${task},${outcome.state},${after}::jsonb,${terms}::jsonb,${at}::bigint)`,
  )
}
export async function maintain(tx: Tx, at: number) {
  await tx.execute(sql`SELECT data.agent_maintain(${at}::bigint)`)
}
export function backfillBriefs(tx: Tx) {
  return value(tx, z.int().nonnegative(), sql`data.backfill_briefs()`)
}

// Second step (action_agents_2.sql) ----------------------------------------------

export function setTimeZone(tx: Tx, team: OrganizationId, zone: string) {
  return value(
    tx,
    z.strictObject({ status: z.enum(['changed', 'same', 'invalid']), timeZone: z.string() }),
    sql`app.set_time_zone(${team},${zone})`,
  )
}
// Worker. The channel (cloud, connect, selfhost) comes from the core rate card.
export const AgentPrice = z.strictObject({
  direct: z.literal(true).optional(),
  cloud: z.literal(true).optional(),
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
const instructionTerms = z.strictObject({
  organization: OrganizationId,
  workspace: WorkspaceId,
  customer: z.uuid(),
  epoch: z.uuid(),
  sellerId: z.uuid(),
  validUntil: z.int().positive(),
  accountId: z.uuid(),
  accountVersion: z.int().positive(),
  model: ModelName,
  priceVersion: z.int().positive(),
  eurPerUsd: z.string(),
  modelHash: z.string(),
  disclosureHash: z.string(),
  agentId: AgentId,
  revision: z.int().positive(),
  brief: z.int().positive(),
  task: PackageId,
  member: z.uuid(),
  maximumCents: z.int().positive().max(500),
})
export function instructionOffer(tx: Tx, s: Scope, task: PackageId) {
  return value(
    tx,
    instructionTerms.extend({ availableCents: z.int().positive() }).nullable(),
    sql`data.instruction_offer(${s.site},${task})`,
  )
}
export function orderInstruction(
  tx: Tx,
  s: Scope,
  task: PackageId,
  key: string,
  approved: z.output<typeof instructionTerms> & {
    expiresAt: number
    inputUsdPer1M: string
    outputUsdPer1M: string
  },
) {
  return value(
    tx,
    StartResult,
    sql`data.order_instruction(${s.site},${task},${key}::uuid,${JSON.stringify(approved)}::jsonb)`,
  )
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
export const CreateTaskInput = z.strictObject({
  fingerprint: z.string().regex(/^[a-z0-9][a-z0-9:._/-]{0,199}$/),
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
      ${JSON.stringify(t.brief)}::jsonb,${at}::bigint)`,
  )
}
export const SearchMeasure = z.strictObject({
  period: z.strictObject({ span: z.int(), from: z.string(), to: z.string() }),
  metrics: SearchMetrics,
  terms: z.array(SearchTerm).max(100),
})
// Worker, or a session bound to the website. NULL until a stored Search
// Console set lies completely inside [from, to].
export function measureSearch(
  tx: Tx,
  workspaceId: WorkspaceId,
  pages: string[],
  from: number,
  to: number,
) {
  const urls = z.array(z.string().min(1).max(1100)).min(1).max(50).parse(pages)
  return value(
    tx,
    SearchMeasure.nullable(),
    sql`data.measure_search(${workspaceId},ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(urls)}::jsonb)),
      ${from}::bigint,${to}::bigint)`,
  )
}

// MCP proposers (grant with app.work_proposer). No approval, start or removal.

export function proposerPull(tx: Tx, input: PullTask) {
  return value(
    tx,
    z.strictObject({
      status: z.enum(['claimed', 'same', 'empty', 'limit', 'no_agent', 'conflict']),
      task: PulledTask.optional(),
    }),
    sql`data.proposer_pull(${input.workspaceId},${input.domain},${input.environment},${input.agentId ?? null}::uuid,
      ${input.model},${input.requestId}::uuid)`,
  )
}

export const BriefSummaryRecord = z.strictObject({
  version: z.int().positive(),
  goal: z.string().nullable(),
  rationale: z.string().nullable(),
  affected: WorkBrief.shape.affected,
  acceptance: WorkBrief.shape.acceptance,
  userInstructions: WorkBrief.shape.userInstructions,
  knowledge: z.array(z.string()),
  verify: WorkBrief.shape.verify,
})
export const ProposerAgenda = z.strictObject({
  workspaceId: WorkspaceId,
  domain: z.string(),
  tasks: z.array(
    z.strictObject({
      packageId: PackageId,
      createdAt: z.int().positive(),
      requester: ActorRef,
      brief: BriefSummaryRecord.nullable(),
      claimedByMe: z.boolean(),
      steps: z.array(TaskStep),
    }),
  ),
  dismissals: z.array(
    z.strictObject({
      packageId: PackageId.nullable(),
      code: DismissalCode,
      note: z.string().nullable(),
      at: z.int().positive(),
      until: z.int().positive().nullable(),
    }),
  ),
})
export type ProposerAgenda = z.infer<typeof ProposerAgenda>
export function proposerAgenda(tx: Tx, workspaceId: WorkspaceId, limit = 20) {
  return value(tx, ProposerAgenda, sql`data.proposer_agenda(${workspaceId},${limit}::integer)`)
}
export const ProposerClaim = z.strictObject({
  status: z.enum(['claimed', 'same', 'conflict', 'busy', 'limit', 'no_agent', 'not_found', 'invalid']),
  runId: AgentRunId.nullable().optional(),
  generation: z.int().positive().nullable().optional(),
  leaseUntil: z.int().positive().nullable().optional(),
  state: AgentRun.shape.state.nullable().optional(),
})
export function proposerClaim(
  tx: Tx,
  workspaceId: WorkspaceId,
  task: PackageId,
  client: { provider?: ModelProvider; model?: string },
  key: string,
) {
  return value(
    tx,
    ProposerClaim,
    sql`data.proposer_claim(${workspaceId},${task},${client.provider ?? null}::text,${client.model ?? null}::text,${key}::uuid)`,
  )
}
export function proposerSubmit(
  tx: Tx,
  workspaceId: WorkspaceId,
  lease: Lease,
  task: PackageId,
  proposal: ProposalId,
  summary: string,
  instruction: Instruction,
  key: string,
) {
  return value(
    tx,
    z.strictObject({
      status: z.enum(['ready', 'same', 'conflict', 'invalid', 'not_found']),
      proposalId: ProposalId.nullable().optional(),
    }),
    sql`data.proposer_submit(${workspaceId},${lease.runId},${lease.generation}::integer,${task},${proposal},${summary},
      ${JSON.stringify(Instruction.parse(instruction))}::jsonb,${key}::uuid)`,
  )
}
// Diagnostics only. Never pass tokens, keys or model secrets.
export function proposerReport(
  tx: Tx,
  workspaceId: WorkspaceId,
  lease: Lease,
  kind: 'tool' | 'note',
  detail: Record<string, unknown>,
) {
  return value(
    tx,
    z.strictObject({
      status: z.enum(['recorded', 'conflict', 'invalid', 'limit_reached']),
      seq: z.int().positive().optional(),
      leaseUntil: z.int().positive().optional(),
    }),
    sql`jobs.proposer_report(${workspaceId},${lease.runId},${lease.generation}::integer,${kind},${JSON.stringify(detail)}::jsonb)`,
  )
}
export function proposerRelease(
  tx: Tx,
  workspaceId: WorkspaceId,
  lease: Lease,
  outcome: 'released' | 'failed',
  note: string | null,
) {
  return value(
    tx,
    z.strictObject({
      status: z.enum(['released', 'failed', 'same', 'conflict', 'invalid', 'not_found']),
    }),
    sql`data.proposer_release(${workspaceId},${lease.runId},${lease.generation}::integer,${outcome},${note}::text)`,
  )
}
// Session of an owner. Creates a fresh one-hour grant like app.issue_reader.
export function issueWorkProposer(
  tx: Tx,
  input: {
    subject: string
    workspaceId: WorkspaceId
    channel: 'mcp' | 'api'
    label: string
    endpoint: string
    fingerprint: string
    requestKey: string
    confirmedDomain: string
  },
) {
  return value(
    tx,
    z.union([
      z.strictObject({ id: z.uuid(), expires: z.number().nullable() }),
      z.strictObject({ error: z.enum(['conflict', 'limit_reached']) }),
    ]),
    sql`app.issue_work_proposer(${input.subject},${input.workspaceId},${input.channel},${input.label},${input.endpoint},
      ${input.fingerprint},${input.requestKey}::uuid,${input.confirmedDomain})`,
  )
}
// Session of a manager. Ends the grant's claimed runs.
export function revokeWorkProposer(tx: Tx, s: Scope, grantId: string) {
  return value(tx, z.boolean(), sql`app.revoke_work_proposer(${s.site},${grantId}::uuid)`)
}
export { ProposerGrant }
export function proposerGrants(tx: Tx, s: Scope) {
  return value(tx, z.array(ProposerGrant), sql`app.proposer_grants(${s.site})`)
}
