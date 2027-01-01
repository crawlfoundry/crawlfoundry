import {
  fitsFileRound,
  meteredCall,
  RunBudget,
  StaleLease,
  type AgentMeter,
  type Lease,
} from './agent-call.ts'
import { fileHistory, replyRound } from './model-round.ts'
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
} from '@crawlfoundry/contracts/agents'
import type { ConnectAgentReceipt } from '@crawlfoundry/contracts/connect'
import { sqlState, type agents } from '@crawlfoundry/database'
import type { ConnectAgents, RemoteRun, RemoteTurn } from './agent-connect.ts'
import { deskModels, priceProof, type ModelDesk } from './agent-model-catalog.ts'
import { agentLabel, playbook, playbookVersion, roleSpecs, stepText } from './agent-roles.ts'
import { sandboxFor, SandboxStopped, type AgentSandbox } from './agent-sandbox.ts'
import { callTool, closeSteps, StepLog } from './agent-steps.ts'
export type { AgentSandbox } from './agent-sandbox.ts'
import {
  defaultToolChars,
  eventTool,
  toolSpecs,
  platformTools,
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
  type CatalogReads,
  type ToolRun,
} from './agent-tools.ts'
import { assignableModels, modelTariff, type RemoteDesk } from './platform-catalog.ts'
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
  resolveModel,
  type ChatMessage,
  type ChatOutcome,
  type ModelChoice,
  type ModelGateway,
  type RunPrice,
} from './providers/agent-models.ts'

// Agent runs (ADR 0012). Every write checks the lease generation.
// Each model call reserves its maximum before dispatch. Settlement captures
// the charge once and releases the rest of the reservation. Through Connect the
// run reserves once and gets one receipt for all its turns.

export {
  agentLabel,
  agentLabels,
  handbackLimit,
  playbook,
  playbookVersion,
  roleSpecs,
} from './agent-roles.ts'
export {
  schedulePass,
  type AdmissionOutcome,
  type SchedulerStore,
  type SchedulerDeps,
} from './agent-admission.ts'
export { agentTimeZone, busyMs, lastStart, nextStart, planTick } from './agent-schedule.ts'
export {
  agentTools,
  toolSpecs,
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
  openRouterChat,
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
  connectCatalog,
  linkedAgents,
  reconcileConnect,
  type ConnectAgents,
  type ConnectRunStore,
} from './agent-connect.ts'
export type RunInfo = agents.RunInfo
const relayTariff = (proof?: ModelPriceProof) => (proof?.tariff ? { tariff: proof.tariff } : {})
const relayTerms = (price: RunPrice, eurPerUsd: string) =>
  price.billed ? { priceVersion: price.priceVersion, eurPerUsd } : undefined
