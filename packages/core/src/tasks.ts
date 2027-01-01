import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CompanyFacts,
  AddInstruction,
  type AgentId,
  AgentRunId,
  ApproveTask,
  AssignTask,
  BriefSummary,
  DismissalCode,
  Instruction,
  IssueProposer,
  ModelName,
  ModelProvider,
  OriginKind,
  ProposalId,
  ProposerGrants,
  ProposerIssued,
  ProposerRevoked,
  PullTask,
  ReviewTask,
  RemoveTask,
  RunsView,
  TaskAssigned,
  TaskAssignmentOptions,
  TaskDetail,
  TaskPulled,
  type ActorRef,
  type Agent,
  type AgentWork,
  type Lane,
  type Requester,
  type StoredBrief,
} from '@crawlfoundry/contracts/agents'
import { workListLimit } from '@crawlfoundry/contracts/evidence'
import { AgentRunQuery, TaskApproved, TaskBoard } from '@crawlfoundry/contracts/task-work'
import { readerKeyPrefix } from '@crawlfoundry/contracts/settings'
import {
  agents,
  company,
  settings,
  taskWork,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { publications } from '@crawlfoundry/database/repository'
import type { PublicationStage } from '@crawlfoundry/contracts/repository'
import { contentGate, requireDecision } from './content-gate.ts'
import { attachChange, TaskChange } from './repository-change.ts'
import { stageOf } from './repository-stage.ts'
import { Fault, digest } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { scheduledStart } from './agents.ts'
import { companyFacts } from './agent-company.ts'
import { taskProgress } from './agent-roles.ts'
import { platformProvider } from './providers/agent-models.ts'
export { cloudInstruction, InstructionRequest, InstructionResult } from './cloud-instruction.ts'

// Tasks of the Action Center (ADR 0012). Work of a connection is in task-work.ts. The raw brief stays on the server, the page sees its summary.
// Start now and Approve change money or results and run only for a session.

// What the task page may show of the brief. Evidence, constraints, approvals
// and the budget cap of the brief stay on the server.
export function briefSummary(brief: StoredBrief | null): BriefSummary | null {
  if (!brief) return null
  const body = brief.body
  return BriefSummary.parse({
    goal: body.goal,
    rationale: body.rationale,
    affected: body.affected,
    acceptance: body.acceptance,
    userInstructions: body.userInstructions,
    knowledge: [...new Set(body.knowledge.map((k) => k.topic))],
    verify: body.verify,
  })
}

export function requester(
  ref: ActorRef,
  team: readonly { agentId: AgentId; type: Agent['type'] }[],
  subject: string | null,
): Requester {
  if (ref.startsWith('agent:')) {
    const agent = team.find((a) => a.agentId === ref.slice(6))
    return agent
      ? { kind: 'agent', agentId: agent.agentId, type: agent.type }
      : { kind: 'source', source: 'agent' }
  }
  if (ref.startsWith('proposer:')) return { kind: 'connection' }
  if (ref.startsWith('user:')) return { kind: 'user', mine: ref.slice(5) === subject }
  const source = OriginKind.safeParse(ref.slice(7))
  return { kind: 'source', source: ref.startsWith('source:') && source.success ? source.data : 'agent' }
}

// The column of agent work. Evidence-based columns of other tasks stay in the browser.
export function lane(work: {
  decided: boolean
  proposal: 'ready' | 'approved' | 'returned' | null
  waitingForUser: boolean
  wake: boolean
  running: boolean
  plannedAt: number | null
  selected?: boolean
  // Progress of a change that goes live through GitHub.
  publication?: PublicationStage | null
}): Lane {
  // Only a change found on the live website is done. A merge is not.
  if (work.publication === 'live') return 'done'
  if (work.publication) {
    // Handed back: the agent works on it again before anything else can go live.
    const idle = work.publication === 'ready' || work.publication === 'stopped'
    return idle && (work.wake || work.running) ? 'working' : 'live'
  }
  if (work.decided || work.proposal === 'approved') return 'done'
  if (work.proposal === 'ready' || work.waitingForUser) return 'review'
  if (work.wake || work.running) return 'working'
  return work.plannedAt === null && !work.selected ? 'review' : 'planned'
}

function planned(agentId: AgentId | null | undefined, team: agents.SiteAgents, now: number) {
  const agent = team.agents.find((a) => a.agentId === agentId)
  return agent ? scheduledStart(team, agent, now) : null
}
const subject = (actor: Principal) => (actor.kind === 'session' ? actor.subject : null)

// Agent work of every task that somebody besides the plan touched, with the
// stored state behind it.
export async function agentWork(tx: Tx, s: Scope, actor: Principal, now: number) {
  const site = await agents.siteAgents(tx, s)
  const changes = new Map((await publications(tx, s)).map((row) => [row.packageId, stageOf(row, now)]))
  const stored = await agents.taskOverlay(tx, s)
  const selected = new Set(await taskWork.reviewPlanned(tx, s))
  const work = new Map<PackageId, AgentWork>()
  for (const t of stored) {
    if (
      !selected.has(t.packageId) &&
      !t.startReason &&
      !t.briefed &&
      !t.steps.count &&
      !t.wake &&
      !t.running &&
      t.proposal === null &&
      t.deferredUntil === null &&
      t.priority === 'normal'
    )
      continue
    const plannedAt = planned(t.assignment?.agent ?? t.agentId, site, now)
    work.set(t.packageId, {
      requester: requester(t.requester, site.agents, subject(actor)),
      ...(t.assignment ? { assignment: t.assignment } : {}),
      briefVersion: t.briefVersion,
      steps: t.steps,
      ...(t.startReason && { startReason: t.startReason }),
      lane: lane({
        decided: false,
        selected: selected.has(t.packageId),
        ...t,
        plannedAt,
        publication: changes.get(t.packageId) ?? null,
      }),
      ...(t.proposal === 'ready' && { proposed: true as const }),
      ...(t.proposal === 'returned' && { returned: true as const }),
      ...(t.waitingForUser && t.proposal !== 'ready' && { asks: true as const }),
      ...(t.implemented && { implemented: true as const }),
      ...(plannedAt === null ? {} : { plannedAt }),
      ...(t.deferredUntil === null ? {} : { deferredUntil: t.deferredUntil }),
      ...(t.priority !== 'normal' && { priority: t.priority }),
    })
  }
  return { stored, work }
}
export { TaskBoard }
export function taskBoard(db: Database, actor: Principal, site: WorkspaceId, offset = 0) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), TaskBoard, async (tx, s) => {
    const { work } = await agentWork(tx, s, actor, Date.now())
    const free = await taskWork.freePage(tx, s, offset)
    const end = offset + workListLimit
    return {
      workspaceId: s.site,
      tasks: [...work].slice(offset, end).map(([packageId, w]) => ({ packageId, ...w })),
      free: free.slice(0, workListLimit),
      more: free.length > workListLimit || work.size > end,
    }
  })
}

