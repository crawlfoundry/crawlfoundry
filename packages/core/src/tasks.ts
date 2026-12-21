import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AddInstruction,
  AgentId,
  AgentRunId,
  AgentWork,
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
  RepositoryCheck,
  ReviewTask,
  RemoveTask,
  RunsView,
  StartQuote,
  StartTask,
  TaskApproved,
  TaskAssigned,
  TaskDetail,
  TaskPulled,
  WakeId,
  type ActorRef,
  type Agent,
  type Lane,
  type Requester,
  type StoredBrief,
} from '@crawlfoundry/contracts/agents'
import { readerKeyPrefix } from '@crawlfoundry/contracts/settings'
import {
  agents,
  readBalance,
  repositoryRead,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { settings as repositorySettings } from '@crawlfoundry/database/repository'
import { Fault, digest } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { scheduledStart } from './agents.ts'
import { taskProgress } from './agent-roles.ts'
import { platformModels, platformProvider, rateOf, resolveModel } from './providers/agent-models.ts'
export { cloudInstruction, InstructionRequest, InstructionResult } from './cloud-instruction.ts'

// Tasks of the Action Center (ADR 0012). Only signed-in sessions read and
// change them. The raw brief stays on the server, the page sees its summary.
// Start now and Approve change money or results and run only for a session.

type Known = agents.AgentRecords['agents'][number]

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
  if (ref.startsWith('user:')) return { kind: 'user', mine: ref.slice(5) === subject }
  const source = OriginKind.safeParse(ref.slice(7))
  return { kind: 'source', source: ref.startsWith('source:') && source.success ? source.data : 'agent' }
}

// The column of agent work. Evidence-based columns of other tasks stay in the browser.
export function lane(work: {
  decided: boolean
  proposal: 'ready' | 'approved' | null
  waitingForUser: boolean
  wake: boolean
  running: boolean
  plannedAt: number | null
}): Lane {
  if (work.decided || work.proposal === 'approved') return 'done'
  if (work.proposal === 'ready' || work.waitingForUser) return 'review'
  if (work.wake || work.running) return 'working'
  return work.plannedAt === null ? 'review' : 'planned'
}

function planned(agentId: AgentId | null | undefined, team: agents.AgentRecords, now: number) {
  const agent = team.agents.find((a) => a.agentId === agentId)
  return agent ? scheduledStart(team, agent, now) : null
}
const subject = (actor: Principal) => (actor.kind === 'session' ? actor.subject : null)

// Board: agent work of every task that an agent, a wake or a dismissal touched.
export const TaskBoard = z.strictObject({
  workspaceId: WorkspaceId,
  tasks: z.array(AgentWork.extend({ packageId: PackageId })).max(5000),
})
export type TaskBoard = z.infer<typeof TaskBoard>
export function taskBoard(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), TaskBoard, async (tx, s) => {
    const now = Date.now()
    const overview = await agents.overview(tx, s.org)
    const team = overview.agents
    const tasks = (await agents.taskOverlay(tx, s))
      .filter(
        (t) =>
          t.briefVersion > 0 ||
          t.steps.count > 0 ||
          t.wake ||
          t.running ||
          t.proposal !== null ||
          t.deferredUntil !== null,
      )
      .map((t) => {
        const plannedAt = planned(t.assignment?.agent ?? t.agentId, overview, now)
        return {
          packageId: t.packageId,
          requester: requester(t.requester, team, subject(actor)),
          ...(t.assignment ? { assignment: t.assignment } : {}),
          briefVersion: t.briefVersion,
          steps: t.steps,
          lane: lane({ decided: false, ...t, plannedAt }),
          ...(plannedAt === null ? {} : { plannedAt }),
          ...(t.deferredUntil === null ? {} : { deferredUntil: t.deferredUntil }),
        }
      })
    return { workspaceId: s.site, tasks }
  })
}

