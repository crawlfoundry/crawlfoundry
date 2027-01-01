import { setTimeout as wait } from 'node:timers/promises'
import type { ComputerOrder, ComputerReply, ComputerResult } from '@crawlfoundry/contracts/computer'
import { agentLimits, type AvailableModel } from '@crawlfoundry/contracts/agents'
import type { computers } from '@crawlfoundry/database'
import { StaleLease, type Lease } from './agent-call.ts'
import { SeenEvidence } from './agent-company.ts'
import {
  closingStep,
  contextMessage,
  evidenceOf,
  loadCompany,
  loopLimits,
  pauseMessage,
  toolWrites,
  type RunStore,
} from './agent-loop.ts'
import { agentLabel, playbook, playbookVersion } from './agent-roles.ts'
import { callTool, closeSteps, StepLog } from './agent-steps.ts'
import {
  platformTools,
  toolSpecs,
  type KnowledgePort,
  type TaskState,
  type ToolContext,
} from './agent-tools.ts'
import { platformProvider } from './providers/agent-models.ts'

// One run on the own computer (docs/external-agent.md). Only the model moves:
// the same playbook, the same tools of the role and the same approvals. The
// computer thinks, this side reads the tasks and executes every tool. It costs
// no balance, so no money is reserved and no supplier is called.

export type ComputerStore = {
  admit(
    versions: { subscription: boolean; playbook: string; knowledge: string },
    at: number,
  ): Promise<computers.Admitted[]>
  offer(lease: Lease, order: ComputerOrder): Promise<boolean>
  poll(lease: Lease, at: number): Promise<computers.Mail>
  answer(lease: Lease, callId: string, reply: ComputerReply): Promise<boolean>
  sweep(at: number): Promise<void>
}
export type ComputerDeps = {
  store: RunStore
  mail: ComputerStore
  knowledge: KnowledgePort
  subscription: boolean
  clock: () => number
  shutdown?: AbortSignal
  limits?: { rounds?: number; runMs?: number; pollMs?: number; closeMs?: number }
}
const limitsOf = (deps: ComputerDeps) => ({
  rounds: loopLimits.rounds,
  // A person's own program is slower than a model call, so it gets longer.
  runMs: 30 * 60_000,
  pollMs: 500,
  // Time to say goodbye after the last tool or the time limit.
  closeMs: 60_000,
  ...deps.limits,
})
type Outcome = Parameters<RunStore['settle']>[1]

// "default" leaves the choice to the program. Another place replaces it later.
function modelsOf(run: computers.Admitted): AvailableModel[] {
  const provider = ({ claude: 'anthropic', codex: 'openai', gemini: 'google' } as const)[run.program]
  return [
    { provider: platformProvider, model: 'default', label: 'Default of the program', available: true },
    ...run.models.map((m) => ({ provider, model: m.id, label: m.label, available: true })),
  ]
}

async function prepare(run: computers.Admitted, deps: ComputerDeps) {
  const { store, clock } = deps
  const lease: Lease = { runId: run.runId, generation: run.generation }
  const agenda = await store.agenda(lease)
  const { agent, run: info } = agenda
  const task = agenda.tasks.find((t) => t.packageId === info.packageId)
  if (!task) return null
  const state: TaskState = { task, brief: task.brief, steps: [...task.steps], progress: task.progress }
  const steps = new StepLog((id, step) => store.step(lease, id, step, clock()), task.packageId)
  const ctx: ToolContext = {
    runId: run.runId,
    // One task per run. A handover ends it and the next run starts from there.
    directTask: task.packageId,
    startedFor: task.packageId,
    agent,
    tasks: new Map([[task.packageId, state]]),
    team: agenda.team.some((m) => m.agentId === agent.agentId) ? agenda.team : [agent, ...agenda.team],
    models: modelsOf(run),
    evidence: evidenceOf(store, lease),
    knowledge: deps.knowledge,
    company: await loadCompany(store, lease, clock),
    seen: new SeenEvidence(),
    now: clock,
    writes: toolWrites(store, lease, steps, clock),
  }
  const { offered, files, notice } = await platformTools(
    ctx,
    info,
    lease,
    agenda.workspaceId,
    store.catalog,
    { filesOnly: true },
  )
  const { rounds, runMs } = limitsOf(deps)
  const order: ComputerOrder = {
    agent: agentLabel(agent),
    role: agent.role,
    model: run.model,
    system: playbook(agent, files) + notice,
    input: contextMessage(ctx, agenda, info, loopLimits.contextChars),
    tools: toolSpecs(offered),
    limits: { rounds, runMs },
  }
  return { lease, agent, steps, ctx, offered, order }
}