export async function readDetail(
  tx: Tx,
  s: Scope,
  actor: Principal,
  record: agents.TaskRecord,
  now: number,
): Promise<TaskDetail> {
  const site = await agents.siteAgents(tx, s)
  const team = site.agents
  const known = [...team, ...record.agents.filter((a) => !team.some((t) => t.agentId === a.agentId))]
  const assignment = record.brief?.body.assignment ?? null
  const progress = taskProgress(record.steps)
  const worker = assignment && known.find((a) => a.agentId === assignment.agent)
  const plannedAt = planned(assignment?.agent ?? record.brief?.agentId, site, now)
  const [change] = await publications(tx, s, record.packageId)
  return {
    workspaceId: s.site,
    packageId: record.packageId,
    revision: s.revision,
    requester: requester(record.origin.requester, known, subject(actor)),
    worker:
      assignment && worker
        ? {
            agentId: worker.agentId,
            type: worker.type,
            name: worker.name,
            provider: assignment.provider,
            model: assignment.model,
            chosenBy: assignment.chosenBy,
          }
        : null,
    briefVersion: record.brief?.version ?? 0,
    summary: briefSummary(record.brief),
    stated: (record.brief?.body.evidence ?? []).flatMap(({ source, ref, label, value, url }) =>
      source === 'stated' ||
      (source === 'search_console' && ref.startsWith('search:')) ||
      (actor.kind === 'session' &&
        ref.startsWith('support:') &&
        (source === 'rankings' || source === 'domain_profile'))
        ? { label, value, url }
        : [],
    ),
    steps: record.steps.slice(-200),
    handedBack: progress.handbacks,
    proposal: record.proposal,
    runs: record.runs.slice(0, 20),
    ...(record.startReason && { startReason: record.startReason }),
    wake: record.wake,
    dismissal: record.dismissal,
    lane: lane({
      decided: record.decision !== null,
      selected: (await taskWork.reviewPlanned(tx, s)).includes(record.packageId),
      proposal:
        record.proposal?.state === 'ready' || record.proposal?.state === 'approved'
          ? record.proposal.state
          : null,
      waitingForUser: progress.waitingForUser,
      wake: record.wake !== null,
      running: record.runs.some((r) => ['queued', 'running', 'claimed'].includes(r.state)),
      plannedAt,
      publication: change ? stageOf(change, now) : null,
    }),
    priority: record.priority,
    results: record.results,
    links: record.links,
    connections: record.connections,
    people: record.people,
    order: record.order,
    previous: record.previous,
  }
}
export function taskDetail(db: Database, actor: Principal, site: WorkspaceId, task: PackageId) {
  const id = PackageId.parse(task)
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), TaskDetail, async (tx, s) => {
    const record = await agents.taskRecord(tx, s, id)
    return record ? readDetail(tx, s, actor, record, Date.now()) : undefined
  })
}

