import { priceRefresh } from '@crawlfoundry/core/agent-model-catalog-service'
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
import { catalogClient, type CatalogChannel } from '@crawlfoundry/core/agent-catalog'
import { agentLink } from '@crawlfoundry/core/connect-installation'
import { startPass } from '@crawlfoundry/core/agent-starts'
import { agentQueue, agents, fetchAgentRun, type Database } from '@crawlfoundry/database'
import { logged, workJobs } from '../job.ts'
import { computerOptions } from '@crawlfoundry/core/computers'
import { agentKeyMode, providerHub } from '@crawlfoundry/core/provider-settings'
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
import { chatWorker } from './chat.ts'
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

export async function installationAgent(
  db: Database,
  key: Buffer,
  source?: RepositorySource,
  catalog = catalogClient(),
) {
  const hub = agentProfile(db, key)
  const link = async (grant?: string) =>
    agentKeyMode() === 'isolated' ? undefined : agentLink(db, key, grant)
  let connect: ConnectAgents | undefined
  const refresh = async () => {
    await hub.refresh()
    connect = await link().catch(() => undefined)
  }
  await refresh()
  return agentWorker(db, {
    catalog,
    chatProfile: hub.profile,
    chatKey: key,
    sandbox: configuredSandbox(db, source),
    models: platformGateway(hub.profile, undefined, priceRefresh(db.process)),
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
    get connect() {
      return connect
    },
    link,
    refresh,
  })
}

export type AgentWorkerDeps = {
  chatKey?: Buffer
  chatProfile?: ReturnType<typeof agentProfile>['profile']
  catalog?: CatalogChannel
  sandbox?: AgentSandbox | undefined
  models: ModelGateway
  meter: AgentMeter
  knowledge: KnowledgePort
  // An unrelated market data supplier cannot authorize an agent.
  channelOf: ChannelOf
  connect?: ConnectAgents | undefined
  link?: (grant?: string) => Promise<ConnectAgents | undefined>
  // Whether this process could open the saved key.
  keyReady?: () => boolean
  // Own computers may work with a subscription. A preview, off by default.
  subscription?: boolean
  clock?: () => number
  // refresh reloads the provider settings, so saved keys apply without a restart.
  refresh?: () => Promise<unknown>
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
  const prices = () => pricing(db, deps.channelOf, !!deps.connect)
  const store = runStore(db, deps.catalog)
  const scheduler = schedulerStore(db, (site) => prices().price(site))
  const maintenance = maintenanceStore(db)
  const slots = options.slots ?? Number(process.env.CF_AGENT_SLOTS ?? 2)
  if (!Number.isSafeInteger(slots) || slots < 1 || slots > 8)
    throw new Error('Invalid agent concurrency')
  const running = new Set<Promise<unknown>>()
  const shutdown = new AbortController()
  const handle = async (entry: { id: string; data: unknown; signal: AbortSignal }) => {
    const message = AgentRunMessage.parse(entry.data)
    if (entry.id !== message.runId) throw new Error('Unexpected agent delivery identity')
    await runAgent(message.runId, {
      sandbox: deps.sandbox,
      shutdown: AbortSignal.any([shutdown.signal, entry.signal]),
      store,
      models: deps.models,
      meter: deps.meter,
      connect: deps.connect,
      knowledge: deps.knowledge,
      channel: prices().channel,
      clock,
    })
  }
  const admit = () =>
    schedulePass({
      store: scheduler,
      models: deps.models,
      connect: deps.connect,
      knowledgeVersion: deps.knowledge.version,
      clock,
    }).catch(logged('agents.schedule_failed'))
  // A full worker must check new wakes before refilling from an old backlog.
  let due = false
  let polling: Promise<void> | undefined
  const fill = async () => {
    while (!shutdown.signal.aborted) {
      if (due) {
        due = false
        await admit()
        continue
      }
      if (running.size >= slots) return
      const delivery = await db.process(async (tx) => {
        const job = await fetchAgentRun(tx, db.queue, slots)
        // Roll back an in-flight fetch without consuming a retry on shutdown.
        shutdown.signal.throwIfAborted()
        return job
      })
      if (!delivery) return
      if (shutdown.signal.aborted) {
        await db.queue.fail(agentQueue, delivery)
        return
      }
      const work = workJobs(db, agentQueue, { delivery }, handle)
        .catch(logged('agents.pass_failed'))
        .finally(() => running.delete(work))
      running.add(work)
    }
  }
  const poll = () => {
    polling ??= fill()
      .catch((error: unknown) => {
        if (!shutdown.signal.aborted || error !== shutdown.signal.reason)
          logged('agents.pass_failed')(error)
      })
      .finally(() => {
        polling = undefined
      })
  }
  const stopChat = await chatWorker(db, shutdown.signal, deps.chatProfile, deps.chatKey)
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
        link: deps.connect?.grantId ?? null,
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
      if (deps.connect || deps.link)
        await reconcileConnect(connected, deps.connect, deps.link).catch(
          logged('agents.reconcile_failed'),
        )
      await startPass({
        store: startStore(db),
        connect: deps.connect,
        own: false,
        models: (source) =>
          (source === 'connect' ? deps.connect?.models : deps.models)?.available() ?? [],
        eurPerUsd: () => deps.models.eurPerUsd?.() ?? null,
        clock,
      }).catch(logged('agents.schedule_failed'))
      due = true
      poll()
      await polling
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
  const deliveries = setInterval(poll, 2000)
  tick()
  return async () => {
    clearInterval(timer)
    clearInterval(deliveries)
    clearInterval(pauses)
    shutdown.abort()
    await recovery
    await stopChat()
    await stopComputers()
    await polling
    await pass
    await Promise.all(running)
    await beat(true).catch(logged('agents.beat_failed'))
  }
}
