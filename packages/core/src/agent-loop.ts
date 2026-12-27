import { meteredCall, RunBudget, StaleLease, type AgentMeter, type Lease } from './agent-call.ts'
import { deliverInstruction } from './agent-instruction.ts'
import { assessCanonical } from './agent-repository-check.ts'
import type { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { ModelPriceProof } from '@crawlfoundry/contracts/agent-model-catalog'
import {
  agentLimits,
  EvidenceKind,
  type AgentRole,
  type AgentRunId,
  type ModelProvider,
  type WakeId,
} from '@crawlfoundry/contracts/agents'
import type { ConnectAgentReceipt } from '@crawlfoundry/contracts/connect'
import type { agents } from '@crawlfoundry/database'
import type { ConnectAgents, RemoteRun, RemoteTurn } from './agent-connect.ts'
import { deskModels, orderModel, priceProof, type ModelDesk } from './agent-model-catalog.ts'
import { agentLabel, playbook, playbookVersion, roleSpecs, stepText } from './agent-roles.ts'
import { planTick, type OpenWake, type PlannedRun, type ScheduledAgent } from './agent-schedule.ts'
import { refusal, type RefuseStart } from './agent-starts.ts'
import { sandboxFor, SandboxStopped, type AgentSandbox } from './agent-sandbox.ts'
import { callTool, closeSteps, StepLog } from './agent-steps.ts'
export type { AgentSandbox } from './agent-sandbox.ts'
import {
  toolSpecs,
  toolsFor,
  type runToolCall,
  untrusted,
  type Agenda,
  type CreateTaskResult,
  type EvidenceQuery,
  type EvidenceReader,
  type KnowledgePort,
  type NewTask,
  type StepInput,
  type TaskState,
  type ToolContext,
  type ToolRun,
} from './agent-tools.ts'
import { digest } from './digest.ts'
import {
  companyNotice,
  companySummary,
  hasCompany,
  SeenEvidence,
  shownVersion,
  waitsForPerson,
  type CompanyPort,
} from './agent-company.ts'
import {
  modelLabel,
  platformProvider,
  resolveModel,
  type ChatMessage,
  type ChatOutcome,
  type ModelChoice,
  type ModelGateway,
  type RunPrice,
} from './providers/agent-models.ts'

// One run of a Crawl Foundry agent (ADR 0012, decisions 6, 13 and 14).
//
// claim   the run with a new generation. Every later write names it, so a
//         worker whose lease was taken over writes nothing more.
// loop    model call with tools, then the tool calls, until the model stops,
//         calls finish, or a limit ends the run. Each model call reserves its
//         maximum against the run budget before it leaves and is metered as
//         operator spend.
// settle  exactly once with the charged amount. The SQL side captures it and
//         releases the rest of the reservation.

export {
  agentLabel,
  agentLabels,
  handbackLimit,
  playbook,
  playbookVersion,
  roleSpecs,
} from './agent-roles.ts'
export { agentTimeZone, busyMs, lastStart, nextStart, planTick } from './agent-schedule.ts'
export {
  agentTools,
  taskFingerprint,
  toolsFor,
  untrusted,
  type Agenda,
  type EvidenceReader,
  type KnowledgePort,
  type TeamMember,
} from './agent-tools.ts'
export {
  defaultAgentModel,
  platformGateway,
  platformModels,
  platformPrice,
  resolveModel,
  operatorCents,
  runCents,
  type ModelGateway,
  type RunPrice,
} from './providers/agent-models.ts'

export { RunBudget, StaleLease, type AgentMeter, type Lease } from './agent-call.ts'
export {
  connectAgents,
  reconcileConnect,
  type ConnectAgents,
  type ConnectRunStore,
} from './agent-connect.ts'
export type RunInfo = agents.RunInfo
export type Channel = Extract<RunPrice, { billed: true }>['channel']
type Settle = Parameters<typeof agents.settleRun>[2]
export type RunStore = {
  claim(runId: AgentRunId, at: number): Promise<number | null>
  hold(lease: Lease): Promise<true>
  // Connect only: the durable intent before the first request and the receipt.
  openRemote?(lease: Lease): Promise<boolean>
  receipt?(lease: Lease, receipt: ConnectAgentReceipt): Promise<boolean>
  pauseDeadline?(lease: Lease): Promise<number | null>
  authorizeClose?(lease: Lease, ref: string): Promise<boolean>
  atomicTool?<T>(work: () => Promise<T>): Promise<T>
  renew(lease: Lease, at: number): Promise<boolean>
  event(
    lease: Lease,
    kind: 'model' | 'tool' | 'note' | 'policy',
    detail: Record<string, unknown>,
    at: number,
  ): Promise<number | null>
  // Run, team, open tasks and removals of the run's website.
  agenda(lease: Lease): Promise<Agenda>
  // Selection and list of the website's organization. Null without a list.
  models?(workspaceId: WorkspaceId): Promise<ModelDesk | null>
  // Stored data of the run's own website, at most 50 rows.
  evidence?(lease: Lease, kind: EvidenceKind, query: EvidenceQuery): Promise<unknown>
  // Confirmed company state. The read records it on the run.
  company?(lease: Lease): Promise<CompanyPort | undefined>
  createTask(lease: Lease, input: NewTask, at: number): Promise<CreateTaskResult>
  brief: (
    lease: Lease,
    ...rest: [...Parameters<ToolContext['writes']['brief']>, at: number]
  ) => Promise<number | null>
  step(
    lease: Lease,
    task: PackageId,
    step: StepInput & { costCents?: number },
    at: number,
  ): Promise<unknown>
  // The last own step of a paused run, after every other write is refused.
  closeStep?(lease: Lease, step: StepInput & { costCents?: number }, at: number): Promise<unknown>
  wake: (
    lease: Lease,
    ...rest: [...Parameters<ToolContext['writes']['wake']>, at: number]
  ) => ReturnType<ToolContext['writes']['wake']>
  propose: (
    lease: Lease,
    ...rest: [...Parameters<ToolContext['writes']['propose']>, at: number]
  ) => Promise<string>
  settle(lease: Lease, outcome: Settle, at: number): Promise<string>
}
export type LoopLimits = {
  rounds: number
  runMs: number
  outputTokens: number
  minOutputTokens: number
  toolCalls: number
  toolChars: number
  contextChars: number
  failures: number
}
export const loopLimits: LoopLimits = {
  // Earlier product: 30 model rounds per hosted run.
  rounds: 30,
  runMs: 10 * 60_000,
  outputTokens: 4096,
  minOutputTokens: 256,
  toolCalls: 8,
  toolChars: 16_000,
  contextChars: 60_000,
  failures: 2,
}
export type LoopDeps = {
  sandbox?: AgentSandbox | undefined
  shutdown?: AbortSignal | undefined
  store: RunStore
  models: ModelGateway
  meter: AgentMeter
  // Present when this installation can buy runs through Connect.
  connect?: ConnectAgents | undefined
  // Overrides the store's evidence reader (tests).
  evidence?: EvidenceReader
  knowledge?: KnowledgePort | null
  // Missing authority stops a priced run before the first reservation.
  channel?: (workspaceId: WorkspaceId) => Promise<Channel | undefined>
  clock: () => number
  limits?: Partial<LoopLimits>
}
export type LoopResult =
  | { status: 'skipped' | 'stale' | 'acceptance_unknown' }
  | {
      status: 'settled'
      state: Settle['state']
      // Charged to the balance. Zero for an unbilled run.
      chargedCents: number
      // Counted against the run's limit, also when unbilled.
      spentCents: number
      rounds: number
      failure?: string
    }

const wantedLabel = (provider: ModelProvider, model: string) =>
  ({ anthropic: 'Your Claude plan', openai: 'Your ChatGPT plan', google: 'Your Gemini plan' })[
    provider as 'anthropic'
  ] ?? modelLabel(model)

function taskView(state: TaskState) {
  const body = state.brief?.body
  return {
    packageId: state.task.packageId,
    origin: state.task.origin,
    briefVersion: state.brief?.version ?? 0,
    ...(body && {
      goal: body.goal,
      rationale: body.rationale,
      assignee: body.assignee,
      assignment: body.assignment,
      evidence: body.evidence.slice(0, 10),
      affected: body.affected.slice(0, 5),
      acceptance: body.acceptance,
      constraints: body.constraints,
      knowledge: body.knowledge,
      verify: body.verify,
      approval: body.approval,
      instructionsOfPeople: body.userInstructions
        .filter(({ by }) => by.startsWith('user:'))
        .map(({ text }) => text),
      notesOfPrograms: body.userInstructions
        .filter(({ by }) => !by.startsWith('user:'))
        .map(({ text }) => text),
    }),
    ...state.progress,
    steps: state.steps
      .slice(-8)
      .map((s) => ({ kind: s.kind, actor: s.actor, summary: s.summary, result: s.result })),
  }
}
// The run's task list. Everything from the workspace is foreign text.
export function contextMessage(
  ctx: ToolContext,
  agenda: Agenda,
  info: Pick<RunInfo, 'packageId'>,
  max: number,
) {
  const role = ctx.agent.role
  const tasks = [...ctx.tasks.values()].filter(
    ({ task }) => !ctx.directTask || task.packageId === ctx.directTask,
  )
  const team = ctx.team.map((m) => ({
    agentId: m.agentId,
    name: agentLabel(m),
    role: m.role,
    model: m.model.policy === 'fixed' ? 'fixed: ' + modelLabel(m.model.fixedModel.model) : 'auto',
    you: m.agentId === ctx.agent.agentId,
  }))
  const lines = [
    `Website: ${agenda.domain}`,
    `Now: ${new Date(ctx.now()).toISOString()}`,
    info.packageId ? `This run is for task ${info.packageId}.` : 'This run covers all open tasks below.',
    ctx.directTask ? 'Each assignment or handback ends this run. The next agent needs approval.' : '',
    role === 'strategist'
      ? `Available models: ${JSON.stringify(ctx.models.filter((m) => m.available))}`
      : '',
    `Team: ${JSON.stringify(team)}`,
    ctx.company ? companyNotice(ctx.company.state, role) : '',
    ctx.company?.state.available
      ? untrusted(
          'company',
          {
            ...companySummary(ctx.company.state),
            ...(role === 'strategist' &&
              !ctx.company.state.profile && { rejections: ctx.company.state.rejections }),
          },
          6000,
        )
      : '',
    'Open tasks:',
    untrusted('tasks', tasks.slice(0, 40).map(taskView), max),
    !ctx.directTask && agenda.dismissals.length
      ? 'Tasks people removed since your last run, with their reason. Do not replace them:\n' +
        untrusted('removed_tasks', agenda.dismissals.slice(-30), 8000)
      : '',
  ]
  return lines.filter(Boolean).join('\n\n')
}

// A kept price names the ordered model. Such a run never switches to another.
// The models are those the strategist may assign next. Null on a broken price.
async function orderedModels({ run, workspaceId }: Agenda, { models, store, channel }: LoopDeps) {
  const kept = run.price?.price
  if (kept && (kept.model !== run.model || priceProof(kept).hash !== run.price?.hash)) return null
  const eurPerUsd = models.eurPerUsd?.()
  const desk = kept && eurPerUsd ? await store.models?.(workspaceId) : null
  if (!desk || !eurPerUsd) return { kept, available: models.available() }
  const sale = { eurPerUsd, channel: (await channel?.(workspaceId)) ?? 'selfhost' }
  return { kept, available: deskModels(desk, sale) }
}

// Every write of a tool names the lease of its run.
export function toolWrites(
  store: RunStore,
  lease: Lease,
  steps: StepLog,
  clock: () => number,
): ToolContext['writes'] {
  return {
    brief: (...rest) => store.brief(lease, ...rest, clock()),
    step: (task, step) => steps.record(task, step),
    wake: (...rest) => store.wake(lease, ...rest, clock()),
    propose: (...rest) => store.propose(lease, ...rest, clock()),
    createTask: (input) => store.createTask(lease, input, clock()),
  }
}

async function prepareSession(agenda: Agenda, deps: LoopDeps, lease: Lease, steps: StepLog) {
  const { agent, run: info } = agenda
  const { store, clock } = deps
  const { runId } = lease
  const team = agenda.team.some((m) => m.agentId === agent.agentId)
    ? agenda.team
    : [agent, ...agenda.team]
  const models = info.connect ? deps.connect?.models : deps.models
  if (!models) return null
  const ordered = await orderedModels(agenda, { ...deps, models })
  if (!ordered) return null
  const { kept, available } = ordered
  const tasks = new Map(
    agenda.tasks.map((t) => [
      t.packageId,
      { task: t, brief: t.brief, steps: [...t.steps], progress: t.progress } satisfies TaskState,
    ]),
  )
  const own = info.packageId ? tasks.get(info.packageId) : undefined
  if ((info.direct || info.connect) && !own) return null
  const choice: ModelChoice | null = kept
    ? {
        ...{ provider: info.provider, model: info.model, chosenBy: info.chosenBy, connectionId: null },
        ...{ reason: 'Model and price of the order', fellBack: false, wanted: null },
      }
    : resolveModel({
        agentId: agent.agentId,
        policy: agent.model,
        assignment: own?.brief?.body.assignment ?? null,
        available,
      })
  const model = choice && models.open({ ...choice, price: kept })
  if (!choice || !model) return null
  const binding = info.cloud ?? info.direct
  const changed = choice.model !== info.model || choice.provider !== info.provider
  // The approval through Connect names one model.
  if (info.connect && changed) return null
  if (binding) {
    if (
      changed ||
      model.account?.grantId !== binding.grantId ||
      model.account.version !== (info.cloud?.version ?? info.priceVersion) ||
      model.eurPerUsd !== binding.eurPerUsd ||
      model.price.inputUsdPer1M !== binding.inputUsdPer1M ||
      model.price.outputUsdPer1M !== binding.outputUsdPer1M
    )
      return null
  }
  if (changed)
    await store.event(
      lease,
      'policy',
      { reason: 'model_resolved', model: choice.model, chosenBy: choice.chosenBy },
      clock(),
    )
  const fellBack = choice.fellBack || info.chosenBy === 'fallback'
  if (fellBack && own) {
    const wanted = choice.wanted ?? { provider: info.provider, model: info.model }
    await steps.record(own.task.packageId, {
      kind: 'fallback',
      ...stepText.fallback(wantedLabel(wanted.provider, wanted.model)),
    })
  }
  const ctx: ToolContext = {
    runId,
    directTask: info.direct || info.connect ? info.packageId : null,
    startedFor: info.packageId,
    agent,
    tasks,
    team,
    models: available,
    evidence: deps.evidence ?? evidenceOf(store, lease),
    knowledge: deps.knowledge ?? null,
    seen: new SeenEvidence(),
    now: clock,
    writes: toolWrites(store, lease, steps, clock),
  }
  return { ctx, choice, model }
}
// The confirmed company state of a run, for every place an agent works.
export async function loadCompany(
  store: Pick<RunStore, 'company' | 'event'>,
  lease: Lease,
  clock: () => number,
) {
  const company = await store.company?.(lease)
  if (company?.state.profile)
    await store.event(
      lease,
      'note',
      { reason: 'company_profile', version: shownVersion(company.state.profile.version) },
      clock(),
    )
  return company
}
// Adds that state, or ends the run before its first model call.
async function openSession(agenda: Agenda, deps: LoopDeps, lease: Lease, steps: StepLog) {
  const session = await prepareSession(agenda, deps, lease, steps)
  if (!session) return { end: 'failed' as const, failure: 'no_model' }
  const company = await loadCompany(deps.store, lease, deps.clock)
  if (waitsForPerson(company, agenda.agent.role, !!agenda.run.packageId))
    return { end: 'completed' as const, failure: undefined }
  session.ctx.company = company
  return session
}

function modelEvent(round: number, model: string, outcome: ChatOutcome, costCents: number) {
  const usage = outcome.ok ? outcome.usage : null
  return {
    round,
    model,
    ok: outcome.ok,
    inputTokens: usage?.inputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    costCents,
    tools: outcome.ok ? outcome.toolCalls.slice(0, 10).map((c) => c.name.slice(0, 40)) : [],
  }
}

async function runPrice(agenda: Agenda, deps: LoopDeps): Promise<RunPrice | null> {
  const { run } = agenda
  if (run.priceVersion === null)
    return run.maximumCents === 0 && deps.models.simulated ? { billed: false } : null
  const channel = await deps.channel?.(agenda.workspaceId)
  if (
    !channel ||
    !!run.connect !== (channel === 'connect') ||
    (run.direct && channel !== 'selfhost') ||
    (run.cloud && channel !== 'cloud') ||
    (!deps.models.simulated && channel !== 'selfhost' && !run.cloud && !run.connect)
  )
    return null
  return {
    billed: true,
    channel,
    priceVersion: run.priceVersion,
    ...(run.cloud && { instruction: true }),
  }
}

export async function runAgent(runId: AgentRunId, deps: LoopDeps): Promise<LoopResult> {
  const { store, clock } = deps
  const limits = { ...loopLimits, ...deps.limits }
  const generation = await store.claim(runId, clock())
  if (generation === null) return { status: 'skipped' }
  const lease: Lease = { runId, generation }
  let deadline: number | null = null
  const pausing = async () => {
    deadline ??= (await store.pauseDeadline?.(lease)) ?? null
    return deadline !== null
  }
  const uncertain = async (): Promise<LoopResult> => {
    try {
      await store.hold(lease)
    } catch (error) {
      // Recovery may have fenced this sender while the model was responding.
      if (error instanceof StaleLease) return { status: 'stale' }
      throw error
    }
    return { status: 'acceptance_unknown' }
  }
  const started = clock()
  let rounds = 0
  let tokensIn = 0
  let tokensOut = 0
  let budget = new RunBudget(0)
  let billed = false
  let steps: StepLog | null = null
  let remote: RemoteRun | null = null
  const settle = async (
    state: Settle['state'],
    failure?: string,
    closing?: StepInput | null,
    repositoryExplanation?: string,
  ): Promise<LoopResult> => {
    let charged = billed ? budget.spent : 0
    if (remote) {
      // The relay's receipt is the only amount this run may record. Without it
      // the run stays held until the reconciliation pass obtains it.
      const receipt = await remote.close()
      if (!receipt || !(await store.receipt?.(lease, receipt))) return uncertain()
      charged = receipt.chargedCents
      tokensIn = receipt.inputTokens
      tokensOut = receipt.outputTokens
    }
    const run = { store, lease, steps, clock }
    if (await closeSteps(run, pausing, billed ? charged : undefined, closing ?? null)) {
      state = 'cancelled'
      failure = 'stopped'
      repositoryExplanation = undefined
    }
    const settled = await store.settle(
      lease,
      {
        state,
        chargedCents: charged,
        tokensIn,
        tokensOut,
        ...(failure && { failure }),
        ...(repositoryExplanation !== undefined && { repositoryExplanation }),
      },
      clock(),
    )
    if (settled === 'cancelled') {
      state = 'cancelled'
      failure = 'stopped'
    } else if (settled !== 'settled' && settled !== 'same') throw new StaleLease()
    return {
      status: 'settled' as const,
      state,
      chargedCents: charged,
      spentCents: remote ? charged : budget.spent,
      rounds,
      ...(failure && { failure }),
    }
  }
  const settleError = async (error: unknown): Promise<LoopResult> => {
    try {
      // A pause refuses the next write as well. Its run still ends here.
      const stale = error instanceof StaleLease
      if (stale && !(await pausing())) return { status: 'stale' }
      if (stale || error instanceof SandboxStopped) return await settle('cancelled', 'stopped')
      return await settle('failed', 'error')
    } catch (again) {
      if (again instanceof StaleLease) return { status: 'stale' }
      throw again
    }
  }
  try {
    if (await pausing()) return await settle('cancelled', 'stopped')
    const agenda = await store.agenda(lease)
    const info = agenda.run
    const agent = agenda.agent
    const role: AgentRole = agent.role
    // Billed when admitted with a price version and a maximum. The channel
    // decides the markup like every other paid area.
    if (info.priceVersion !== null && info.maximumCents === 0) return await settle('budget_exhausted')
    const price = await runPrice(agenda, deps)
    if (!price) return await settle('failed', 'no_model')
    billed = price.billed
    budget = new RunBudget(billed ? info.maximumCents : roleSpecs[role].runCents, info.spentCents)
    steps = new StepLog(
      (task, step, cost) =>
        store.step(lease, task, { ...step, ...(cost !== undefined && { costCents: cost }) }, clock()),
      info.packageId,
    )
    const session = await openSession(agenda, deps, lease, steps)
    if ('end' in session) return await settle(session.end, session.failure)
    const { ctx, choice, model } = session
    const call = {
      lease,
      budget,
      price,
      meter: deps.meter,
      model,
      renew: async () => !deps.shutdown?.aborted && store.renew(lease, clock()),
    }
    const record = async (outcome: ChatOutcome, cost: number) => {
      const event = modelEvent(rounds, choice.model, outcome, cost)
      tokensIn += event.inputTokens ?? 0
      tokensOut += event.outputTokens ?? 0
      await store.event(lease, 'model', event, clock())
    }
    // A hosted order authorizes one instruction, not the general agent loop.
    // Supplier costs remain with the operator until the proposal is saved.
    if (info.cloud && !info.repositoryCheck) {
      billed = false
      rounds = 1
      const result = await deliverInstruction(info, ctx, call)
      if (result === 'unknown') return uncertain()
      if (result === 'stopped') return await settle('cancelled', 'stopped')
      if (result === 'failed') return await settle('failed', 'model_unavailable')
      tokensIn = result.tokensIn
      tokensOut = result.tokensOut
      billed = true
      // The proposal is saved. Its step stays, even when a pause arrives now.
      await steps.record(info.packageId!, closingStep(role, result.summary))
      return await settle('completed')
    }
    if (!info.connect)
      ctx.sandbox = await sandboxFor(
        deps.sandbox,
        lease,
        agenda,
        () => limits.runMs - (clock() - started),
        deps.shutdown,
      )
    if (info.repositoryCheck) {
      // Only settlement may publish the deterministic result and explanation.
      steps = null
      if (!info.direct || info.cloud || !billed) throw new SandboxStopped()
      const result = await assessCanonical(ctx.sandbox, choice.model, call, async (outcome, cost) => {
        rounds = 1
        await record(outcome, cost)
      })
      if (result === 'unknown') return uncertain()
      return await settle(result.state, result.failure, null, result.explanation)
    }
    const offered = toolsFor(role, {
      evidence: ctx.evidence,
      knowledge: !!ctx.knowledge,
      company: hasCompany(ctx.company),
      sandbox: !!ctx.sandbox,
      direct: !!ctx.directTask,
    })
    const specs = toolSpecs(offered)
    const messages: ChatMessage[] = [
      { role: 'system', content: playbook(agent) },
      { role: 'user', content: contextMessage(ctx, agenda, info, limits.contextChars) },
    ]
    const specChars = JSON.stringify(specs).length
    if (info.connect && deps.connect) {
      const { type, name, instructions, workTypes } = agent
      if (!(await store.openRemote?.(lease))) return await settle('cancelled', 'stopped')
      remote = deps.connect.run(runId, info.maximumCents, {
        model: choice.model,
        priceHash: priceProof(model.price).hash,
        playbookVersion,
        role,
        type,
        name,
        instructions,
        workTypes,
        evidence: EvidenceKind.options.filter((kind) => !!ctx.evidence[kind]),
        knowledge: !!ctx.knowledge,
        company: hasCompany(ctx.company),
      })
      const opened = await remote.open()
      if (opened !== 'ready') return await settle('failed', opened)
    }
    // The relay reports the running total. The budget only mirrors it here.
    const remoteCost = (spentCents: number) => {
      const hold = budget.reserve(spentCents - budget.spent)
      return hold ? budget.settle(hold, hold.cents) : 0
    }
    // The next prompt must describe exactly the calls we accepted this round.
    // Only a final answer or an explicit handover ends the conversation.
    const applyReply = async (outcome: Extract<ChatOutcome, { ok: true }>) => {
      const text = outcome.text.slice(0, 4000)
      const calls = outcome.toolCalls.slice(0, limits.toolCalls)
      messages.push({ role: 'assistant', content: text, toolCalls: calls })
      if (!outcome.toolCalls.length) return text
      const results = await runCalls(ctx, offered, calls, pausing, (call) =>
        callTool(store, ctx, steps, offered, call, limits.toolChars),
      )
      calls.length = results.length
      let finish: string | undefined
      for (const [index, result] of results.entries()) {
        messages.push({ role: 'tool', toolCallId: calls[index]!.id, content: result.content })
        await store.event(lease, 'tool', result.event, clock())
        if (result.policy)
          await store.event(lease, 'policy', { reason: result.policy, name: result.event.name }, clock())
        finish ??= result.finish
      }
      if (outcome.toolCalls.length > limits.toolCalls)
        await store.event(
          lease,
          'policy',
          { reason: 'too_many_tool_calls', count: outcome.toolCalls.length },
          clock(),
        )
      return finish
    }
    const stop = async () => {
      messages.push({ role: 'system', content: pauseMessage })
      // Only a funded direct order can cover one more answer. Never apply its calls.
      const authorize = store.authorizeClose?.bind(store)
      if (
        authorize &&
        billed &&
        !remote &&
        rounds > 0 &&
        rounds < limits.rounds &&
        deadline !== null &&
        clock() < deadline &&
        clock() - started < limits.runMs &&
        budget.remaining > 0 &&
        !deps.shutdown?.aborted
      ) {
        const last = await meteredCall({
          ...call,
          round: ++rounds,
          request: { model: choice.model, messages, tools: [], maxOutputTokens: limits.minOutputTokens },
          specChars: 2,
          minOutputTokens: limits.minOutputTokens,
          authorizeClose: async (ref) => !deps.shutdown?.aborted && authorize(lease, ref),
        })
        if (last === 'unknown') return uncertain()
        if (typeof last !== 'string') await record(last.outcome, last.cost)
      }
      return settle('cancelled', 'stopped')
    }
    let failures = 0
    let finish: string | undefined
    while (finish === undefined) {
      if (await pausing()) return await stop()
      if (rounds >= limits.rounds)
        return await settle(
          'timed_out',
          'round_limit',
          closingStep(role, 'Stopped after too many steps'),
        )
      if (clock() - started > limits.runMs)
        return await settle('timed_out', 'time_limit', closingStep(role, 'Stopped after the time limit'))
      rounds++
      const response: RemoteTurn | Awaited<ReturnType<typeof meteredCall>> = remote
        ? await remote.turn(rounds, messages, call.renew)
        : await meteredCall({
            ...call,
            round: rounds,
            request: {
              model: choice.model,
              messages,
              tools: specs,
              maxOutputTokens: limits.outputTokens,
            },
            specChars,
            minOutputTokens: limits.minOutputTokens,
          })
      if (response === 'unknown') return uncertain()
      if (response === 'stopped') return await settle('cancelled', 'stopped')
      if (response === 'budget')
        return await settle(
          'budget_exhausted',
          undefined,
          closingStep(role, 'Stopped at the cost limit'),
        )
      if (typeof response === 'string') return await settle('failed', response)
      const { outcome } = response
      const cost = 'spentCents' in response ? remoteCost(response.spentCents) : response.cost
      await record(outcome, cost)
      if (!outcome.ok) {
        if (++failures >= limits.failures) return await settle('failed', 'model_unavailable')
        continue
      }
      finish = await applyReply(outcome)
      if (await pausing()) return await stop()
    }
    const summary = finish.trim().slice(0, agentLimits.stepSummary)
    return await settle('completed', undefined, closingStep(role, summary))
  } catch (error) {
    return settleError(error)
  }
}
// Every stored kind through the lease-bound reader of the store.
export function evidenceOf(store: RunStore, lease: Lease): EvidenceReader {
  if (!store.evidence) return {}
  const read = (kind: EvidenceKind, query: EvidenceQuery) => store.evidence!(lease, kind, query)
  return Object.fromEntries(
    EvidenceKind.options.map((kind) => [kind, (query: EvidenceQuery) => read(kind, query)]),
  )
}
export function closingStep(role: AgentRole, summary: string): StepInput {
  return { kind: roleSpecs[role].closing, summary: summary || stepText.closing }
}
export const pauseMessage = 'Bring your work to a clean end immediately. Start nothing new.'

// Reads run in parallel. Platform writes run one after another in call order.
async function runCalls(
  ctx: ToolContext,
  offered: Parameters<typeof runToolCall>[1],
  calls: Parameters<typeof runToolCall>[2][],
  pausing: () => Promise<boolean>,
  invoke: (call: Parameters<typeof runToolCall>[2]) => Promise<ToolRun>,
) {
  const results: ToolRun[] = []
  const reads = calls
    .map((call, index) => ({ call, index }))
    .filter(({ call }) => offered.find((t) => t.name === call.name)?.effect === 'read')
  await Promise.all(
    reads.map(async ({ call, index }) => {
      if (await pausing()) return
      results[index] = await invoke(call)
      await pausing()
    }),
  )
  for (const [index, call] of calls.entries()) {
    if (!results[index]) {
      if (await pausing()) return results.slice(0, index)
      results[index] = await invoke(call)
      if (await pausing()) return results.slice(0, index + 1)
    }
    // A handover ends the approved brief. No later write may use that approval.
    if (ctx.directTask && results[index]?.finish !== undefined) return results.slice(0, index + 1)
  }
  return results
}

// Scheduler ---------------------------------------------------------------------

export type AdmissionOutcome = (typeof agents.AdmissionResult)['options'][number]
export type SchedulerStore = {
  openWakes(limit: number): Promise<OpenWake[]>
  schedule(): Promise<(ScheduledAgent & { type: string })[]>
  price(workspaceId: WorkspaceId): Promise<RunPrice | null>
  // What a new run may use. `approved` is the price a person agreed to.
  models?(
    workspaceId: WorkspaceId,
    wakeId: WakeId | null,
  ): Promise<(ModelDesk & { approved: ModelPriceProof | null }) | null>
  // Admits, keeps the price and enqueues agent-v1 in one transaction.
  admit(admission: agents.Admission, price?: ModelPriceProof): Promise<AdmissionOutcome>
  // Voids a planned start that admission did not accept.
  refuse?: RefuseStart | undefined
}
export type SchedulerDeps = {
  store: SchedulerStore
  models: ModelGateway
  connect?: ConnectAgents | undefined
  knowledgeVersion: string
  clock: () => number
}
// Model and price from the list. Undefined when the installation has no list or
// a frozen offer already names the model. Null when no model may start. A run
// through Connect uses the models its relay sells.
async function orderFor(deps: SchedulerDeps, run: PlannedRun, role: AgentRole, price: RunPrice | null) {
  if (price?.billed && (price.instruction || price.channel === 'connect')) return undefined
  const eurPerUsd = deps.models.eurPerUsd?.()
  const desk = eurPerUsd && (await deps.store.models?.(run.workspaceId, run.wake?.wakeId ?? null))
  if (!desk) return undefined
  const { approved } = desk
  const picked = approved
    ? { model: approved.price.model, chosenBy: 'user' as const, proof: approved }
    : pickedOrder(
        orderModel({
          desk,
          sale: { eurPerUsd, channel: price?.billed ? price.channel : 'selfhost' },
          role,
          agentId: run.agentId,
          policy: run.model,
          assignment: run.assignment,
        }),
      )
  return picked && { ...picked, provider: platformProvider, connectionId: null }
}
function pickedOrder(picked: ReturnType<typeof orderModel>) {
  if (typeof picked === 'string') return null
  const { chosenBy, price, hash } = picked
  return { model: price.model, chosenBy, proof: { price, hash } }
}
// One pass: wakes first, then due agents. Admission checks budgets, the
// website cap and the balance again in SQL. A refused wake stays open.
export async function schedulePass(deps: SchedulerDeps) {
  const now = deps.clock()
  const [wakes, schedule] = await Promise.all([deps.store.openWakes(50), deps.store.schedule()])
  const roles = new Map(schedule.map((s) => [s.agentId, s.role]))
  const planned = planTick({ wakes, schedule, now })
  const outcomes: { runId: AgentRunId; outcome: AdmissionOutcome | 'no_model' }[] = []
  const note = async (run: PlannedRun, outcome: AdmissionOutcome | 'no_model') => {
    outcomes.push({ runId: run.runId, outcome })
    if (run.wake?.reason === 'schedule' && outcome !== 'admitted' && outcome !== 'same')
      await deps.store.refuse?.(run.wake.wakeId, refusal(outcome), now)
  }
  for (const run of planned) {
    const price = await deps.store.price(run.workspaceId)
    const remote = price?.billed && price.channel === 'connect'
    const available = (remote ? deps.connect?.models : deps.models)?.available() ?? []
    // Fixed model, then the strategist's assignment, then our own agent. The
    // run resolves again when it starts and records a fallback as a step.
    const role = roles.get(run.agentId) ?? 'maker'
    const order = await orderFor(deps, run, role, price)
    const choice =
      order === undefined
        ? resolveModel({
            agentId: run.agentId,
            policy: run.model,
            assignment: run.assignment,
            available,
          })
        : order
    if (!choice) {
      await note(run, 'no_model')
      continue
    }
    if (
      !price ||
      (!price.billed && !deps.models.simulated) ||
      (price.billed &&
        (price.direct || price.instruction || remote) &&
        run.wake?.reason !== 'user_start_now' &&
        run.wake?.reason !== 'schedule')
    ) {
      await note(run, 'disabled')
      continue
    }
    const maximumCents = price.billed ? (run.wake?.maximumCents ?? roleSpecs[role].runCents) : 0
    const inputDigest = digest(
      JSON.stringify([
        run.request,
        run.agentId,
        run.workspaceId,
        run.packageId,
        choice.model,
        playbookVersion,
        deps.knowledgeVersion,
      ]),
    )
    const admission: agents.Admission = {
      runId: run.runId,
      agentId: run.agentId,
      workspaceId: run.workspaceId,
      packageId: run.packageId,
      wakeId: run.wake?.wakeId ?? null,
      request: run.request,
      provider: choice.provider,
      model: choice.model,
      chosenBy: choice.chosenBy,
      connectionId: choice.connectionId,
      playbookVersion,
      knowledgeVersion: deps.knowledgeVersion,
      briefVersion: run.briefVersion,
      inputDigest,
      maximumCents,
      priceVersion: price.billed ? price.priceVersion : null,
      at: now,
    }
    const outcome = await deps.store.admit(admission, order?.proof)
    await note(run, outcome)
  }
  return outcomes
}

// Maintenance -------------------------------------------------------------------

export type MaintenanceStore = {
  restoreDeferred(at: number): Promise<number>
  maintain(at: number): Promise<void>
}
// Results of implemented tasks are read by the web server (sources.ts runImpact),
// which alone opens Google credentials.
export async function maintenancePass(deps: {
  store: MaintenanceStore
  clock: () => number
  retention: boolean
}) {
  const now = deps.clock()
  const restored = await deps.store.restoreDeferred(now)
  if (deps.retention) await deps.store.maintain(now)
  return { restored }
}