export { startTask, StartResult, StartAccepted } from './agent-task-start.ts'

export const InstructionAdded = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  status: z.enum(['added', 'same']),
  // A repeated key answers same with the version it added.
  briefVersion: z.int().positive(),
})
export function addInstruction(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: AddInstruction,
) {
  const id = PackageId.parse(task)
  const input = AddInstruction.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const result = await agents.addInstruction(tx, s, id, input.text, input.key, input.replyTo)
    if (result.status === 'not_found') throw new Fault('not_found')
    if (result.status === 'invalid') throw new Fault('invalid_request')
    if (result.status === 'limit_reached') throw new Fault('limit_reached')
    if (result.status === 'conflict') throw new Fault('conflict')
    return InstructionAdded.parse({
      workspaceId: s.site,
      packageId: id,
      status: result.status,
      briefVersion: result.briefVersion,
    })
  })
}

// Display only the current website's management choices. The existing assignment
// and pickup commands remain responsible for checking authority and revisions.
export function taskAssignmentOptions(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
) {
  const id = PackageId.parse(task)
  return moduleQuery(
    'agents',
    db,
    actor,
    WorkspaceId.parse(site),
    TaskAssignmentOptions,
    async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      const record = await agents.taskRecord(tx, s, id)
      if (!record) return undefined
      const { environment, agents: team } = await agents.overview(tx, s.org)
      const { kind, revision, changedAt } = environment
      const local = kind !== 'crawlfoundry'
      const choices = team.flatMap(({ agentId, name, type, workspaceId, revision, state, model }) => {
        if (!local || state !== 'active' || (workspaceId && workspaceId !== s.site)) return []
        const fixed = model.policy === 'fixed' ? model.fixedModel : null
        if (fixed && (fixed.provider !== platformProvider || fixed.connectionId)) return []
        return [{ agentId, name, type, revision, fixedModel: fixed?.model ?? null }]
      })
      const devices =
        local && changedAt !== null
          ? (await agents.proposerGrants(tx, s))
              .filter((g) => g.kind === 'mcp' && g.active && g.approvedAt >= changedAt)
              .map(({ grantId, client, expiresAt }) => ({ grantId, client, expiresAt }))
          : []
      const brief = record.brief
      const target = brief?.body.assignment
      const binding = brief?.body.external
      const assignment =
        target && binding
          ? {
              agentId: target.agent,
              grantId: binding.grantId,
              model: target.model,
              current:
                target.briefVersion === brief.version &&
                binding.environment === kind &&
                binding.environmentRevision === revision &&
                devices.some((device) => device.grantId === binding.grantId) &&
                choices.some((a) => a.agentId === target.agent && a.revision === binding.agentRevision),
            }
          : null
      return {
        workspaceId: s.site,
        packageId: id,
        revision: s.revision,
        briefVersion: brief?.version ?? 0,
        environment: { kind, revision },
        agents: choices,
        devices,
        assignment,
      }
    },
  )
}

export function assignTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: AssignTask,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const id = PackageId.parse(task)
  const input = AssignTask.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const result = await agents.assignTask(tx, s, id, input)
    if (!('briefVersion' in result)) throw new Fault(result.status)
    return TaskAssigned.parse({ workspaceId: s.site, packageId: id, ...result })
  })
}