export function taskDetail(db: Database, actor: Principal, site: WorkspaceId, task: PackageId) {
  const id = PackageId.parse(task)
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), TaskDetail, async (tx, s) => {
    const record = await agents.taskRecord(tx, s, id)
    if (!record) return undefined
    const now = Date.now()
    const overview = await agents.overview(tx, s.org)
    const team = overview.agents
    const known = [...team, ...record.agents.filter((a) => !team.some((t) => t.agentId === a.agentId))]
    const assignment = record.brief?.body.assignment ?? null
    const progress = taskProgress(record.steps)
    const worker = assignment && known.find((a) => a.agentId === assignment.agent)
    const plannedAt = planned(assignment?.agent ?? record.brief?.agentId, overview, now)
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
      steps: record.steps.slice(-200),
      handedBack: progress.handbacks,
      proposal: record.proposal,
      runs: record.runs.slice(0, 20),
      wake: record.wake,
      dismissal: record.dismissal,
      lane: lane({
        decided: record.decision !== null,
        proposal:
          record.proposal?.state === 'ready' || record.proposal?.state === 'approved'
            ? record.proposal.state
            : null,
        waitingForUser: progress.waitingForUser,
        wake: record.wake !== null,
        running: record.runs.some((r) => ['queued', 'running', 'claimed'].includes(r.state)),
        plannedAt,
      }),
    }
  })
}

// The agent that would work on the task: the latest brief's agent, else the
// strategist of the website, else the one of the organization (data.task_target).
function target(record: agents.TaskRecord, team: readonly Known[]) {
  const author = record.brief?.agentId
  const strategists = team.filter((a) => a.role === 'strategist')
  return (
    team.find((a) => a.agentId === author) ??
    strategists.find((a) => a.workspaceId !== null) ??
    strategists.find((a) => a.workspaceId === null)
  )
}

// Spending the user can still allow: remaining agent budget of the month, the
// website cap and the available balance. Admission checks all three again.
async function quote(
  tx: Tx,
  s: Scope,
  id: PackageId,
  check?: RepositoryCheck,
  expiresAt = Date.now() + 300_000,
) {
  const record = await agents.taskRecord(tx, s, id)
  if (!record || record.decision !== null) throw new Fault('not_found')
  // The customer role never sees money, so it cannot approve spending.
  if (!record.costs) throw new Fault('forbidden')
  const overview = await agents.overview(tx, s.org)
  if (overview.environment.kind !== 'crawlfoundry') throw new Fault('conflict')
  const agent = target(record, overview.agents)
  if (!agent || agent.state !== 'active') throw new Fault('conflict')
  const limits = [Math.max(0, agent.budgetCents - (agent.monthUsedCents ?? 0))]
  const cap = overview.siteCaps.find((c) => c.workspaceId === s.site)
  if (cap) limits.push(cap.monthlyCents)
  const payer = await agents.funding(tx, s)
  if (!payer) throw new Fault('conflict')
  if (check) {
    if (payer.kind !== 'direct' || agent.role !== 'maker' || !record.brief) throw new Fault('conflict')
    const { connection } = await repositorySettings(tx, s)
    if (
      !connection ||
      connection.repositoryId !== check.repositoryId ||
      connection.revision !== check.revision ||
      (connection.root && check.paths.some((path) => !path.startsWith(connection.root + '/')))
    )
      throw new Fault('conflict')
  }
  let terms: agents.DirectApproval | undefined
  if (payer.kind === 'direct') {
    const choice = resolveModel({
      agentId: agent.agentId,
      policy: agent.model,
      assignment: record.brief?.body.assignment ?? null,
      available: platformModels.map((m) => ({
        model: m.model,
        label: m.label,
        provider: platformProvider,
        available: payer.models.includes(m.model),
      })),
    })
    if (
      !choice ||
      choice.provider !== platformProvider ||
      expiresAt <= Date.now() ||
      expiresAt > Date.now() + 300_000
    )
      throw new Fault('conflict')
    terms = {
      agentId: agent.agentId,
      revision: agent.revision,
      brief: record.brief?.version ?? 1,
      model: choice.model,
      profile: payer.profile,
      expiresAt,
      // The path grammar excludes colons. SQL rechecks this ordered selection at admission.
      ...(check && {
        repositoryCheck: digest(
          [check.kind, check.repositoryId, check.revision, check.commit, ...check.paths].join(':'),
        ),
      }),
      ...rateOf(choice.model),
    }
    limits.push(payer.remaining)
  } else {
    const balance = await readBalance(tx, s.org)
    if (balance?.availableCents == null) throw new Fault('conflict')
    limits.push(Math.max(0, balance.availableCents))
  }
  const availableCents = Math.min(...limits, 1_000_000)
  const maximumCents = Math.min(record.brief?.body.budgetCapCents ?? availableCents, availableCents)
  if (terms && maximumCents === 0) throw new Fault('conflict')
  const offer = StartQuote.parse({
    ...(check && { repositoryCheck: check }),
    agentId: agent.agentId,
    plannedAt: terms ? null : scheduledStart(overview, agent, Date.now()),
    maximumCents,
    availableCents,
    ...(terms &&
      payer.kind === 'direct' && {
        direct: {
          model: terms.model,
          eurPerUsd: payer.eurPerUsd,
          ...rateOf(terms.model),
          expiresAt,
          proof: digest(JSON.stringify([s.org, s.site, id, terms, maximumCents])),
        },
      }),
  })
  return { offer, terms }
}

