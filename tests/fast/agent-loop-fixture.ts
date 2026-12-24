import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { OrganizationId, PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import {
  AgentId,
  AgentRunId,
  type Agent,
  type AgentRole,
  type AgentType,
  type ModelPolicy,
  type StoredBrief,
  type TaskStep,
  type WorkBrief,
} from '@crawlfoundry/contracts/agents'
import {
  platformModels,
  platformPrice,
  StaleLease,
  type Agenda,
  type Lease,
  type LoopDeps,
  type ModelGateway,
  type RunInfo,
  type RunStore,
} from '@crawlfoundry/core/agent-loop'
import type { CreateTaskResult, NewTask } from '../../packages/core/src/agent-tools.ts'
import { taskProgress } from '../../packages/core/src/agent-roles.ts'
import type { ChatOutcome, ChatRequest } from '../../packages/core/src/providers/agent-models.ts'

// Simulated runs only: a scripted model, an in-memory store and a fixed clock.
// No network, no provider key, no paid call.

export const org = OrganizationId.parse(randomUUID())
export const site = WorkspaceId.parse(randomUUID())
export const at = Date.parse('2026-12-14T07:00:00Z')
export const id = () => AgentId.parse(randomUUID())
export function agentCard(
  role: AgentRole,
  type: AgentType,
  model: ModelPolicy = { policy: 'auto' },
): Agent {
  return {
    agentId: id(),
    organizationId: org,
    workspaceId: null,
    type,
    role,
    name: null,
    instructions: '',
    workTypes: [],
    pace: 'daily',
    state: 'active',
    pausedBy: null,
    budgetCents: 100_000,
    model,
    revision: 1,
    createdAt: at,
    removedAt: null,
  }
}
export function brief(assignee: Agent | null, extra: Partial<WorkBrief> = {}): WorkBrief {
  return {
    goal: 'More clicks for the pricing page',
    origin: { kind: 'site_audit', at },
    assignee: assignee?.agentId ?? null,
    assignment: assignee
      ? {
          agent: assignee.agentId,
          provider: 'crawlfoundry',
          model: platformModels[0].model,
          chosenBy: 'strategist',
          reason: 'Writing task',
          decidedAt: at,
          briefVersion: 2,
        }
      : null,
    evidence: [],
    rationale: 'Clicks fell by 30 % in four weeks.',
    affected: [],
    knowledge: [],
    constraints: [],
    acceptance: ['Title under 60 characters'],
    approval: { start: false, publish: true },
    budgetCapCents: null,
    verify: { method: 'observe' },
    userInstructions: [],
    dismissals: [],
    wakes: [],
    ...extra,
  }
}
let seq = 0
export function step(
  kind: TaskStep['kind'],
  actor: TaskStep['actor'],
  summary = 'Did something',
): TaskStep {
  seq++
  return {
    seq,
    at,
    actor,
    provider: null,
    model: null,
    runId: null,
    kind,
    summary,
    result: null,
    toActor: null,
    briefVersion: 2,
    costCents: null,
  }
}
export function task(body: WorkBrief | null, steps: TaskStep[] = []) {
  const packageId = PackageId.parse(randomUUID())
  const stored: StoredBrief | null = body && {
    packageId,
    version: 2,
    reason: 'assigned',
    actor: 'system',
    agentId: body.assignee,
    requester: 'source:site_audit',
    createdAt: at,
    body,
  }
  return {
    packageId,
    createdAt: at,
    fingerprint: 'site_audit:' + packageId,
    origin: { kind: 'site_audit' as const, requester: 'source:site_audit' as const },
    progress: taskProgress(steps),
    brief: stored,
    steps,
  }
}

type Write = { op: string; generation: number; args: unknown[] }
// The store fences writes by generation like the SQL lease functions do.
export function fakeStore(input: {
  agent: Agent
  team: Agent[]
  tasks: Agenda['tasks']
  info?: Partial<RunInfo>
  dismissals?: Agenda['dismissals']
  created?: CreateTaskResult['status']
}) {
  const state = {
    generation: 0,
    running: false,
    writes: [] as Write[],
    settles: [] as unknown[],
    versions: new Map<string, number>(),
    created: [] as NewTask[],
  }
  const runId = AgentRunId.parse(randomUUID())
  const info: RunInfo = {
    runId,
    packageId: input.tasks.length === 1 ? input.tasks[0]!.packageId : null,
    wakeId: null,
    provider: 'crawlfoundry',
    model: platformModels[0].model,
    chosenBy: 'strategist',
    connectionId: null,
    maximumCents: 0,
    spentCents: 0,
    priceVersion: null,
    playbookVersion: 'pb-test',
    knowledgeVersion: 'kb-test',
    briefVersion: null,
    generation: 1,
    leaseUntil: null,
    createdAt: at,
    ...input.info,
  }
  for (const t of input.tasks) state.versions.set(t.packageId, t.brief?.version ?? 0)
  const check = (lease: Lease) => {
    if (lease.generation !== state.generation) throw new StaleLease()
  }
  const write = (op: string, lease: Lease, ...args: unknown[]) => {
    check(lease)
    state.writes.push({ op, generation: lease.generation, args })
  }
  const store: RunStore = {
    claim(run) {
      if (run !== runId || state.running) return Promise.resolve(null)
      state.running = true
      return Promise.resolve(++state.generation)
    },
    renew: (lease) => (check(lease), Promise.resolve(true)),
    hold: (lease) => (write('hold', lease), Promise.resolve(true as const)),
    event: (lease, kind, detail) => (write('event', lease, kind, detail), Promise.resolve(1)),
    agenda: (lease) => {
      check(lease)
      return Promise.resolve({
        workspaceId: site,
        agent: input.agent,
        domain: 'example.com',
        run: info,
        team: input.team,
        tasks: input.tasks,
        dismissals: input.dismissals ?? [],
      })
    },
    createTask(lease, task) {
      write('createTask', lease, task)
      state.created.push(task)
      const status = input.created ?? 'created'
      return Promise.resolve(
        status === 'created'
          ? { status, packageId: PackageId.parse(randomUUID()), briefVersion: 1 }
          : { status, code: 'not_relevant' },
      )
    },
    brief(lease, taskId, reason, body, expected) {
      write('brief', lease, taskId, reason, body, expected)
      const current = state.versions.get(taskId) ?? 0
      if (current !== expected) return Promise.resolve(null)
      state.versions.set(taskId, current + 1)
      return Promise.resolve(current + 1)
    },
    step: (lease, taskId, s) => (write('step', lease, taskId, s), Promise.resolve(1)),
    wake: (lease, taskId, target, reason, note) => (
      write('wake', lease, taskId, target, reason, note),
      Promise.resolve({ status: 'ok' as const, created: true })
    ),
    propose: (lease, taskId, proposal, summary, instruction) => (
      write('propose', lease, taskId, proposal, summary, instruction),
      Promise.resolve('ready')
    ),
    settle(lease, outcome) {
      write('settle', lease, outcome)
      state.settles.push(outcome)
      state.running = false
      return Promise.resolve('settled')
    },
  }
  return { store, state, runId, takeOver: () => void state.generation++ }
}

export type Script = (request: ChatRequest, round: number) => ChatOutcome
export function fakeModels(script: Script, available = true) {
  const requests: ChatRequest[] = []
  const meter = {
    reserved: 0,
    settled: 0,
    refs: new Map<string, number>(),
    receipts: new Map<string, ProviderReceipt>(),
  }
  const models: ModelGateway = {
    simulated: true,
    available: () =>
      platformModels.map((m) => ({
        provider: 'crawlfoundry' as const,
        model: m.model,
        label: m.label,
        available,
      })),
    open: (choice) =>
      available && choice.provider === 'crawlfoundry'
        ? {
            eurPerUsd: '0.92',
            price: platformPrice(choice.model)!,
            client: {
              async chat(request, authorize) {
                if (!(await authorize())) return { ok: false, confirmedUnbilled: true }
                requests.push(structuredClone(request))
                return script(request, requests.length)
              },
            },
          }
        : null,
  }
  const deps: Omit<LoopDeps, 'store'> = {
    channel: () => Promise.resolve('selfhost'),
    models,
    meter: {
      reserve({ lease, ref, operatorMaximum: maximum }) {
        assert.ok(lease.generation > 0)
        meter.reserved += maximum
        meter.refs.set(ref, maximum)
        return Promise.resolve('ok')
      },
      record(lease, ref, receipt) {
        assert.ok(lease.generation > 0 && meter.refs.has(ref))
        meter.receipts.set(ref, receipt)
        return Promise.resolve(true)
      },
      settle(ref: string, cents: number) {
        assert.ok(cents <= meter.refs.get(ref)!, 'operator charge stays within its reservation')
        meter.refs.delete(ref)
        meter.settled += cents
        return Promise.resolve(true)
      },
    },
    clock: () => at,
  }
  return { deps, requests, meter }
}
export const call = (name: string, args: unknown, n = 1) => ({
  id: `call_${n}_${name}`,
  name,
  arguments: JSON.stringify(args),
})
export const reply = (
  toolCalls: ReturnType<typeof call>[],
  usage = { inputTokens: 2000, outputTokens: 300 },
) => ({ ok: true, text: '', toolCalls, usage: { ...usage, costUsd: null } }) satisfies ChatOutcome