export const TaskRemoved = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  status: z.enum(['removed', 'same']),
  code: DismissalCode,
  // Not now returns the task at this time. Lasting reasons keep it away.
  until: z.int().positive().nullable(),
})
export function removeTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: RemoveTask,
) {
  const id = PackageId.parse(task)
  const input = RemoveTask.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const note = input.note?.trim() || null
    const result = await agents.removeTask(tx, s, id, input.code, note, input.key)
    if (result.status === 'not_found') throw new Fault('not_found')
    if (result.status === 'invalid') throw new Fault('invalid_request')
    if (result.status === 'conflict') throw new Fault('conflict')
    return TaskRemoved.parse({
      workspaceId: s.site,
      packageId: id,
      status: result.status,
      code: input.code,
      until: result.until ?? null,
    })
  })
}

async function taskGate(tx: Tx, s: Scope, task: PackageId, proposal: ProposalId) {
  const result = await agents.taskContent(tx, s, task, proposal)
  if (!result) throw new Fault('conflict')
  if ('status' in result) throw new Fault('not_found', { reason: 'task_removed' })
  const { content, seal } = await contentGate(tx, s, result.pages, result.files ?? [])
  return { content, proof: { seal, checksum: content.checksum } }
}

export async function reviewTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: ReviewTask,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const id = PackageId.parse(task)
  const input = ReviewTask.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const { content, proof } = await taskGate(tx, s, id, input.proposalId)
    const result = await agents.reviewTask(tx, s, id, input, proof)
    if (result.status !== 'review') throw new Fault(result.status)
    return { key: result.key, expiresAt: result.expiresAt, content }
  })
}

export { TaskApproved }
// Approval on the result level. SQL allows it only for a managing session.
export async function approveTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: ApproveTask,
) {
  const id = PackageId.parse(task)
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const input = ApproveTask.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const gate = input.target === 'result' ? await taskGate(tx, s, id, input.proposalId) : undefined
    if (gate && input.target === 'result') requireDecision(gate.content, input.override)
    const result = await agents.approveTask(tx, s, id, input, gate?.proof)
    if (result.status === 'not_found') throw new Fault('not_found', { reason: 'task_removed' })
    if (result.status === 'conflict') throw new Fault('conflict')
    return TaskApproved.parse({
      workspaceId: s.site,
      packageId: id,
      status: result.status,
      target: input.target,
    })
  })
}

// Runs with cost per run and the week's sum per agent. Null costs for the customer role.
export async function runPage(tx: Tx, s: Scope, query: z.output<typeof AgentRunQuery>) {
  const { costs, runs } = await taskWork.runs(tx, s, query)
  const items = runs.slice(0, query.limit)
  const last = items.at(-1)
  return {
    workspaceId: s.site,
    costs,
    items,
    nextCursor: last && runs.length > items.length ? last.createdAt + '.' + last.runId : null,
  }
}
export function agentRuns(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  raw: AgentRunQuery = { limit: 200 },
) {
  const query = AgentRunQuery.parse(raw)
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), RunsView, async (tx, s) => {
    const { items, ...page } = await runPage(tx, s, query)
    const { week } = await agents.runs(tx, s, 1)
    return { ...page, runs: items, week }
  })
}

// MCP proposers (ADR 0012, phase A). An owner grants one external agent a key
// for one website. It reads open tasks, takes one for 30 minutes and hands in
// an instruction for a person. Approving, starting and removing stay with
// people in a session. External runs carry no money.

function proposer(actor: Principal) {
  if (actor.kind !== 'mcp') throw new Fault('forbidden')
  return actor
}
const forbidden = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'forbidden'

// Whether the presented key may propose work for the website. SQL checks the
// grant, the module and the owner's write access again on every call.
export async function proposerAccess(db: Database, actor: Principal, site: WorkspaceId) {
  if (actor.kind !== 'mcp') return false
  try {
    await db.read(actor, (tx) => agents.proposerAgenda(tx, WorkspaceId.parse(site), 1))
    return true
  } catch (error) {
    if (forbidden(error)) return false
    throw error
  }
}

// Only what a person confirmed for this website, and only on request.
async function facts(tx: Tx, site: WorkspaceId, wanted: boolean | undefined) {
  const profile = wanted ? await company.proposer(tx, site) : null
  return profile ? { company: companyFacts(profile) } : {}
}
export const ProposerAgenda = agents.ProposerAgenda.extend({ company: CompanyFacts.optional() })
export type ProposerAgenda = z.infer<typeof ProposerAgenda>
export function proposerAgenda(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  ask: { limit?: number | undefined; company?: boolean | undefined } = {},
): Promise<ProposerAgenda> {
  const w = WorkspaceId.parse(site)
  return db.read(proposer(actor), async (tx) => ({
    ...(await agents.proposerAgenda(tx, w, ask.limit)),
    ...(await facts(tx, w, ask.company)),
  }))
}

