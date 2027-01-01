import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { ComputerOrder } from '@crawlfoundry/contracts/computer'
import { catalogTools, fileSpecs, type CatalogChannel } from '@crawlfoundry/core/agent-catalog'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  StaleLease,
  type AgentMeter,
  type Channel,
  type ConnectRunStore,
  type MaintenanceStore,
  type RunPrice,
  type RunStore,
  type SchedulerStore,
} from '@crawlfoundry/core/agent-loop'
import { decideStart, type StartStore } from '@crawlfoundry/core/agent-starts'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import {
  agentModels,
  agents,
  company,
  computers,
  type Database,
  type Tx,
  enqueueAgentRun,
  StorageError,
} from '@crawlfoundry/database'
import type { ComputerStore } from '@crawlfoundry/core/agent-computer'

const knownQueries = new Set<string>(capabilities.capabilities.map(({ id }) => id))

// The database side of the Crawl Foundry agent in the worker. Every lease
// write runs in its own transaction. A refused generation (42501) becomes
// StaleLease, so the loop stops without another write.
async function leased<T>(work: () => Promise<T>) {
  try {
    return await work()
  } catch (error) {
    if (error instanceof StorageError && error.code === 'forbidden') throw new StaleLease()
    throw error
  }
}

export function agentMeter(db: Database): AgentMeter {
  return {
    reserve: (call) => leased(() => db.process((tx) => agents.reserveCall(tx, call))),
    record: (lease, ref, receipt) =>
      leased(() => db.process((tx) => agents.recordReceipt(tx, lease, ref, receipt))),
    settle: installationMeter(db).settle,
  }
}

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  !!raw && typeof raw === 'object' && !Array.isArray(raw)
// What the model asks for. The server refuses unknown queries and wrong fields.
function asked(tool: string, raw: unknown) {
  const given = isRecord(raw) ? raw : {}
  if (tool === catalogTools.describe) return { capability: 'catalog', input: { ids: [], ...given } }
  const { id, input = {}, ...rest } = given
  const fields = isRecord(input) ? input : { input }
  return { capability: typeof id === 'string' ? id : '', input: { ...rest, ...fields } }
}
function catalogReads(db: Database, send: CatalogChannel): NonNullable<RunStore['catalog']> {
  return async (lease, project, filesOnly) => {
    const token = randomBytes(32).toString('hex')
    const proof = { ...lease, token }
    const hash = createHash('sha256').update(token).digest('hex')
    const bound = await leased(() => db.process((tx) => agents.bindAgentProof(tx, lease, hash)))
    if (!bound) return []
    const request: CatalogChannel = async (message) => {
      try {
        return await send(message)
      } catch {
        return { ok: false, error: 'unavailable' }
      }
    }
    const files =
      project &&
      (await request({
        proof,
        project,
        callId: randomUUID(),
        capability: 'project',
        input: {},
      }))
    const available = files?.ok && files.data === true ? fileSpecs : []
    if (filesOnly && files && !files.ok && files.error === 'unavailable') return null
    const offer = filesOnly
      ? { ok: true as const, data: [] }
      : await request({ proof, callId: randomUUID(), capability: 'catalog', input: {} })
    if (!offer.ok && !available.length) return offer.error === 'unavailable' ? null : []
    const tools = ComputerOrder.shape.tools.safeParse(offer.ok ? offer.data : [])
    const reads = tools.data?.filter(
      (t) => t.name === catalogTools.query || t.name === catalogTools.describe,
    )
    return [...(reads ?? []), ...available].map((spec) => ({
      ...spec,
      effect: spec.name === 'propose_change' ? 'platform' : 'read',
      untrusted: true,
      async run(_ctx, raw) {
        const callId = randomUUID()
        const started = performance.now()
        const file = spec.name === 'read_files' || spec.name === 'propose_change'
        const { capability, input } = file
          ? { capability: spec.name, input: isRecord(raw) ? raw : { invalid: true } }
          : asked(spec.name, raw)
        const answer = await request({ proof, callId, capability, input, ...(file && { project }) })
        const trace = {
          // Free text of the model stays out of the event.
          capability: capability === 'catalog' || knownQueries.has(capability) ? capability : spec.name,
          generation: lease.generation,
          callId,
          milliseconds: Math.round(performance.now() - started),
          outcome: answer.ok ? 'ok' : answer.error,
        }
        if (
          answer.ok &&
          spec.name === 'propose_change' &&
          isRecord(raw) &&
          typeof raw.summary === 'string'
        )
          return { ...answer, trace, finish: raw.summary }
        return { ...answer, trace }
      },
    }))
  }
}