export type Channel = Extract<RunPrice, { billed: true }>['channel']
type Settle = Parameters<typeof agents.settleRun>[2]
export type RunStore = {
  catalog?: CatalogReads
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
  // Selection and list of the website's organization. The relay holds the list for Connect.
  models?(workspaceId: WorkspaceId): Promise<ModelDesk | RemoteDesk | null>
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
  toolChars: defaultToolChars,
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
      ? untrusted(
          'available_models',
          ctx.models.filter((m) => m.available),
          max,
        )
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
async function orderedModels({ agent, run, workspaceId }: Agenda, deps: LoopDeps) {
  const { models, store, channel } = deps
  const kept = run.price?.price
  if (kept && (kept.model !== run.model || priceProof(kept).hash !== run.price?.hash)) return null
  const eurPerUsd = models.eurPerUsd?.()
  // Nobody else assigns models, so nobody else asks the relay.
  const relay = run.connect && agent.role === 'strategist' ? deps.connect : undefined
  const desk = kept && (eurPerUsd || relay) ? await store.models?.(workspaceId) : null
  if (desk && 'connectGrant' in desk)
    return { kept, available: relay ? await assignableModels(desk, relay) : [] }
  if (!desk || !eurPerUsd) return { kept, available: kept || run.direct ? [] : models.available() }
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

// An approval names one model. One with a price also binds account, rate and terms.
function approvedModel(
  run: Agenda['run'],
  model: NonNullable<ReturnType<ModelGateway['open']>>,
  changed: boolean,
) {
  if (run.connect && changed) return false
  const binding = run.sale ?? run.cloud ?? run.direct
  return (
    !binding ||
    (!changed &&
      model.account?.grantId === binding.grantId &&
      model.account.version === (run.sale?.version ?? run.cloud?.version ?? run.priceVersion) &&
      model.eurPerUsd === binding.eurPerUsd &&
      model.price.inputUsdPer1M === binding.inputUsdPer1M &&
      model.price.outputUsdPer1M === binding.outputUsdPer1M)
  )
}

async function prepareSession(agenda: Agenda, deps: LoopDeps, lease: Lease, steps: StepLog) {
  const { agent, run: info } = agenda
  const { store, clock } = deps
  const { runId } = lease
  const team = agenda.team.some((m) => m.agentId === agent.agentId)
    ? agenda.team
    : [agent, ...agenda.team]
  const models = info.connect ? deps.connect?.models : deps.models
  if (!models || (info.connect && info.connect.grantId !== deps.connect?.grantId)) return null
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
  if ((info.direct || info.sale || info.connect) && !own) return null
  const choice: ModelChoice | null =
    kept || info.direct || info.sale || info.cloud || info.connect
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
  if (!choice) return null
  const model = models.open({ ...choice, price: kept, eurPerUsd: info.price?.eurPerUsd })
  const changed = choice.model !== info.model || choice.provider !== info.provider
  if (!model || !approvedModel(info, model, changed)) return null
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
    directTask: info.direct || info.sale || info.connect ? info.packageId : null,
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
    tools: outcome.ok ? outcome.toolCalls.slice(0, 10).map((c) => eventTool(c.name)) : [],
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
    (run.sale &&
      (channel !== 'cloud' ||
        run.cloud ||
        !run.price?.tariff ||
        !run.packageId ||
        run.price.tariff !== modelTariff('cloud', run.sale.eurPerUsd, run.price.hash) ||
        run.price.eurPerUsd !== run.sale.eurPerUsd ||
        run.maximumCents > 500)) ||
    (!deps.models.simulated && channel !== 'selfhost' && !run.cloud && !run.sale && !run.connect)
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
  let sale = false
  // A diagnostic stop message is not a delivered result.
  const callClosing = (state: Settle['state'], step?: StepInput | null) =>
    sale && state !== 'completed' ? null : (step ?? null)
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
    if (await closeSteps(run, pausing, billed ? charged : undefined, callClosing(state, closing))) {
      state = 'cancelled'
      failure = 'stopped'
      repositoryExplanation = undefined
    }
    // Keep the historical failure for the local limit distinct from a supplier refusal.
    if (failure === 'provider_limit') failure = 'provider_quota'
    else if (failure === 'key_limit') failure = 'provider_limit'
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
    if (settled === 'waived' || settled === 'cancelled_free') charged = 0
    if (settled === 'cancelled' || settled === 'cancelled_free') {
      state = 'cancelled'
      failure = 'stopped'
    } else if (settled !== 'waived' && settled !== 'settled' && settled !== 'same')
      throw new StaleLease()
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
    if (sale && sqlState(error) === '40P01') throw error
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
    sale = !!info.sale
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
      sale: info.sale ? { usd: 0n } : undefined,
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
      if (typeof result === 'string')
        return await settle('failed', result === 'failed' ? 'model_unavailable' : result)
      tokensIn = result.tokensIn
      tokensOut = result.tokensOut
      billed = true
      // The proposal is saved. Its step stays, even when a pause arrives now.
      await steps.record(info.packageId!, closingStep(role, result.summary))
      return await settle('completed')
    }
    if (!info.connect && !sale)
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
    const { offered, notice, files } = await platformTools(
      ctx,
      info,
      lease,
      agenda.workspaceId,
      store.catalog,
      deps.connect,
    )
    const specs = toolSpecs(offered)
    const messages: ChatMessage[] = [
      { role: 'system', content: playbook(agent, files) + notice },
      { role: 'user', content: contextMessage(ctx, agenda, info, limits.contextChars) },
    ]
    const specChars = JSON.stringify(specs).length
    if (info.connect && deps.connect) {
      const { type, name, instructions, workTypes } = agent
      if (!(await store.openRemote?.(lease))) return await settle('cancelled', 'stopped')
      const profile = {
        model: choice.model,
        priceHash: priceProof(model.price).hash,
        ...relayTariff(info.price),
        playbookVersion,
        role,
        type,
        name,
        instructions,
        workTypes,
        evidence: EvidenceKind.options.filter((kind) => !!ctx.evidence[kind]),
        knowledge: !!ctx.knowledge,
        company: hasCompany(ctx.company),
        ...(files && { files: true as const }),
      }
      const terms = relayTerms(price, model.eurPerUsd)
      remote = deps.connect.run(runId, info.maximumCents, profile, terms)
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
      const finish = await replyRound(
        messages,
        outcome,
        limits.toolCalls,
        4000,
        async (calls) => {
          const reads = calls.filter((c) => c.name === 'read_files').length
          const results = await runCalls(ctx, offered, calls, pausing, (item) => {
            const max =
              item.name === 'read_files' ? Math.floor(limits.toolChars / reads) : limits.toolChars
            return callTool(store, ctx, steps, offered, item, max)
          })
          if (reads && !results.some((r) => r.finish)) {
            const next: ChatMessage[] = results.map(({ content }, index) => ({
              role: 'tool',
              toolCallId: calls[index]!.id,
              content,
            }))
            const request = {
              model: choice.model,
              messages: fileHistory([...messages, ...next], limits.toolChars),
              tools: specs,
            }
            if (!fitsFileRound(call, request, limits.minOutputTokens)) {
              for (const result of results) {
                if (result.event.name !== 'read_files' || !result.event.ok) continue
                result.content = JSON.stringify({ error: 'too_large' })
                result.event = {
                  ...result.event,
                  ok: false,
                  error: 'too_large',
                  chars: result.content.length,
                }
              }
            }
          }
          return results
        },
        async (result) => {
          await store.event(lease, 'tool', result.event, clock())
          if (result.policy)
            await store.event(
              lease,
              'policy',
              { reason: result.policy, name: result.event.name },
              clock(),
            )
        },
      )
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
        !info.sale &&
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
          request: {
            model: choice.model,
            messages: fileHistory(messages, limits.toolChars),
            tools: [],
            maxOutputTokens: limits.minOutputTokens,
          },
          specChars: 2,
          minOutputTokens: limits.minOutputTokens,
          authorizeClose: async (ref) => !deps.shutdown?.aborted && authorize(lease, ref),
        })
        if (last === 'unknown') return uncertain()
        if (typeof last !== 'string') await record(last.outcome, last.cost)
      }
      return settle('cancelled', 'stopped')
    }
    // A paid run needs a result to count as finished.
    const complete = (summary: string) =>
      sale && !summary
        ? settle('failed', 'model_unavailable')
        : settle('completed', undefined, closingStep(role, summary))
    const endCall = (response: string) => {
      if (response === 'unknown') return uncertain()
      if (response === 'stopped') return settle('cancelled', 'stopped')
      if (response === 'budget')
        return settle('budget_exhausted', undefined, closingStep(role, 'Stopped at the cost limit'))
      return settle('failed', response)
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
            retryBusy: true,
            round: rounds,
            request: {
              model: choice.model,
              messages: fileHistory(messages, limits.toolChars),
              tools: specs,
              maxOutputTokens: limits.outputTokens,
            },
            specChars,
            minOutputTokens: limits.minOutputTokens,
          })
      if (typeof response === 'string') return await endCall(response)
      const { outcome } = response
      const cost = 'spentCents' in response ? remoteCost(response.spentCents) : response.cost
      await record(outcome, cost)
      if (!outcome.ok) {
        if (++failures >= limits.failures)
          return await settle('failed', outcome.reason ?? 'model_unavailable')
        continue
      }
      finish = await applyReply(outcome)
      if (await pausing()) return await stop()
    }
    const summary = finish.trim().slice(0, agentLimits.stepSummary)
    return await complete(summary)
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
    if ((ctx.directTask || call.name === 'propose_change') && results[index]?.finish !== undefined)
      return results.slice(0, index + 1)
  }
  return results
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
