import { AgentRunMessage } from '@crawlfoundry/contracts/agents'
import {
  maintenancePass,
  platformGateway,
  runAgent,
  schedulePass,
  type AgentMeter,
  type AgentSandbox,
  type KnowledgePort,
  type ModelGateway,
} from '@crawlfoundry/core/agent-loop'
import { agentQueue, agents, type Database } from '@crawlfoundry/database'
import { logged, workJobs } from '../job.ts'
import { agentKeyMode, providerHub } from '@crawlfoundry/core/provider-settings'
import { mountedMailKey } from '../mail.ts'
import {
  agentMeter,
  maintenanceStore,
  pricing,
  runStore,
  schedulerStore,
  type ChannelOf,
} from './store.ts'
import { knowledgePort } from './knowledge.ts'
import { configuredSandbox } from './sandbox.ts'
import type { RepositorySource } from '@crawlfoundry/core/repository-read'

export { agentMeter, knowledgePort }

// Choose exactly one mount. A missing or unreadable dedicated key stops startup.
export function mountedAgentKey(read = mountedMailKey) {
  return read(agentKeyMode() === 'isolated' ? '/run/secrets/agent-key' : '/run/secrets/providers-key')
}

export function agentProfile(db: Database, key: Buffer) {
  return providerHub(
    db,
    agentKeyMode() === 'isolated'
      ? { agentKey: key, task: 'agent' }
      : { providerKey: key, task: 'agent' },
  )
}

export async function installationAgent(db: Database, key: Buffer, source?: RepositorySource) {
  const hub = agentProfile(db, key)
  await hub.refresh()
  return agentWorker(db, {
    sandbox: configuredSandbox(db, source),
    models: platformGateway(hub.profile),
    meter: agentMeter(db),
    knowledge: knowledgePort(),
    channelOf: () =>
      hub.profile().ai.openrouter?.agentReady &&
      (db.serviceMode === 'selfhost' || db.serviceMode === 'cloud')
        ? db.serviceMode
        : undefined,
    refresh: hub.refresh,
  })
}

export type AgentWorkerDeps = {
  sandbox?: AgentSandbox | undefined
  models: ModelGateway
  meter: AgentMeter
  knowledge: KnowledgePort
  // An unrelated market data supplier cannot authorize an agent.
  channelOf: ChannelOf
  clock?: () => number
  // refresh reloads the provider settings, so saved keys apply without a restart.
  refresh?: () => Promise<unknown>
}

// The Crawl Foundry agent in the worker (CF_TASK=agent, locally CF_AGENT_WORKER=1).
//
// A periodic pass admits runs: open wakes first, then agents whose slot is
// due in the organization's time zone. Admission and the agent-v1 message
// share one transaction. Only the first claim can start a model call.
// Maintenance closes abandoned runs independently of pg-boss retries.
export async function agentWorker(
  db: Database,
  deps: AgentWorkerDeps,
  options: { slots?: number; every?: number } = {},
) {
  const clock = deps.clock ?? Date.now
  const prices = pricing(db, deps.channelOf)
  const store = runStore(db)
  const scheduler = schedulerStore(db, prices.price)
  const maintenance = maintenanceStore(db)
  const slots = options.slots ?? 2
  if (!Number.isSafeInteger(slots) || slots < 1 || slots > 32)
    throw new Error('Invalid agent concurrency')
  const running = new Set<Promise<void>>()
  const shutdown = new AbortController()
  await workJobs(
    db,
    agentQueue,
    { localConcurrency: slots, batchSize: 1, pollingIntervalSeconds: 2 },
    async (entry) => {
      const message = AgentRunMessage.parse(entry.data)
      if (entry.id !== message.runId) throw new Error('Unexpected agent delivery identity')
      const work = runAgent(message.runId, {
        sandbox: deps.sandbox,
        shutdown: shutdown.signal,
        store,
        models: deps.models,
        meter: deps.meter,
        knowledge: deps.knowledge,
        channel: prices.channel,
        clock,
      }).then(() => undefined)
      running.add(work)
      try {
        await work
      } finally {
        running.delete(work)
      }
    },
  )
  let pass: Promise<void> | undefined
  let ticks = 0
  const tick = () => {
    pass ??= (async () => {
      if (ticks % 10 === 0) await db.process((tx) => agents.recoverRuns(tx, clock()))
      if (ticks % 3 === 0) await deps.refresh?.()
      if (running.size < slots)
        await schedulePass({
          store: scheduler,
          models: deps.models,
          knowledgeVersion: deps.knowledge.version,
          clock,
        })
      // Maintenance every tenth pass. Retention once an hour.
      if (ticks % 10 === 0)
        await maintenancePass({ store: maintenance, clock, retention: ticks % 120 === 0 })
      ticks++
    })()
      .catch(logged('agents.pass_failed'))
      .finally(() => {
        pass = undefined
      })
  }
  const timer = setInterval(tick, options.every ?? 30_000)
  tick()
  return async () => {
    clearInterval(timer)
    shutdown.abort()
    await db.queue.offWork(agentQueue)
    await pass
    await Promise.all(running)
  }
}