export function runStore(db: Database, catalog?: CatalogChannel): RunStore {
  // A tool can write a brief, a step and a wake under the same run lock.
  const current = new AsyncLocalStorage<Tx>()
  const write: Database['process'] = (work) => {
    const tx = current.getStore()
    return tx ? work(tx) : db.process(work)
  }
  return {
    ...(catalog && { catalog: catalogReads(db, catalog) }),
    atomicTool: (work) => leased(() => db.process((tx) => current.run(tx, work))),
    claim: (runId, at) => db.process((tx) => agents.claimRun(tx, runId, at)),
    hold: (lease) => leased(() => db.process((tx) => agents.holdRun(tx, lease))),
    openRemote: (lease) => leased(() => db.process((tx) => agents.openConnectRun(tx, lease))),
    receipt: (lease, receipt) =>
      leased(() => db.process((tx) => agents.recordConnectReceipt(tx, lease, receipt))),
    pauseDeadline: (lease) => leased(() => db.process((tx) => agents.pauseDeadline(tx, lease))),
    authorizeClose: (lease, ref) =>
      leased(() => db.process((tx) => agents.authorizeClose(tx, lease, ref))),
    renew: (lease, at) => leased(() => db.process((tx) => agents.renewRun(tx, lease, at))),
    event: (lease, kind, detail, at) =>
      leased(() => db.process((tx) => agents.runEvent(tx, lease, kind, detail, at))),
    agenda: (lease) => leased(() => db.process((tx) => agents.agenda(tx, lease))),
    models: (workspaceId) => db.process((tx) => agentModels.runSource(tx, workspaceId, null)),
    evidence: (lease, kind, query) =>
      leased(() =>
        db.process((tx) =>
          agents.evidence(tx, lease, kind, {
            ...(query.url && { url: query.url }),
            ...(query.query && { search: query.query }),
            limit: query.limit,
          }),
        ),
      ),
    company: async (lease) => ({
      state: await leased(() => db.process((tx) => company.run(tx, lease))),
      notes: (query, offset) =>
        leased(() => db.process((tx) => company.notes(tx, lease, query, offset))),
      note: (id, part) => leased(() => db.process((tx) => company.note(tx, lease, id, part))),
      pages: (query, limit) => leased(() => db.process((tx) => company.pages(tx, lease, query, limit))),
      propose: (id, body) =>
        leased(() => write((tx) => company.propose(tx, lease, id, body, Date.now()))),
    }),
    createTask: (lease, input, at) =>
      leased(() => write((tx) => agents.createTask(tx, lease, input, at))),
    brief: (lease, task, reason, body, expected, at) =>
      leased(() => write((tx) => agents.writeBrief(tx, lease, task, reason, body, expected, at))),
    step: (lease, task, step, at) =>
      leased(() => write((tx) => agents.writeStep(tx, lease, task, step, at))),
    closeStep: (lease, step, at) =>
      leased(() => db.process((tx) => agents.writeClosingStep(tx, lease, step, at))),
    wake: (lease, task, target, reason, note, at) =>
      leased(() => write((tx) => agents.wakeAgent(tx, lease, task, target, reason, note, at))),
    propose: (lease, task, proposal, summary, instruction, at) =>
      leased(() => write((tx) => agents.propose(tx, lease, task, proposal, summary, instruction, at))),
    settle: (lease, outcome, at) =>
      leased(() => db.process((tx) => agents.settleRun(tx, lease, outcome, at))),
  }
}