export const StartAccepted = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  status: z.enum(['requested', 'same']),
  wakeId: WakeId.nullable(),
  agentId: AgentId,
})
export type StartAccepted = z.infer<typeof StartAccepted>
export const StartResult = z.union([StartQuote, StartAccepted])
// First {quote: true} for the cap, then {maximumCents, key} for the wake. A
// second click with a new key returns the open wake (status same).
export function startTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: StartTask,
): Promise<StartQuote | StartAccepted> {
  const id = PackageId.parse(task)
  const input = StartTask.parse(raw)
  if (input.repositoryCheck && (actor.kind !== 'session' || !actor.expectedAccess))
    throw new Fault('forbidden')
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    if ('quote' in input) return (await quote(tx, s, id, input.repositoryCheck)).offer
    const record = await agents.taskRecord(tx, s, id)
    if (!record) throw new Fault('not_found')
    if (!record.costs) throw new Fault('forbidden')
    const check = input.repositoryCheck && RepositoryCheck.strip().parse(input.repositoryCheck)
    const confirmed = input.direct && (await quote(tx, s, id, check, input.direct.expiresAt))
    if (
      input.direct &&
      (confirmed?.offer.direct?.proof !== input.direct.proof ||
        confirmed.offer.maximumCents !== input.maximumCents)
    )
      throw new Fault('conflict')
    const result = await agents.startTask(tx, s, id, input.maximumCents, input.key, confirmed?.terms)
    if (result.status === 'not_found') throw new Fault('not_found')
    if (result.status === 'invalid') throw new Fault('invalid_request')
    // Deferred, paused or without an agent: the board must refresh first.
    if ((result.status !== 'requested' && result.status !== 'same') || !result.agentId)
      throw new Fault('conflict')
    // The wake, pricing approval and read grant commit together. A replay may
    // acknowledge the same binding, never attach a new one to an existing run.
    if (check && result.status === 'requested') {
      if (
        !result.wakeId ||
        !(await repositoryRead.grant(tx, s, id, { ...check, wakeId: result.wakeId }))
      )
        throw new Fault('conflict')
    }
    return StartAccepted.parse({
      workspaceId: s.site,
      packageId: id,
      status: result.status,
      wakeId: result.wakeId ?? null,
      agentId: result.agentId,
    })
  })
}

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
    const result = await agents.addInstruction(tx, s, id, input.text, input.key)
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

export function reviewTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: ReviewTask,
) {
  const input = ReviewTask.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const result = await agents.reviewTask(tx, s, PackageId.parse(task), input)
    if (result.status !== 'review') throw new Fault(result.status)
    return { key: result.key, expiresAt: result.expiresAt }
  })
}

export { TaskApproved }
// Approval on the result level. SQL allows it only for a managing session.
export function approveTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: ApproveTask,
) {
  const id = PackageId.parse(task)
  const input = ApproveTask.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const result = await agents.approveTask(tx, s, id, input)
    if (result.status === 'not_found') throw new Fault('not_found')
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
export function agentRuns(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), RunsView, (tx, s) =>
    agents.runs(tx, s, 200),
  )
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

export const ProposerAgenda = agents.ProposerAgenda
export function proposerAgenda(db: Database, actor: Principal, site: WorkspaceId, limit = 20) {
  return db.read(proposer(actor), (tx) => agents.proposerAgenda(tx, WorkspaceId.parse(site), limit))
}

export function pullTask(db: Database, actor: Principal, site: WorkspaceId, raw: PullTask) {
  const input = PullTask.parse(raw)
  if (input.workspaceId !== site) throw new Fault('forbidden')
  return db.write(proposer(actor), async (tx) => {
    const result = await agents.proposerPull(tx, input)
    if (result.status === 'conflict') throw new Fault('conflict')
    return TaskPulled.parse({
      workspaceId: site,
      status: result.status === 'no_agent' ? 'noAgent' : result.status,
      task: result.task ?? null,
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
    return TaskProposed.parse({
      workspaceId: w,
      packageId: input.packageId,
      status: result.status,
      proposalId: result.proposalId ?? proposal,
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
// confirmed domain and for one hour. Managers see and revoke them.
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