export function pullTask(db: Database, actor: Principal, site: WorkspaceId, raw: PullTask) {
  const input = PullTask.parse(raw)
  if (input.workspaceId !== site) throw new Fault('forbidden')
  return db.write(proposer(actor), async (tx) => {
    const result = await agents.proposerPull(tx, input)
    if (result.status === 'conflict') throw new Fault('conflict')
    const { task } = result
    return TaskPulled.parse({
      workspaceId: site,
      status: result.status === 'no_agent' ? 'noAgent' : result.status,
      task: task ? { ...task, ...(await facts(tx, site, input.company)) } : null,
      notice: TaskPulled.shape.notice.value,
    })
  })
}

export const ClaimTask = z.strictObject({
  packageId: PackageId,
  // Repeat the same key after a lost answer. A new key is a new attempt.
  requestId: z.uuid(),
  provider: ModelProvider.optional(),
  model: ModelName.optional(),
})
export type ClaimTask = z.infer<typeof ClaimTask>
// Busy, limit and noAgent are answers, not failures: another agent works on
// the task, the key holds three claims or the organization has no strategist.
export const TaskClaim = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  status: z.enum(['claimed', 'same', 'busy', 'limit', 'noAgent']),
  runId: AgentRunId.nullable(),
  generation: z.int().positive().nullable(),
  leaseUntil: z.int().positive().nullable(),
})
export type TaskClaim = z.infer<typeof TaskClaim>
export function claimTask(db: Database, actor: Principal, site: WorkspaceId, raw: ClaimTask) {
  const input = ClaimTask.parse(raw)
  const w = WorkspaceId.parse(site)
  return db.write(proposer(actor), async (tx) => {
    const client = {
      ...(input.provider && { provider: input.provider }),
      ...(input.model && { model: input.model }),
    }
    const result = await agents.proposerClaim(tx, w, input.packageId, client, input.requestId)
    if (result.status === 'not_found') throw new Fault('not_found')
    if (result.status === 'invalid') throw new Fault('invalid_request')
    if (result.status === 'conflict') throw new Fault('conflict')
    return TaskClaim.parse({
      workspaceId: w,
      packageId: input.packageId,
      status: result.status === 'no_agent' ? 'noAgent' : result.status,
      runId: result.runId ?? null,
      generation: result.generation ?? null,
      leaseUntil: result.leaseUntil ?? null,
    })
  })
}

const Claimed = z.strictObject({ runId: AgentRunId, generation: z.int().positive() })
export const ProposeTask = Claimed.extend({
  packageId: PackageId,
  // Also the proposal's identity. Repeat it after a lost answer.
  requestId: z.uuid(),
  summary: z.string().trim().min(1).max(4000),
  instruction: Instruction,
  // Complete new file contents, only with a connected repository.
  change: TaskChange.optional(),
})
export type ProposeTask = z.infer<typeof ProposeTask>
export const TaskProposed = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  status: z.enum(['ready', 'same']),
  proposalId: ProposalId,
})
// The instruction waits for a person. It replaces a ready one of the task.
export function proposeTask(db: Database, actor: Principal, site: WorkspaceId, raw: ProposeTask) {
  const input = ProposeTask.parse(raw)
  const w = WorkspaceId.parse(site)
  const proposal = ProposalId.parse(input.requestId)
  return db.write(proposer(actor), async (tx) => {
    const result = await agents.proposerSubmit(
      tx,
      w,
      input,
      input.packageId,
      proposal,
      input.summary,
      input.instruction,
      input.requestId,
    )
    if (result.status === 'not_found') throw new Fault('not_found')
    if (result.status === 'invalid') throw new Fault('invalid_request')
    if (result.status === 'conflict') throw new Fault('conflict')
    const proposalId = result.proposalId ?? proposal
    if (input.change) {
      const { runId, generation, packageId, change } = input
      const fresh = result.status === 'ready'
      await attachChange(tx, w, { runId, generation, packageId, proposalId, fresh }, change)
    }
    return TaskProposed.parse({
      workspaceId: w,
      packageId: input.packageId,
      status: result.status,
      proposalId,
    })
  })
}

