import { meteredCall, RunBudget, StaleLease, type AgentMeter, type Lease } from './agent-call.ts'
import { deliverInstruction } from './agent-instruction.ts'
import { assessCanonical } from './agent-repository-check.ts'
import type { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  agentLimits,
  EvidenceKind,
  impactWindowMs,
  type AgentRole,
  type AgentRunId,
  type ModelProvider,
  type SearchMetrics,
  type SearchTerm,
} from '@crawlfoundry/contracts/agents'
import type { agents } from '@crawlfoundry/database'
import { agentLabel, playbook, playbookVersion, roleSpecs, stepText } from './agent-roles.ts'
import { planTick, type OpenWake, type ScheduledAgent } from './agent-schedule.ts'
import { sandboxFor, SandboxStopped, type AgentSandbox } from './agent-sandbox.ts'
export type { AgentSandbox } from './agent-sandbox.ts'
import {
  toolSpecs,
  toolsFor,
  runToolCall,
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
  modelLabel,
  rateOf,
  resolveModel,
  type ChatMessage,
  type ChatOutcome,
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
  resolveModel,
  operatorCents,
  runCents,
  type ModelGateway,
  type RunPrice,
} from './providers/agent-models.ts'

export { RunBudget, StaleLease, type AgentMeter, type Lease } from './agent-call.ts'
export type RunInfo = agents.RunInfo
export type Channel = Extract<RunPrice, { billed: true }>['channel']
type Settle = Parameters<typeof agents.settleRun>[2]
export type RunStore = {
  claim(runId: AgentRunId, at: number): Promise<number | null>
  hold(lease: Lease): Promise<true>
  renew(lease: Lease, at: number): Promise<boolean>
  event(
    lease: Lease,
    kind: 'model' | 'tool' | 'note' | 'policy',
    detail: Record<string, unknown>,
    at: number,
  ): Promise<number | null>
  // Run, team, open tasks and removals of the run's website.
  agenda(lease: Lease): Promise<Agenda>
  // Stored data of the run's own website, at most 50 rows.
  evidence?(lease: Lease, kind: EvidenceKind, query: EvidenceQuery): Promise<unknown>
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

// The last step of a task run carries the run's cost. Earlier steps are
// written as they happen, so the timeline keeps its order.
class StepLog {
  #held: { task: PackageId; step: StepInput } | null = null
  wrote = false
  readonly write: (task: PackageId, step: StepInput, cost?: number) => Promise<unknown>
  readonly task: PackageId | null
  constructor(write: StepLog['write'], task: PackageId | null) {
    this.write = write
    this.task = task
  }
  async record(task: PackageId, step: StepInput) {
    if (task !== this.task) {
      await this.write(task, step)
      return
    }
    this.wrote = true
    const previous = this.#held
    this.#held = { task, step }
    if (previous) await this.write(previous.task, previous.step)
  }
  async close(cost: number | undefined, closing: StepInput | null) {
    const last =
      this.#held ?? (this.task && !this.wrote && closing ? { task: this.task, step: closing } : null)
    this.#held = null
    if (last) await this.write(last.task, last.step, cost)
  }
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
      instructionsOfPeople: body.userInstructions.map((u) => u.text),
    }),
    ...state.progress,
    steps: state.steps
      .slice(-8)
      .map((s) => ({ kind: s.kind, actor: s.actor, summary: s.summary, result: s.result })),
  }
}
// The run's task list. Everything from the workspace is foreign text.
function contextMessage(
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
    'Open tasks:',
    untrusted('tasks', tasks.slice(0, 40).map(taskView), max),
    !ctx.directTask && agenda.dismissals.length
      ? 'Tasks people removed since your last run, with their reason. Do not replace them:\n' +
        untrusted('removed_tasks', agenda.dismissals.slice(-30), 8000)
      : '',
  ]
  return lines.filter(Boolean).join('\n\n')
}

