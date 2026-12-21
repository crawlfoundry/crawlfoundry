import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  StaleLease,
  type AgentMeter,
  type Channel,
  type MaintenanceStore,
  type RunPrice,
  type RunStore,
  type SchedulerStore,
} from '@crawlfoundry/core/agent-loop'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import { agents, enqueueAgentRun, StorageError, type Database } from '@crawlfoundry/database'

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

export function runStore(db: Database): RunStore {
  return {
    claim: (runId, at) => db.process((tx) => agents.claimRun(tx, runId, at)),
    hold: (lease) => leased(() => db.process((tx) => agents.holdRun(tx, lease))),
    renew: (lease, at) => leased(() => db.process((tx) => agents.renewRun(tx, lease, at))),
    event: (lease, kind, detail, at) =>
      leased(() => db.process((tx) => agents.runEvent(tx, lease, kind, detail, at))),
    agenda: (lease) => leased(() => db.process((tx) => agents.agenda(tx, lease))),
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
    createTask: (lease, input, at) =>
      leased(() => db.process((tx) => agents.createTask(tx, lease, input, at))),
    brief: (lease, task, reason, body, expected, at) =>
      leased(() => db.process((tx) => agents.writeBrief(tx, lease, task, reason, body, expected, at))),
    step: (lease, task, step, at) =>
      leased(() => db.process((tx) => agents.writeStep(tx, lease, task, step, at))),
    wake: (lease, task, target, reason, note, at) =>
      leased(() => db.process((tx) => agents.wakeAgent(tx, lease, task, target, reason, note, at))),
    propose: (lease, task, proposal, summary, instruction, at) =>
      leased(() =>
        db.process((tx) => agents.propose(tx, lease, task, proposal, summary, instruction, at)),
      ),
    settle: (lease, outcome, at) =>
      leased(() => db.process((tx) => agents.settleRun(tx, lease, outcome, at))),
  }
}

// The worker must have opened the right account. Missing is never a payer.
export type ChannelOf = (scope: { org: string; site: string; customer: string }) => Channel | undefined
export type Pricing = {
  price: (workspaceId: WorkspaceId) => Promise<RunPrice | null>
  channel: (workspaceId: WorkspaceId) => Promise<Channel | undefined>
}
export function pricing(db: Database, channelOf: ChannelOf): Pricing {
  const read = async (workspaceId: WorkspaceId) => {
    if (db.serviceMode !== 'selfhost' && db.serviceMode !== 'cloud') return null
    const price = await db.process((tx) => agents.agentPrice(tx, workspaceId))
    if (!price?.priceVersion || price.workspaceId !== workspaceId) return null
    const channel = channelOf({
      org: price.organizationId,
      site: workspaceId,
      customer: price.customerId,
    })
    if (
      channel !== db.serviceMode ||
      (channel === 'cloud') !== !!price.cloud ||
      (price.direct && price.cloud)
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

export function schedulerStore(db: Database, price: Pricing['price']): SchedulerStore {
  return {
    openWakes: (limit) => db.process((tx) => agents.openWakes(tx, limit)),
    schedule: () => db.process((tx) => agents.schedule(tx)),
    price,
    admit: (admission) =>
      db.process(async (tx) => {
        const outcome = await agents.admitRun(tx, admission)
        if (outcome === 'admitted') await enqueueAgentRun(tx, db.queue, admission.runId)
        return outcome
      }),
  }
}

export function maintenanceStore(db: Database): MaintenanceStore {
  return {
    restoreDeferred: (at) => db.process((tx) => agents.restoreDeferred(tx, at)),
    measureDue: (at, limit) => db.process((tx) => agents.measureDue(tx, at, limit)),
    measureSearch: (workspaceId, pages, from, to) =>
      db.process((tx) => agents.measureSearch(tx, workspaceId, pages, from, to)),
    completeMeasurement: (workspaceId, task, outcome, at) =>
      db.process((tx) => agents.completeMeasurement(tx, workspaceId, task, outcome, at)),
    maintain: (at) => db.process((tx) => agents.maintain(tx, at)),
  }
}
