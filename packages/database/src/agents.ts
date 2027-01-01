import { AgentStartReason } from '@crawlfoundry/contracts/reasons'
import type { ModelPriceProof } from '@crawlfoundry/contracts/agent-model-catalog'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ActorRef,
  Agent,
  AgentEnvironment,
  AgentId,
  RunTotal,
  AgentRun,
  AgentRunId,
  AgentSchedule,
  AgentSource,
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
  ImpactMeasurement,
  Instruction,
  ModelName,
  type ModelProvider,
  OriginKind,
  ProposalId,
  ProposerGrant,
  type ReviewTask,
  type SetAgentSchedule,
  SiteCap,
  SourceBlock,
  TaskConnection,
  TaskPerson,
  TaskLink,
  TaskPriority,
  TaskResult,
  TaskReview,
  PulledTask,
  type PullTask,
  StartBlock,
  StartOutcome,
  StepKind,
  StoredBrief,
  PreviousTask,
  TaskOrder,
  TaskAssigned,
  TaskStep,
  Wake,
  WakeId,
  WorkBrief,
  type Environment,
} from '@crawlfoundry/contracts/agents'
import { RepositoryFiles } from '@crawlfoundry/contracts/repository-source'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import type { Lease } from './agent-worker.ts'
import { value } from './agent-value.ts'
export * from './agent-worker.ts'
export { manualAgentPurchase } from './connection.ts'

// Agents, tasks and runs of the Action Center (action_agents.sql). Every call
// goes through a definer function that checks the actor again in SQL.
// Organization calls need an authenticated session, website calls a bound
// scope (bind with 'read' or 'start'), worker calls the worker role.

const status = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values)

// Organization --------------------------------------------------------------

const AgentChange = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['created', 'changed', 'same', 'removed']), agent: Agent }),
  z.strictObject({ status: z.literal('conflict'), agent: Agent.optional() }),
  z.strictObject({ status: z.enum(['not_found', 'invalid', 'strategist_exists']) }),
])
export type AgentChange = z.infer<typeof AgentChange>
export function configureAgent(tx: Tx, team: OrganizationId, input: ConfigureAgent, pause = false) {
  const a = ConfigureAgent.parse(input)
  const settings = {
    type: a.type,
    name: a.name,
    instructions: a.instructions,
    workTypes: a.workTypes,
    pace: a.pace,
    state: a.state,
    pause,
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
      stopping: z.boolean().optional(),
      lastRunAt: z.int().positive().nullable(),
    }),
  ),
  siteCaps: z.array(SiteCap),
})
export type AgentRecords = z.infer<typeof AgentRecords>
export function overview(tx: Tx, team: OrganizationId) {
  return value(tx, AgentRecords, sql`app.agent_overview(${team})`)
}
export function modelsReady(tx: Tx, team: OrganizationId, grant: string, version: number) {
  return value(tx, z.boolean(), sql`app.agent_models_ready(${team},${grant}::uuid,${version}::integer)`)
}