// The mailbox between the agent service and the own computers.
export function computerStore(db: Database): ComputerStore {
  return {
    admit: (versions, at) => db.process((tx) => computers.admit(tx, versions, at)),
    offer: (lease, order) => leased(() => db.process((tx) => computers.offer(tx, lease, order))),
    poll: (lease, at) => leased(() => db.process((tx) => computers.poll(tx, lease, at))),
    answer: (lease, callId, reply) =>
      leased(() => db.process((tx) => computers.answer(tx, lease, callId, reply))),
    sweep: (at) => db.process((tx) => computers.sweep(tx, at)),
  }
}

// The worker must have opened the right account. Missing is never a payer.
export type ChannelOf = (scope: { org: string; site: string; customer: string }) => Channel | undefined
export type Pricing = {
  price: (workspaceId: WorkspaceId) => Promise<RunPrice | null>
  channel: (workspaceId: WorkspaceId) => Promise<Channel | undefined>
}
export function pricing(db: Database, channelOf: ChannelOf, connect = false): Pricing {
  const read = async (workspaceId: WorkspaceId) => {
    if (db.serviceMode === 'connect-cloud') return null
    const price = await db.process((tx) => agents.agentPrice(tx, workspaceId))
    if (!price?.priceVersion || price.workspaceId !== workspaceId) return null
    // Never fall back to a key when the operator chose Connect.
    if (price.connect)
      return connect
        ? { billed: true as const, priceVersion: price.priceVersion, channel: 'connect' as const }
        : null
    const expected = db.serviceMode === 'cloud' ? 'cloud' : 'selfhost'
    const channel = channelOf({
      org: price.organizationId,
      site: workspaceId,
      customer: price.customerId,
    })
    if (
      channel !== expected ||
      (channel === 'cloud') !== !!(price.cloud || price.sale) ||
      (db.serviceMode === 'connect-local') !== !!price.connectMode ||
      (price.direct && (price.cloud || price.sale))
    )
      return null
    return {
      billed: true as const,
      priceVersion: price.priceVersion,
      channel,
      ...(price.direct && { direct: true as const }),
      ...(price.cloud && { instruction: true as const }),
    }
  }
  return {
    price: read,
    channel: async (workspaceId) => (await read(workspaceId))?.channel,
  }
}

class PriceChanged extends Error {}
export function schedulerStore(db: Database, price: Pricing['price']): SchedulerStore {
  return {
    openWakes: (limit) => db.process((tx) => agents.openWakes(tx, limit)),
    schedule: () => db.process((tx) => agents.schedule(tx)),
    price,
    models: (workspaceId, wakeId) => db.process((tx) => agentModels.runDesk(tx, workspaceId, wakeId)),
    admit: (admission, proof) =>
      db
        .process(async (tx) => {
          const outcome = await agents.admitRun(tx, admission)
          if (outcome !== 'admitted') return outcome
          // Blocked, repriced or deselected since the choice. The next pass picks again.
          if (proof && !(await agentModels.keepPrice(tx, admission.runId, proof)))
            throw new PriceChanged()
          await enqueueAgentRun(tx, db.queue, admission.runId)
          return outcome
        })
        .catch((error: unknown) => {
          if (error instanceof PriceChanged) return 'conflict'
          throw error
        }),
    refuse: (wake, outcome, at, reason) =>
      db.process((tx) => agents.refuseStart(tx, wake, outcome, at, reason)),
  }
}

export function startStore(db: Database): StartStore {
  return {
    planned: (own) => db.process((tx) => agents.plannedAgents(tx, own)),
    start: (due, at, choose) => db.process((tx) => decideStart(tx, due, at, choose)),
  }
}

export function connectStore(db: Database): ConnectRunStore {
  return {
    held: (limit) => db.process((tx) => agents.heldConnectRuns(tx, limit)),
    recover: (runId, receipt) => db.process((tx) => agents.recoverConnectRun(tx, runId, receipt)),
  }
}

export function maintenanceStore(db: Database): MaintenanceStore {
  return {
    restoreDeferred: (at) => db.process((tx) => agents.restoreDeferred(tx, at)),
    maintain: (at) => db.process((tx) => agents.maintain(tx, at)),
  }
}
