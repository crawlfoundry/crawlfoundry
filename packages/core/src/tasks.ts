import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CompanyFacts,
  AddInstruction,
  AgentId,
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
  RepositoryCheck,
  ReviewTask,
  RemoveTask,
  RunsView,
  StartQuote,
  StartTask,
  TaskAssigned,
  TaskAssignmentOptions,
  TaskDetail,
  TaskPulled,
  WakeId,
  type ActorRef,
  type Agent,
  type AgentWork,
  type Lane,
  type Requester,
  type StoredBrief,
} from '@crawlfoundry/contracts/agents'
import { TaskApproved, TaskBoard } from '@crawlfoundry/contracts/task-work'
import { readerKeyPrefix } from '@crawlfoundry/contracts/settings'
import {
  agentModels,
  agents,
  company,
  purchaseCover,
  repositoryRead,
  settings,
  spending,
  taskWork,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { publications, settings as repositorySettings } from '@crawlfoundry/database/repository'
import type { PublicationStage } from '@crawlfoundry/contracts/repository'
import { attachChange, TaskChange } from './repository-change.ts'
import { stageOf } from './repository-stage.ts'
import { Fault, digest } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { scheduledStart } from './agents.ts'
import { orderModel } from './agent-model-catalog.ts'
import { companyFacts } from './agent-company.ts'
import { taskProgress } from './agent-roles.ts'
import {
  connectModels,
  platformModels,
  platformPrice,
  platformProvider,
  resolveModel,
} from './providers/agent-models.ts'
export { cloudInstruction, InstructionRequest, InstructionResult } from './cloud-instruction.ts'

// Tasks of the Action Center (ADR 0012). Work of a connection is in task-work.ts. The raw brief stays on the server, the page sees its summary.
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
  if (ref.startsWith('proposer:')) return { kind: 'connection' }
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
  return work.plannedAt === null ? 'review' : 'planned'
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
  const work = new Map<PackageId, AgentWork>()
  for (const t of stored) {
    if (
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
      lane: lane({
        decided: false,
        ...t,
        plannedAt,
        publication: changes.get(t.packageId) ?? null,
      }),
      ...(t.proposal === 'ready' && { proposed: true as const }),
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
export function taskBoard(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), TaskBoard, async (tx, s) => {
    const { work } = await agentWork(tx, s, actor, Date.now())
    return {
      workspaceId: s.site,
      tasks: [...work].map(([packageId, w]) => ({ packageId, ...w })),
      free: await taskWork.free(tx, s),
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
    stated: (record.brief?.body.evidence ?? []).flatMap(({ source, label, value, url }) =>
      source === 'stated' ? { label, value, url } : [],
    ),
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
      publication: change ? stageOf(change, now) : null,
    }),
    priority: record.priority,
    results: record.results,
    links: record.links,
    connections: record.connections,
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

// The agent that would work on the task: the latest brief's agent, else the
// strategist of the website, else the one of the organization (data.task_target).
function target(site: WorkspaceId, record: agents.TaskRecord, team: readonly Known[]) {
  const author = record.brief?.agentId
  const strategists = team.filter((a) => a.role === 'strategist')
  return (
    team.find((a) => a.agentId === author) ??
    strategists.find((a) => a.workspaceId === site) ??
    strategists.find((a) => a.workspaceId === null)
  )
}

const markupPercent = 40
// Connect names a pairing instead of a tariff. The relay settles the exact
// model cost with its markup, the approval here binds the maximum.
async function connectFunding(
  tx: Tx,
  s: Scope,
  agent: Known,
  brief: StoredBrief | null,
  expiresAt: number,
) {
  const offer = await agents.connectOffer(tx, s)
  if (!offer) return null
  if (offer.kind === 'none' || expiresAt <= Date.now() || expiresAt > Date.now() + 300_000)
    throw new Fault('conflict')
  const choice = resolveModel({
    agentId: agent.agentId,
    policy: agent.model,
    assignment: brief?.body.assignment ?? null,
    available: connectModels,
  })
  if (!choice || choice.provider !== platformProvider) throw new Fault('conflict')
  const terms: agents.ConnectApproval = {
    agentId: agent.agentId,
    revision: agent.revision,
    brief: brief?.version ?? 1,
    model: choice.model,
    grantId: offer.grantId,
    priceVersion: offer.priceVersion,
    expiresAt,
  }
  return { limit: offer.remaining, terms }
}

// The model a person approves. With a stored list the whole price is part of the
// approval, so a later price needs a new one.
async function directModel(
  tx: Tx,
  s: Scope,
  agent: Known,
  brief: StoredBrief | null,
  payer: { models: string[]; eurPerUsd: string },
) {
  const choice = {
    agentId: agent.agentId,
    policy: agent.model,
    assignment: brief?.body.assignment ?? null,
  }
  const desk = await agentModels.view(tx, s.org)
  if (desk) {
    const sale = { eurPerUsd: payer.eurPerUsd, channel: 'selfhost' as const }
    const picked = orderModel({ ...choice, desk, sale, role: agent.role })
    if (typeof picked === 'string') throw new Fault('conflict')
    const { price, hash } = picked
    return { model: price.model, price, proof: { price, hash } }
  }
  const available = platformModels.map((m) => ({
    model: m.model,
    label: m.label,
    provider: platformProvider,
    available: payer.models.includes(m.model),
  }))
  const found = resolveModel({ ...choice, available })
  const price = found?.provider === platformProvider ? platformPrice(found.model) : null
  if (!price) throw new Fault('conflict')
  return { model: price.model, price, proof: undefined }
}

// A wallet supplies a spending limit up to the wanted amount. Direct funding also binds the exact
// model, tariff and optional file selection shown to the approving person.
async function taskFunding(
  tx: Tx,
  s: Scope,
  agent: Known,
  brief: StoredBrief | null,
  expiresAt: number,
  wantedCents: number,
  check?: RepositoryCheck,
) {
  const payer = await agents.funding(tx, s)
  if (!payer) throw new Fault('conflict')
  if (payer.kind === 'wallet') {
    if (check) throw new Fault('conflict')
    const cover = await purchaseCover(tx, s, wantedCents)
    if (!cover.opened) throw new Fault('conflict')
    return { limit: cover.availableCents ?? cover.coveredCents }
  }
  if (check) {
    if (agent.role !== 'maker' || !brief) throw new Fault('conflict')
    const { connection } = await repositorySettings(tx, s)
    if (
      !connection ||
      connection.repositoryId !== check.repositoryId ||
      connection.revision !== check.revision ||
      (connection.root && check.paths.some((path) => !path.startsWith(connection.root + '/')))
    )
      throw new Fault('conflict')
  }
  if (expiresAt <= Date.now() || expiresAt > Date.now() + 300_000) throw new Fault('conflict')
  const { model, price, proof } = await directModel(tx, s, agent, brief, payer)
  const terms: agents.DirectApproval = {
    agentId: agent.agentId,
    revision: agent.revision,
    brief: brief?.version ?? 1,
    model,
    profile: payer.profile,
    expiresAt,
    // The path grammar excludes colons. SQL rechecks this ordered selection at admission.
    ...(check && {
      repositoryCheck: digest(
        [check.kind, check.repositoryId, check.revision, check.commit, ...check.paths].join(':'),
      ),
    }),
    inputUsdPer1M: price.inputUsdPer1M,
    outputUsdPer1M: price.outputUsdPer1M,
    ...(proof && { price: proof }),
  }
  return { limit: payer.remaining, terms, eurPerUsd: payer.eurPerUsd }
}

// What the user may still spend this month, null without a personal limit.
async function allowed(tx: Tx, cents: number) {
  const own = await spending.remaining(tx)
  if (own !== null && own < cents) throw new Fault('spending_limit')
  return own
}

// Spending the user can still allow: remaining agent budget of the month, the
// website cap, the available balance and the user's own allowance. Admission
// checks all four again.
async function quote(
  tx: Tx,
  s: Scope,
  record: agents.TaskRecord,
  check?: RepositoryCheck,
  expiresAt = Date.now() + 300_000,
) {
  if (record.decision !== null) throw new Fault('not_found')
  // The customer role never sees money, so it cannot approve spending.
  if (!record.costs) throw new Fault('forbidden')
  const own = await allowed(tx, 1)
  const overview = await agents.overview(tx, s.org)
  if (overview.environment.kind !== 'crawlfoundry') throw new Fault('conflict')
  const agent = target(s.site, record, overview.agents)
  if (!agent || agent.state !== 'active') throw new Fault('conflict')
  const remaining = Math.max(0, agent.budgetCents - (agent.monthUsedCents ?? 0))
  const cap = overview.siteCaps.find((c) => c.workspaceId === s.site)
  const remote = await connectFunding(tx, s, agent, record.brief, expiresAt)
  if (remote && check) throw new Fault('conflict')
  const open = Math.min(remaining, cap?.monthlyCents ?? Infinity, own ?? Infinity, 1_000_000)
  const wanted = Math.min(record.brief?.body.budgetCapCents ?? open, open)
  const { limit, terms, eurPerUsd } = remote
    ? { limit: remote.limit }
    : await taskFunding(tx, s, agent, record.brief, expiresAt, wanted, check)
  const availableCents = Math.min(open, limit)
  const maximumCents = Math.min(wanted, availableCents)
  if ((terms || remote) && maximumCents === 0) throw new Fault('conflict')
  const proof = (approval: agents.DirectApproval | agents.ConnectApproval) =>
    digest(JSON.stringify([s.org, s.site, record.packageId, approval, maximumCents]))
  const offer = StartQuote.parse({
    ...(check && { repositoryCheck: check }),
    agentId: agent.agentId,
    plannedAt: terms || remote ? null : scheduledStart(overview, agent, Date.now()),
    maximumCents,
    availableCents,
    ...(terms && {
      direct: {
        model: terms.model,
        eurPerUsd,
        inputUsdPer1M: terms.inputUsdPer1M,
        outputUsdPer1M: terms.outputUsdPer1M,
        expiresAt,
        proof: proof(terms),
      },
    }),
    ...(remote && {
      connect: { model: remote.terms.model, markupPercent, expiresAt, proof: proof(remote.terms) },
    }),
  })
  return { offer, terms, remote: remote?.terms }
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
    const record = await agents.taskRecord(tx, s, id)
    if (!record || record.packageId !== id) throw new Fault('not_found')
    if ('quote' in input) return (await quote(tx, s, record, input.repositoryCheck)).offer
    if (!record.costs) throw new Fault('forbidden')
    const check = input.repositoryCheck && RepositoryCheck.strip().parse(input.repositoryCheck)
    const approval = input.direct ?? input.connect
    if (approval) await allowed(tx, input.maximumCents)
    const confirmed = approval && (await quote(tx, s, record, check, approval.expiresAt))
    if (
      approval &&
      (confirmed?.offer[input.connect ? 'connect' : 'direct']?.proof !== approval.proof ||
        confirmed.offer.maximumCents !== input.maximumCents)
    )
      throw new Fault('conflict')
    const result = confirmed?.remote
      ? await agents.startConnect(tx, s, id, input.maximumCents, input.key, confirmed.remote)
      : await agents.startTask(tx, s, id, input.maximumCents, input.key, confirmed?.terms)
    if (result.status === 'not_found') throw new Fault('not_found')
    if (result.status === 'invalid') throw new Fault('invalid_request')
    // A repeated click changes nothing and stays valid after the reservation.
    if (!approval && result.status === 'requested') await allowed(tx, input.maximumCents)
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
