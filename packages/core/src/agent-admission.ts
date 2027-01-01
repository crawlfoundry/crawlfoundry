import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { ModelPriceProof } from '@crawlfoundry/contracts/agent-model-catalog'
import {
  runMaximumCents,
  type AgentRole,
  type AgentRunId,
  type WakeId,
} from '@crawlfoundry/contracts/agents'
import type { agents } from '@crawlfoundry/database'
import type { ConnectAgents } from './agent-connect.ts'
import { orderModel, priceProof, type ModelDesk } from './agent-model-catalog.ts'
import { playbookVersion } from './agent-roles.ts'
import { planTick, type OpenWake, type PlannedRun, type ScheduledAgent } from './agent-schedule.ts'
import { admissionReason, refusal, type RefuseStart } from './agent-starts.ts'
import { digest } from './digest.ts'
import { logged } from './log.ts'
import {
  platformPrice,
  platformProvider,
  resolveModel,
  type ModelGateway,
  type RunPrice,
} from './providers/agent-models.ts'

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
// Only old direct orders and platform contracts can name a model outside the list.
async function orderFor(deps: SchedulerDeps, run: PlannedRun, role: AgentRole, price: RunPrice | null) {
  const proof = run.wake?.approved
  const platform =
    price?.billed &&
    (price.instruction || price.channel === 'connect' || (price.channel === 'cloud' && !!proof))
  if (platform && proof) {
    if (!proof.tariff || !proof.eurPerUsd || priceProof(proof.price).hash !== proof.hash) return null
    return {
      provider: platformProvider,
      model: proof.price.model,
      chosenBy: 'user' as const,
      connectionId: null,
      proof,
    }
  }
  const legacy = run.wake?.legacyModel
  if (price?.billed && (price.direct || platform) && legacy) {
    if (!platformPrice(legacy)) return null
    return {
      provider: platformProvider,
      model: legacy,
      chosenBy: 'user' as const,
      connectionId: null,
      proof: undefined,
    }
  }
  if (platform) return undefined
  const eurPerUsd = deps.models.eurPerUsd?.()
  const desk = eurPerUsd && (await deps.store.models?.(run.workspaceId, run.wake?.wakeId ?? null))
  if (!desk) return price?.billed && price.channel === 'selfhost' ? null : undefined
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
// website cap and the balance again in SQL. Only unapproved hints stay open.
// A wallet run and a single instruction can be waiting on the same website.
function wakePrice(price: RunPrice | null, instruction: number | undefined): RunPrice | null {
  return instruction && price?.billed && price.channel === 'cloud' && !price.instruction
    ? { ...price, priceVersion: instruction, instruction: true }
    : price
}
export async function schedulePass(deps: SchedulerDeps) {
  const now = deps.clock()
  const [wakes, schedule] = await Promise.all([deps.store.openWakes(50), deps.store.schedule()])
  const roles = new Map(schedule.map((s) => [s.agentId, s.role]))
  const planned = planTick({ wakes, schedule, now })
  const outcomes: { runId: AgentRunId; outcome: AdmissionOutcome | 'no_model' }[] = []
  const note = async (run: PlannedRun, outcome: AdmissionOutcome | 'no_model') => {
    outcomes.push({ runId: run.runId, outcome })
    const wake = run.wake
    if (
      wake &&
      (wake.reason === 'schedule' || wake.reason === 'user_start_now') &&
      outcome !== 'admitted' &&
      outcome !== 'same'
    )
      await deps.store.refuse?.(wake.wakeId, refusal(outcome), now, admissionReason(outcome))
  }
  const start = async (run: PlannedRun) => {
    if (run.wake?.expiresAt && run.wake.expiresAt <= now) {
      outcomes.push({ runId: run.runId, outcome: 'conflict' })
      await deps.store.refuse?.(run.wake.wakeId, 'refused', now, 'preview_expired')
      return
    }
    const price = wakePrice(await deps.store.price(run.workspaceId), run.wake?.instructionVersion)
    const remote = price?.billed && price.channel === 'connect'
    // Fixed model, then the strategist's assignment, then our own agent. The
    // run resolves again when it starts and records a fallback as a step.
    const assigned = roles.get(run.agentId)
    const role = assigned ?? 'maker'
    // Legacy wakes may lack a schedule row. Never assume a higher limit for them.
    const cap = assigned ? runMaximumCents[assigned] : Math.min(...Object.values(runMaximumCents))
    if ((run.wake?.maximumCents ?? 0) > cap) return note(run, 'agent_budget')
    const order = await orderFor(deps, run, role, price)
    const choice =
      order === undefined
        ? resolveModel({
            agentId: run.agentId,
            policy: run.model,
            assignment: run.assignment,
            available: (remote ? deps.connect?.models : deps.models)?.available() ?? [],
          })
        : order
    if (!choice) return note(run, 'no_model')
    if (
      !price ||
      (!price.billed && !deps.models.simulated) ||
      (price.billed &&
        (price.direct || price.instruction || remote) &&
        run.wake?.reason !== 'user_start_now' &&
        run.wake?.reason !== 'schedule')
    )
      return note(run, 'disabled')
    const maximumCents = price.billed ? (run.wake?.maximumCents ?? cap) : 0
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
  for (const run of planned) await start(run).catch(logged('agents.schedule_failed'))
  return outcomes
}