// Whether agents can work now (agent_service.sql). Facts for a signed-in person.
export const Readiness = z.strictObject({
  modelRate: z.string().nullable().optional(),
  checks: z.array(z.strictObject({ agentId: AgentId, reason: AgentStartReason.nullable() })).optional(),
  reason: AgentStartReason.nullable().optional(),
  organizationId: OrganizationId,
  checkedAt: z.int().positive(),
  source: z.strictObject({
    kind: AgentSource,
    recommended: AgentSource,
    revision: z.int().nonnegative(),
    canChange: z.boolean(),
    options: z.array(z.strictObject({ kind: AgentSource, blockedBy: z.array(SourceBlock) })).min(1),
  }),
  place: z.strictObject({
    kind: AgentEnvironment.shape.kind,
    revision: z.int().nonnegative(),
    lastSeenAt: z.int().positive().nullable(),
    // Whether a live service could open the key it was given.
    keyReady: z.boolean().nullable(),
    slots: z.int().nonnegative().optional(),
    busy: z.int().nonnegative().optional(),
    state: z.enum(['running', 'silent', 'never']),
  }),
})
export type Readiness = z.infer<typeof Readiness>
export function accessReason(tx: Tx, team: OrganizationId, site?: WorkspaceId) {
  return value(
    tx,
    AgentStartReason.nullable(),
    sql`app.agent_access_reason(${team},${site ?? null}::uuid)`,
  )
}
export function startRoom(tx: Tx, s: Scope, agent: AgentId) {
  return value(
    tx,
    z.strictObject({ site: z.int().nonnegative().nullable(), reserved: z.boolean() }).nullable(),
    sql`data.agent_start_room(${s.site},${agent})`,
  )
}
export function readiness(tx: Tx, team: OrganizationId) {
  return value(tx, Readiness, sql`app.agent_readiness(${team})`)
}
export function setSource(tx: Tx, kind: AgentSource, revision: number) {
  return value(
    tx,
    status(['changed', 'same', 'conflict', 'invalid']),
    sql`app.set_agent_source(${kind},${revision}::integer)`,
  )
}
export type Beat = {
  instance: string
  slots: number
  busy: number
  keyReady: boolean
  link?: string | null
  stopping: boolean
}
export async function beat(tx: Tx, b: Beat) {
  await tx.execute(
    sql`SELECT jobs.agent_link_beat(${b.instance},${b.slots}::integer,${b.busy}::integer,
      ${b.keyReady},${b.stopping},${b.link ?? null}::uuid)`,
  )
}

// Website: person actions (bound scope) ------------------------------------------