async function prepareSession(agenda: Agenda, deps: LoopDeps, lease: Lease, steps: StepLog) {
  const { agent, run: info } = agenda
  const { store, clock } = deps
  const { runId } = lease
  const team = agenda.team.some((m) => m.agentId === agent.agentId)
    ? agenda.team
    : [agent, ...agenda.team]
  const available = deps.models.available()
  const tasks = new Map(
    agenda.tasks.map((t) => [
      t.packageId,
      { task: t, brief: t.brief, steps: [...t.steps], progress: t.progress } satisfies TaskState,
    ]),
  )
  const own = info.packageId ? tasks.get(info.packageId) : undefined
  if (info.direct && !own) return null
  const choice = resolveModel({
    agentId: agent.agentId,
    policy: agent.model,
    assignment: own?.brief?.body.assignment ?? null,
    available,
  })
  const model = choice && deps.models.open(choice)
  if (!choice || !model) return null
  const binding = info.cloud ?? info.direct
  if (binding) {
    const rates = rateOf(choice.model)
    if (
      choice.model !== info.model ||
      choice.provider !== info.provider ||
      model.account?.grantId !== binding.grantId ||
      model.account.version !== (info.cloud?.version ?? info.priceVersion) ||
      model.eurPerUsd !== binding.eurPerUsd ||
      rates.inputUsdPer1M !== binding.inputUsdPer1M ||
      rates.outputUsdPer1M !== binding.outputUsdPer1M
    )
      return null
  }
  if (choice.model !== info.model || choice.provider !== info.provider)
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
    directTask: info.direct ? info.packageId : null,
    agent,
    tasks,
    team,
    models: available,
    evidence: deps.evidence ?? evidenceOf(store, lease),
    knowledge: deps.knowledge ?? null,
    now: clock,
    writes: {
      brief: (...rest) => store.brief(lease, ...rest, clock()),
      step: (task, step) => steps.record(task, step),
      wake: (...rest) => store.wake(lease, ...rest, clock()),
      propose: (...rest) => store.propose(lease, ...rest, clock()),
      createTask: (input) => store.createTask(lease, input, clock()),
    },
  }
  return { ctx, choice, model }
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
    (run.direct && channel !== 'selfhost') ||
    (run.cloud && channel !== 'cloud') ||
    (!deps.models.simulated && channel !== 'selfhost' && !run.cloud)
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
  const uncertain = async (): Promise<LoopResult> => {
    await store.hold(lease)
    return { status: 'acceptance_unknown' }
  }
  const started = clock()
  let rounds = 0
  let tokensIn = 0
  let tokensOut = 0
  let budget = new RunBudget(0)
  let billed = false
  let steps: StepLog | null = null
  const settle = async (
    state: Settle['state'],
    failure?: string,
    closing?: StepInput | null,
    repositoryExplanation?: string,
  ) => {
    const charged = billed ? budget.spent : 0
    await steps?.close(billed ? charged : undefined, closing ?? null)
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
      spentCents: budget.spent,
      rounds,
      ...(failure && { failure }),
    }
  }
  try {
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
    const session = await prepareSession(agenda, deps, lease, steps)
    if (!session) return await settle('failed', 'no_model')
    const { ctx, choice, model } = session
    const renew = async () => !deps.shutdown?.aborted && store.renew(lease, clock())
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
      const result = await deliverInstruction(info, ctx, {
        lease,
        budget,
        price,
        meter: deps.meter,
        model,
        renew,
      })
      if (result === 'unknown') return uncertain()
      if (result === 'stopped') return await settle('cancelled', 'stopped')
      if (result === 'failed') return await settle('failed', 'model_unavailable')
      tokensIn = result.tokensIn
      tokensOut = result.tokensOut
      billed = true
      return await settle('completed', undefined, closingStep(role, result.summary))
    }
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
      const result = await assessCanonical(
        ctx.sandbox,
        choice.model,
        {
          lease,
          budget,
          price,
          meter: deps.meter,
          model,
          renew,
        },
        async (outcome, cost) => {
          rounds = 1
          await record(outcome, cost)
        },
      )
      if (result === 'unknown') return uncertain()
      return await settle(result.state, result.failure, null, result.explanation)
    }
    const offered = toolsFor(role, {
      evidence: ctx.evidence,
      knowledge: !!ctx.knowledge,
      sandbox: !!ctx.sandbox,
      direct: !!ctx.directTask,
    })
    const specs = toolSpecs(offered)
    const messages: ChatMessage[] = [
      { role: 'system', content: playbook(agent) },
      { role: 'user', content: contextMessage(ctx, agenda, info, limits.contextChars) },
    ]
    const specChars = JSON.stringify(specs).length
    let failures = 0
    let finish: string | undefined
    let final = ''
    while (true) {
      if (rounds >= limits.rounds)
        return await settle(
          'timed_out',
          'round_limit',
          closingStep(role, 'Stopped after too many steps'),
        )
      if (clock() - started > limits.runMs)
        return await settle('timed_out', 'time_limit', closingStep(role, 'Stopped after the time limit'))
      rounds++
      const response = await meteredCall({
        lease,
        budget,
        price,
        round: rounds,
        meter: deps.meter,
        model,
        request: { model: choice.model, messages, tools: specs, maxOutputTokens: limits.outputTokens },
        specChars,
        minOutputTokens: limits.minOutputTokens,
        renew,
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
      const { outcome, cost } = response
      await record(outcome, cost)
      if (!outcome.ok) {
        if (++failures >= limits.failures) return await settle('failed', 'model_unavailable')
        continue
      }
      // The model's own words are foreign text too. Only a bounded part is kept.
      final = outcome.text.slice(0, 4000)
      const calls = outcome.toolCalls
      messages.push({ role: 'assistant', content: final, toolCalls: calls.slice(0, limits.toolCalls) })
      if (!calls.length) break
      const results = await runCalls(ctx, offered, calls.slice(0, limits.toolCalls), limits.toolChars)
      for (const [index, result] of results.entries()) {
        const call = calls[index]!
        messages.push({ role: 'tool', toolCallId: call.id, content: result.content })
        await store.event(lease, 'tool', result.event, clock())
        if (result.policy)
          await store.event(lease, 'policy', { reason: result.policy, name: result.event.name }, clock())
        finish ??= result.finish
      }
      if (calls.length > limits.toolCalls)
        await store.event(
          lease,
          'policy',
          { reason: 'too_many_tool_calls', count: calls.length },
          clock(),
        )
      if (finish !== undefined) break
    }
    const summary = (finish ?? final).trim().slice(0, agentLimits.stepSummary)
    return await settle('completed', undefined, closingStep(role, summary || stepText.closing))
  } catch (error) {
    if (error instanceof StaleLease) return { status: 'stale' }
    try {
      if (error instanceof SandboxStopped) return await settle('cancelled', 'stopped')
      return await settle('failed', 'error')
    } catch (again) {
      if (again instanceof StaleLease) return { status: 'stale' }
      throw again
    }
  }
}
// Every stored kind through the lease-bound reader of the store.
function evidenceOf(store: RunStore, lease: Lease): EvidenceReader {
  if (!store.evidence) return {}
  const read = (kind: EvidenceKind, query: EvidenceQuery) => store.evidence!(lease, kind, query)
  return Object.fromEntries(
    EvidenceKind.options.map((kind) => [kind, (query: EvidenceQuery) => read(kind, query)]),
  )
}
function closingStep(role: AgentRole, summary: string): StepInput {
  return { kind: roleSpecs[role].closing, summary }
}
// Reads run in parallel. Platform writes run one after another in call order.
async function runCalls(
  ctx: ToolContext,
  offered: Parameters<typeof runToolCall>[1],
  calls: Parameters<typeof runToolCall>[2][],
  max: number,
) {
  const results: ToolRun[] = []
  const reads = calls
    .map((call, index) => ({ call, index }))
    .filter(({ call }) => offered.find((t) => t.name === call.name)?.effect === 'read')
  await Promise.all(
    reads.map(async ({ call, index }) => (results[index] = await runToolCall(ctx, offered, call, max))),
  )
  for (const [index, call] of calls.entries()) {
    if (!results[index]) results[index] = await runToolCall(ctx, offered, call, max)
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
  // Admits and enqueues agent-v1 in one transaction.
  admit(admission: agents.Admission): Promise<AdmissionOutcome>
}
export type SchedulerDeps = {
  store: SchedulerStore
  models: ModelGateway
  knowledgeVersion: string
  clock: () => number
}
// One pass: wakes first, then due agents. Admission checks budgets, the
// website cap and the balance again in SQL. A refused wake stays open.
export async function schedulePass(deps: SchedulerDeps) {
  const now = deps.clock()
  const [wakes, schedule] = await Promise.all([deps.store.openWakes(50), deps.store.schedule()])
  const roles = new Map(schedule.map((s) => [s.agentId, s.role]))
  const planned = planTick({ wakes, schedule, now })
  const available = deps.models.available()
  const outcomes: { runId: AgentRunId; outcome: AdmissionOutcome | 'no_model' }[] = []
  for (const run of planned) {
    // Fixed model, then the strategist's assignment, then our own agent. The
    // run resolves again when it starts and records a fallback as a step.
    const choice = resolveModel({
      agentId: run.agentId,
      policy: run.model,
      assignment: run.assignment,
      available,
    })
    if (!choice) {
      outcomes.push({ runId: run.runId, outcome: 'no_model' })
      continue
    }
    const price = await deps.store.price(run.workspaceId)
    if (
      !price ||
      (!price.billed && !deps.models.simulated) ||
      (price.billed && (price.direct || price.instruction) && run.wake?.reason !== 'user_start_now')
    ) {
      outcomes.push({ runId: run.runId, outcome: 'disabled' })
      continue
    }
    const role = roles.get(run.agentId) ?? 'maker'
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
    const outcome = await deps.store.admit({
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
    })
    outcomes.push({ runId: run.runId, outcome })
  }
  return outcomes
}

// Maintenance -------------------------------------------------------------------

export type DueMeasurement = Awaited<ReturnType<typeof agents.measureDue>>[number]
export type SearchMeasure = { metrics: SearchMetrics; terms: SearchTerm[] }
export type MaintenanceStore = {
  restoreDeferred(at: number): Promise<number>
  measureDue(at: number, limit: number): Promise<DueMeasurement[]>
  // Null until a stored Search Console set covers [from, to] completely.
  measureSearch(
    workspaceId: WorkspaceId,
    pages: string[],
    from: number,
    to: number,
  ): Promise<SearchMeasure | null>
  completeMeasurement(
    workspaceId: WorkspaceId,
    task: PackageId,
    outcome: { state: 'done'; after: SearchMetrics; terms: SearchTerm[] } | { state: 'not_measurable' },
    at: number,
  ): Promise<string>
  maintain(at: number): Promise<void>
}
// Search Console data arrives with a delay of a few days and imports may lag.
// A result still without complete data 56 days after going live (twice the
// window) is not measurable.
export const measureGiveUpMs = 2 * impactWindowMs
// Compares the 28 days after going live with the 28 days before (recorded at
// go-live). A result without data stays measuring until the give-up date.
export async function maintenancePass(deps: {
  store: MaintenanceStore
  clock: () => number
  retention: boolean
}) {
  const now = deps.clock()
  const restored = await deps.store.restoreDeferred(now)
  let measured = 0
  let unmeasurable = 0
  for (const due of await deps.store.measureDue(now, 50)) {
    const pages = due.pages.slice(0, agentLimits.impactPages)
    const found = pages.length
      ? await deps.store.measureSearch(due.workspaceId, pages, due.liveAt, due.liveAt + impactWindowMs)
      : null
    if (found) {
      await deps.store.completeMeasurement(
        due.workspaceId,
        due.packageId,
        { state: 'done', after: found.metrics, terms: found.terms.slice(0, agentLimits.impactTerms) },
        now,
      )
      measured++
    } else if (!pages.length || now - due.liveAt >= measureGiveUpMs) {
      await deps.store.completeMeasurement(
        due.workspaceId,
        due.packageId,
        { state: 'not_measurable' },
        now,
      )
      unmeasurable++
    }
  }
  if (deps.retention) await deps.store.maintain(now)
  return { restored, measured, unmeasurable }
}