// Diagnostics only. Keys, tokens and model secrets never belong here.
export const ReportProgress = Claimed.extend({
  kind: z.enum(['tool', 'note']),
  tool: z
    .string()
    .regex(/^[a-z][a-z0-9_.-]{0,79}$/)
    .optional(),
  note: z.string().trim().min(1).max(1000).optional(),
})
export type ReportProgress = z.infer<typeof ReportProgress>
export const ProgressReported = z.strictObject({
  workspaceId: WorkspaceId,
  runId: AgentRunId,
  seq: z.int().positive(),
  leaseUntil: z.int().positive(),
})
export function reportProgress(db: Database, actor: Principal, site: WorkspaceId, raw: ReportProgress) {
  const input = ReportProgress.parse(raw)
  const w = WorkspaceId.parse(site)
  const detail = { ...(input.tool && { tool: input.tool }), ...(input.note && { note: input.note }) }
  return db.write(proposer(actor), async (tx) => {
    const result = await agents.proposerReport(tx, w, input, input.kind, detail)
    if (result.status === 'invalid') throw new Fault('invalid_request')
    if (result.status === 'limit_reached') throw new Fault('limit_reached')
    if (result.status === 'conflict') throw new Fault('conflict')
    return ProgressReported.parse({
      workspaceId: w,
      runId: input.runId,
      seq: result.seq,
      leaseUntil: result.leaseUntil,
    })
  })
}

export const ReleaseTask = Claimed.extend({
  outcome: z.enum(['released', 'failed']),
  note: z.string().trim().min(1).max(500).optional(),
})
export type ReleaseTask = z.infer<typeof ReleaseTask>
export const TaskReleased = z.strictObject({
  workspaceId: WorkspaceId,
  runId: AgentRunId,
  status: z.enum(['released', 'failed', 'same']),
})
// Gives the task back. A ready proposal stays for the person to decide.
export function releaseTask(db: Database, actor: Principal, site: WorkspaceId, raw: ReleaseTask) {
  const input = ReleaseTask.parse(raw)
  const w = WorkspaceId.parse(site)
  return db.write(proposer(actor), async (tx) => {
    const result = await agents.proposerRelease(tx, w, input, input.outcome, input.note ?? null)
    if (result.status === 'not_found') throw new Fault('not_found')
    if (result.status === 'invalid') throw new Fault('invalid_request')
    if (result.status === 'conflict') throw new Fault('conflict')
    return TaskReleased.parse({ workspaceId: w, runId: input.runId, status: result.status })
  })
}

// Keys for proposers, managed in a session. Only an owner issues one, for the
// confirmed domain and for the confirmed hours. Managers see and revoke them.
export { IssueProposer, ProposerGrants, ProposerIssued, ProposerRevoked }
export function issueProposer(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  raw: IssueProposer,
  origin: string,
) {
  const input = IssueProposer.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    if (!(await settings.preferences(tx, s)).owner) throw new Fault('forbidden')
    if (input.domain !== s.domain) throw new Fault('conflict')
    const resource = settings.resourceFor(origin, 'mcp')
    const token = readerKeyPrefix + randomBytes(32).toString('hex')
    const issued = await agents.issueWorkProposer(tx, {
      subject: s.actor,
      workspaceId: s.site,
      channel: 'mcp',
      label: input.client,
      endpoint: resource,
      fingerprint: digest(token),
      requestKey: input.requestId,
      confirmedDomain: input.domain,
      hours: input.hours,
    })
    if ('error' in issued) throw new Fault(issued.error)
    return ProposerIssued.parse({
      workspaceId: s.site,
      grantId: issued.id,
      client: input.client,
      resource,
      token,
      expiresAt: issued.expires,
    })
  })
}

export function proposerGrants(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), ProposerGrants, async (tx, s) => ({
    workspaceId: s.site,
    grants: await agents.proposerGrants(tx, s),
  }))
}

// Ends the grant's claims at once. Its reading rights stay with the reader key.
export function revokeProposer(db: Database, actor: Principal, site: WorkspaceId, grantId: string) {
  const id = z.uuid().parse(grantId)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    if (!(await agents.revokeWorkProposer(tx, s, id))) throw new Fault('not_found')
    return ProposerRevoked.parse({ workspaceId: s.site, grantId: id, revoked: true })
  })
}

export { stopTask } from './agent-starts.ts'
