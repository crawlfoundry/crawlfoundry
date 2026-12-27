import { randomUUID } from 'node:crypto'
import { AgentRunMessage } from '@crawlfoundry/contracts/agents'
import {
  maintenancePass,
  platformGateway,
  reconcileConnect,
  runAgent,
  schedulePass,
  type AgentMeter,
  type AgentSandbox,
  type ConnectAgents,
  type KnowledgePort,
  type ModelGateway,
} from '@crawlfoundry/core/agent-loop'
import { startPass } from '@crawlfoundry/core/agent-starts'
import { agentQueue, agents, type Database } from '@crawlfoundry/database'
import { logged, workJobs } from '../job.ts'
import { computerOptions } from '@crawlfoundry/core/computers'
import { agentKeyMode, providerHub } from '@crawlfoundry/core/provider-settings'
import { refreshModels } from '@crawlfoundry/core/agent-model-catalog-service'
import { providerHttp } from '@crawlfoundry/core/providers'
import { mountedMailKey } from '../mail.ts'
import {
  agentMeter,
  connectStore,
  computerStore,
  maintenanceStore,
  pricing,
  runStore,
  schedulerStore,
  startStore,
  type ChannelOf,
} from './store.ts'
import { computerWorker } from './computer.ts'
import { knowledgePort } from './knowledge.ts'
import { configuredSandbox } from './sandbox.ts'
import type { RepositorySource } from '@crawlfoundry/core/repository-read'

export { agentMeter, computerStore, computerWorker, knowledgePort, runStore }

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
    subscription: computerOptions(process.env).subscription,
    channelOf: () =>
      hub.profile().ai.openrouter?.agentReady && db.serviceMode !== 'connect-cloud'
        ? db.serviceMode === 'cloud'
          ? 'cloud'
          : 'selfhost'
        : undefined,
    keyReady: () => !!hub.profile().ai.openrouter?.apiKey,
    refresh: hub.refresh,
    // A public list without a key or any customer data.
    catalog: () => refreshModels(db, providerHttp(undefined, 30_000)),
  })
}

export type AgentWorkerDeps = {
  sandbox?: AgentSandbox | undefined
  models: ModelGateway
  meter: AgentMeter
  knowledge: KnowledgePort
  // An unrelated market data supplier cannot authorize an agent.
  channelOf: ChannelOf
  // Runs bought through Connect. Simulated pairings only until it is released.
  connect?: ConnectAgents
  // Whether this process could open the saved key.
  keyReady?: () => boolean
  // Own computers may work with a subscription. A preview, off by default.
  subscription?: boolean
  clock?: () => number
  // refresh reloads the provider settings, so saved keys apply without a restart.
  refresh?: () => Promise<unknown>
  // Refreshes the model list. It answers without a request until a day passed.
  catalog?: () => Promise<unknown>
}

// The Crawl Foundry agent in the worker (CF_TASK=agent, part of dev:local).
//
// A periodic pass admits runs: open wakes first, then agents whose slot is
// due in the organization's time zone. Admission and the agent-v1 message
// share one transaction. Only the first claim can start a model call.
// Maintenance closes abandoned runs independently of pg-boss retries.
export async function agentWorker(
  db: Database,
  deps: AgentWorkerDeps,
  options: { slots?: number; every?: number; computers?: number } = {},
) {
  const clock = deps.clock ?? Date.now
  const prices = pricing(db, deps.channelOf, !!deps.connect)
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
        connect: deps.connect,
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
  // Presence only: no host name, no model and no key hint. The database clock
  // decides whether this service still counts as running.
  const instance = randomUUID()
  const beat = (stopping = false) =>
    db.process((tx) =>
      agents.beat(tx, {
        instance,
        slots,
        busy: Math.min(running.size, slots),
        keyReady: deps.keyReady?.() ?? true,
        stopping,
      }),
    )
  const connected = connectStore(db)
  const stopComputers = computerWorker(
    {
      store,
      mail: computerStore(db),
      knowledge: deps.knowledge,
      subscription: deps.subscription ?? false,
      clock,
    },
    options.computers,
  )
  let pass: Promise<void> | undefined
  let ticks = 0
  const tick = () => {
    pass ??= (async () => {
      if (ticks % 10 === 0) await db.process((tx) => agents.recoverRuns(tx, clock()))
      if (ticks % 3 === 0) await deps.refresh?.()
      // Work never depends on the heartbeat, only its display does.
      await beat().catch(logged('agents.beat_failed'))
      // An unsettled order never keeps other agents from starting.
      if (deps.connect)
        await reconcileConnect(connected, deps.connect).catch(logged('agents.reconcile_failed'))
      if (ticks % 120 === 0) await deps.catalog?.().catch(logged('agents.models_failed'))
      await startPass({
        store: startStore(db),
        own: false,
        models: (source) =>
          (source === 'connect' ? deps.connect?.models : deps.models)?.available() ?? [],
        eurPerUsd: () => deps.models.eurPerUsd?.() ?? null,
        clock,
      }).catch(logged('agents.schedule_failed'))
      if (running.size < slots)
        await schedulePass({
          store: scheduler,
          models: deps.models,
          connect: deps.connect,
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
  // A delivery can still be active while its worker is gone.
  let recovery: Promise<unknown> | undefined
  const pauses = setInterval(() => {
    recovery ??= db
      .process(agents.recoverPauses)
      .catch(logged('agents.pass_failed'))
      .finally(() => {
        recovery = undefined
      })
  }, 1000)
  const timer = setInterval(tick, options.every ?? 30_000)
  tick()
  return async () => {
    clearInterval(timer)
    clearInterval(pauses)
    await recovery
    shutdown.abort()
    await stopComputers()
    await db.queue.offWork(agentQueue)
    await pass
    await Promise.all(running)
    await beat(true).catch(logged('agents.beat_failed'))
  }
}