// The end the device reported, in the words of a run.
function outcomeOf(end: NonNullable<computers.Mail['end']>): Pick<Outcome, 'state' | 'failure'> {
  if (end.outcome === 'completed') return { state: 'completed' }
  if (end.outcome === 'stopped') return { state: 'cancelled', failure: 'stopped' }
  return { state: 'failed', failure: end.failure ?? 'device_error' }
}

export async function runComputer(run: computers.Admitted, deps: ComputerDeps) {
  const { store, mail, clock } = deps
  const limits = limitsOf(deps)
  const lease: Lease = { runId: run.runId, generation: run.generation }
  const started = clock()
  let steps: StepLog | null = null
  const paused = async () => !!store.pauseDeadline && (await store.pauseDeadline(lease)) !== null
  const stopped = { state: 'cancelled', failure: 'stopped' } as const
  const settle = async (
    outcome: Pick<Outcome, 'state' | 'failure'>,
    closing: Parameters<StepLog['close']>[1] = null,
    tokens?: ComputerResult['tokens'],
  ) => {
    if (await closeSteps({ store, lease, steps, clock }, paused, undefined, closing)) outcome = stopped
    const spent = { tokensIn: tokens?.input ?? 0, tokensOut: tokens?.output ?? 0 }
    await store.settle(lease, { ...outcome, chargedCents: 0, ...spent }, clock())
    await mail.sweep(clock())
    return outcome.state
  }
  try {
    const session = await prepare(run, deps)
    if (!session) return await settle(stopped)
    steps = session.steps
    const { agent, ctx, offered } = session
    if (!(await mail.offer(lease, session.order))) throw new StaleLease()
    let finish: string | undefined
    let finished = 0
    for (;;) {
      const post = await mail.poll(lease, clock())
      if (post.stop || deps.shutdown?.aborted) return await settle(stopped)
      const reads = post.calls.filter((call) => call.name === 'read_files').length
      // One after another in the order of arrival, the reads too.
      for (const call of post.calls) {
        if (finish !== undefined) {
          const content = JSON.stringify({ error: 'This run has ended.' })
          await mail.answer(lease, call.callId, { content, finish: true })
          continue
        }
        if (await paused()) {
          await mail.answer(lease, call.callId, { content: pauseMessage, finish: true })
          return await settle(stopped)
        }
        const { callId: id, name, arguments: input } = call
        const request = { id, name, arguments: input }
        const max =
          name === 'read_files' ? Math.floor(loopLimits.toolChars / reads) : loopLimits.toolChars
        const result = await callTool(store, ctx, steps, offered, request, max)
        if (await paused()) {
          await mail.answer(lease, call.callId, { content: pauseMessage, finish: true })
          return await settle(stopped)
        }
        await store.event(lease, 'tool', result.event, clock())
        if (result.policy)
          await store.event(lease, 'policy', { reason: result.policy, name: result.event.name }, clock())
        if (result.finish !== undefined) {
          finish = result.finish
          finished = clock()
        }
        // A cut through a surrogate pair would make the mailbox reject the JSON.
        const content = result.content.toWellFormed()
        await mail.answer(lease, call.callId, { content, finish: result.finish !== undefined })
      }
      const { end } = post
      const summary = (finish ?? end?.summary ?? '').trim().slice(0, agentLimits.stepSummary)
      // The work counts as done once an agent finished it, whatever comes after.
      if (finish !== undefined && (end || clock() - finished > limits.closeMs))
        return await settle({ state: 'completed' }, closingStep(agent.role, summary), end?.tokens)
      if (end) {
        const outcome = outcomeOf(end)
        const done = outcome.state === 'completed'
        return await settle(outcome, done ? closingStep(agent.role, summary) : null, end.tokens)
      }
      // The computer stops itself at runMs. This is the limit behind it.
      if (clock() - started > limits.runMs + limits.closeMs)
        return await settle(
          { state: 'timed_out', failure: 'time_limit' },
          closingStep(agent.role, 'Stopped after the time limit'),
        )
      await wait(limits.pollMs)
    }
  } catch (error) {
    try {
      const stale = error instanceof StaleLease
      if (stale && !(await paused())) return 'stale'
      return await settle(stale ? stopped : { state: 'failed', failure: 'error' })
    } catch (again) {
      if (again instanceof StaleLease) return 'stale'
      throw again
    }
  }
}

export function admitComputers(deps: ComputerDeps) {
  const versions = {
    subscription: deps.subscription,
    playbook: playbookVersion,
    knowledge: deps.knowledge.version,
  }
  return deps.mail.admit(versions, deps.clock())
}