export function setSiteCap(tx: Tx, s: Scope, monthlyCents: number | null) {
  return value(
    tx,
    z.union([
      z.strictObject({
        status: z.literal('changed'),
        cap: SiteCap,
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
    models: z.array(ModelName),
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
  // The whole price of a model from the list. Admission keeps it with the run.
  price?: ModelPriceProof
}
const StartReplay = z.strictObject({ agentId: AgentId, wakeId: WakeId, waiting: z.boolean() })
export function startReplay(tx: Tx, s: Scope, task: PackageId, cap: number, key: string) {
  return value(
    tx,
    StartReplay.nullable(),
    sql`data.task_start_replay(${s.site},${task},${cap}::integer,${key}::uuid)`,
  )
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
// One run bought through Connect. Null when another source is selected.
const ConnectOffer = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({
    kind: z.literal('connect'),
    grantId: z.uuid(),
    priceVersion: z.int().positive(),
    remaining: z.int().min(0).max(500),
  }),
])
export function connectOffer(tx: Tx, s: Scope) {
  return value(tx, ConnectOffer.nullable(), sql`data.agent_connect_offer(${s.site})`)
}
export type ConnectApproval = Pick<
  DirectApproval,
  'agentId' | 'revision' | 'brief' | 'model' | 'expiresAt'
> & { grantId: string; priceVersion: number; price?: ModelPriceProof }
const SaleOffer = z.strictObject({
  access: z.string().regex(/^[0-9a-f]{64}$/),
  rules: z.int().nonnegative(),
  markupPercent: z.literal(50),
  accountId: z.uuid(),
  accountVersion: z.int().positive(),
  priceVersion: z.int().positive(),
  eurPerUsd: z.string(),
  member: z.uuid(),
  customer: z.uuid(),
  epoch: z.uuid(),
  remaining: z.int().min(0).max(500),
})
export function saleOffer(tx: Tx, s: Scope) {
  return value(tx, SaleOffer.nullable(), sql`data.agent_sale_offer(${s.site})`)
}
export type SaleApproval = Omit<z.infer<typeof SaleOffer>, 'remaining'> &
  Pick<ConnectApproval, 'agentId' | 'revision' | 'brief' | 'model' | 'expiresAt'> & {
    price: ModelPriceProof
  }
export function startSale(
  tx: Tx,
  s: Scope,
  task: PackageId,
  maximumCents: number,
  key: string,
  terms: SaleApproval,
) {
  return value(
    tx,
    StartResult,
    sql`data.sale_agent_start(${s.site},${task},${maximumCents}::integer,${key}::uuid,${JSON.stringify(terms)}::jsonb)`,
  )
}
export function startConnect(
  tx: Tx,
  s: Scope,
  task: PackageId,
  maximumCents: number,
  key: string,
  terms: ConnectApproval,
) {
  return value(
    tx,
    StartResult,
    sql`data.connect_agent_start(${s.site},${task},${maximumCents}::integer,${key}::uuid,${JSON.stringify(terms)}::jsonb)`,
  )
}
export function addInstruction(
  tx: Tx,
  s: Scope,
  task: PackageId,
  text: string,
  key: string,
  // The question this answers.
  replyTo?: number,
) {
  return value(
    tx,
    z.strictObject({
      status: status(['added', 'same', 'conflict', 'invalid', 'not_found', 'limit_reached']),
      briefVersion: z.int().positive().optional(),
    }),
    sql`data.task_instruct(${s.site},${task},${text},${key}::uuid,${replyTo ?? null}::integer)`,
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
export function taskContent(tx: Tx, s: Scope, task: PackageId, proposal: ProposalId) {
  return value(
    tx,
    z.union([
      z.strictObject({ pages: Instruction.shape.pages, files: RepositoryFiles.nullable() }),
      z.strictObject({ status: z.literal('not_found') }),
      z.null(),
    ]),
    sql`data.task_content(${s.site},${task},${proposal})`,
  )
}

type Proof = { seal: string; checksum: string }
export function reviewTask(tx: Tx, s: Scope, task: PackageId, input: ReviewTask, proof?: Proof) {
  return value(
    tx,
    z.union([
      TaskReview.omit({ content: true }).extend({ status: z.literal('review') }),
      approvalFailure,
    ]),
    sql`data.task_result(${s.site},${task},${input.proposalId},${input.briefVersion}::integer,
      ${input.revision}::integer,NULL,NULL,${JSON.stringify(proof ?? {})}::jsonb)`,
  )
}
export function approveTask(tx: Tx, s: Scope, task: PackageId, input: ApproveTask, proof?: Proof) {
  return value(
    tx,
    z.strictObject({ status: status(['approved', 'same', 'conflict', 'not_found']) }),
    input.target === 'start'
      ? sql`data.task_approve(${s.site},${task},'start')`
      : sql`data.task_result(${s.site},${task},${input.proposalId},${input.briefVersion}::integer,
        ${input.revision}::integer,${input.key}::uuid,${input.expiresAt}::bigint,
        ${JSON.stringify({ ...proof, override: input.override })}::jsonb)`,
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
// Website: reading (bound scope) ------------------------------------------------

export const TaskRecord = z.strictObject({
  startReason: AgentStartReason.optional(),
  busyRunId: AgentRunId.nullable(),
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
  number: z.int().positive(),
  priority: TaskPriority,
  // Without stored evidence. The brief carries its goal and pages.
  free: z.boolean(),
  results: z.array(TaskResult),
  links: z.array(TaskLink),
  connections: z.array(TaskConnection),
  people: z.array(TaskPerson),
  order: TaskOrder.nullable(),
  previous: PreviousTask.nullable(),
})
export type TaskRecord = z.infer<typeof TaskRecord>
export function taskRecord(tx: Tx, s: Scope, task: PackageId) {
  return value(tx, TaskRecord.nullable(), sql`data.task_record(${s.site},${task})`)
}
export const TaskOverlay = z.strictObject({
  startReason: AgentStartReason.optional(),
  packageId: PackageId,
  number: z.int().positive(),
  priority: TaskPriority,
  // The membership of the responsible person.
  assigneeId: z.uuid().nullable(),
  changedAt: z.int().positive(),
  requester: ActorRef,
  agentId: AgentId.nullable(),
  assignment: Assignment.pick({ agent: true, provider: true, model: true, chosenBy: true }).nullable(),
  briefVersion: z.int().nonnegative(),
  // Somebody wrote the current brief. Its first version can come from the evidence alone.
  briefed: z.boolean(),
  steps: z.strictObject({ count: z.int().nonnegative(), handedBack: z.int().nonnegative() }),
  lastStep: StepKind.nullable(),
  waitingForUser: z.boolean(),
  wake: z.boolean(),
  running: z.boolean(),
  deferredUntil: z.int().positive().nullable(),
  proposal: z.enum(['ready', 'approved', 'returned']).nullable(),
  implemented: z.boolean(),
})
export type TaskOverlay = z.infer<typeof TaskOverlay>
export function taskOverlay(tx: Tx, s: Scope) {
  return value(tx, z.array(TaskOverlay), sql`data.task_overlay(${s.site})`)
}
export const RunRecords = z.strictObject({
  workspaceId: WorkspaceId,
  costs: z.boolean(),
  runs: z.array(AgentRun),
  week: z.array(RunTotal),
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
export function impactPurchaseRight(tx: Tx, s: Scope) {
  return value(tx, z.boolean(), sql`app.grant_allows(${s.site},'actions','buy')`)
}

// Second step (action_agents_2.sql) ----------------------------------------------

export function setTimeZone(tx: Tx, team: OrganizationId, zone: string) {
  return value(
    tx,
    z.strictObject({ status: z.enum(['changed', 'same', 'invalid']), timeZone: z.string() }),
    sql`app.set_time_zone(${team},${zone})`,
  )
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
    price?: ModelPriceProof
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
// Session of an owner. Creates a fresh grant for one to 720 hours.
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
    hours?: number | undefined
  },
) {
  return value(
    tx,
    z.union([
      z.strictObject({ id: z.uuid(), expires: z.number().nullable() }),
      z.strictObject({ error: z.enum(['conflict', 'limit_reached']) }),
    ]),
    sql`app.issue_agent_device(${input.subject},${input.workspaceId},${input.channel},${input.label},${input.endpoint},
      ${input.fingerprint},${input.requestKey}::uuid,${input.confirmedDomain},${input.hours ?? 1}::integer)`,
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

// What decides the next start of each agent, readable for connections as well.
export const SiteAgents = z.strictObject({
  automaticStarts: z.boolean(),
  timeZone: z.string().min(1).max(64),
  agents: z.array(
    Agent.pick({
      agentId: true,
      type: true,
      name: true,
      state: true,
      pace: true,
      createdAt: true,
    }).extend({ lastRunAt: z.int().positive().nullable() }),
  ),
})
export type SiteAgents = z.infer<typeof SiteAgents>
export function siteAgents(tx: Tx, s: Scope) {
  return value(tx, SiteAgents, sql`data.site_agents(${s.site})`)
}

// Schedule (agent_schedule.sql) ---------------------------------------------------

export const ScheduleRecord = AgentSchedule.omit({ starts: true }).extend({
  timeZone: z.string().min(1).max(64),
  starts: z.array(
    z.strictObject({
      agentId: AgentId,
      workspaceId: WorkspaceId,
      pace: Agent.shape.pace,
      blockedBy: StartBlock.nullable(),
      reason: AgentStartReason.nullable().optional(),
      lastReason: AgentStartReason.nullable().optional(),
      slot: z.int().positive().nullable(),
      outcome: StartOutcome.nullable(),
      checkedAt: z.int().positive().nullable(),
      packageId: PackageId.nullable(),
      runId: AgentRunId.nullable(),
    }),
  ),
})
export type ScheduleRecord = z.infer<typeof ScheduleRecord>
export function scheduleView(tx: Tx, team: OrganizationId) {
  return value(tx, ScheduleRecord, sql`app.agent_schedule_view(${team})`)
}
export function setSchedule(tx: Tx, team: OrganizationId, input: SetAgentSchedule) {
  const stamp = input.active ? input.stamp : null
  return value(
    tx,
    z.enum(['changed', 'same', 'conflict', 'spending']),
    sql`app.set_agent_schedule(${team},${input.active},${input.revision}::integer,${stamp}::text)`,
  )
}
export function stopTask(tx: Tx, s: Scope, task: PackageId) {
  return value(
    tx,
    z.enum(['stopping', 'stopped', 'idle', 'not_found']),
    sql`data.stop_task(${s.site},${task})`,
  )
}
