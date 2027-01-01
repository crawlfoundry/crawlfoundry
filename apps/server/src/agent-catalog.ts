import { createHash } from 'node:crypto'
import { addresses, Fault } from '@crawlfoundry/core'
import {
  CatalogRequest,
  listenCatalog,
  type CatalogChannel,
  type ChatChannel,
} from '@crawlfoundry/core/agent-catalog'
import { capabilities } from '@crawlfoundry/core/capabilities'
import {
  authorizeRun,
  execute,
  executeChat,
  type RunCaller,
} from '@crawlfoundry/core/capabilities/execute'
import { ownForm, ownForms, ownTools } from '@crawlfoundry/core/capabilities/own'
import { runProject } from '@crawlfoundry/core/repository-change'
import { logError, type LogFields } from '@crawlfoundry/core/log'
import { errorRules } from '@crawlfoundry/contracts/errors'
import { agents, StorageError, type Database } from '@crawlfoundry/database'
import { knowledge } from './seo-knowledge.ts'
import { codeFor, logFailure } from './transport.ts'

// Discovery also requires a concrete read. Every eligible type has one of these.
export async function openRun(
  db: Database,
  origin: string,
  proof: CatalogRequest['proof'],
): Promise<RunCaller> {
  const { token, runId, generation } = proof
  const hash = createHash('sha256').update(token).digest('hex')
  for (const capability of ['audit.run', 'actions.task']) {
    const actor = {
      kind: 'own_agent',
      runId,
      generation,
      proof: hash,
      capability,
      area: 'any',
      right: 'read',
    } as const
    const scope = await db.read(actor, agents.ownCatalog).catch((error: unknown) => {
      if (!(error instanceof StorageError && error.code === 'unauthorized')) throw error
      return undefined
    })
    if (!scope) continue
    const { site: id, domain, org, organization_slug, site_slug, areas } = scope
    const path = addresses.appPaths.workspace(organization_slug, site_slug)
    return {
      actor,
      scope,
      db,
      knowledge,
      origin,
      organizationPath: addresses.appPaths.organization(organization_slug),
      channel: 'own_agent',
      sites: [{ id, domain, path }],
      connection: {
        organizationId: org,
        sites: [{ id, domain }],
        rights: Object.fromEntries(areas.map((area) => [area, ['read']])),
      },
    }
  }
  throw new Fault('forbidden')
}

function budget() {
  const keys = new Map<string, { until: number; count: number }>()
  return (key: string, limit: number, window: number) => {
    const now = Date.now()
    const prior = keys.get(key)
    if (prior && prior.until > now) {
      if (prior.count >= limit) throw new Fault('rate_limited')
      prior.count++
      return
    }
    for (const [id, entry] of keys) if (entry.until <= now) keys.delete(id)
    keys.set(key, { count: 1, until: now + window })
  }
}

// Runs ask for eight reads at once. Most of the connections stay with the pages of the app, even
// when the agent process asks without end or with proofs that do not hold.
function turns(free: number) {
  const waiting: (() => void)[] = []
  return async <T>(work: () => Promise<T>) => {
    if (free) free--
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else free++
    }
  }
}

const byId = new Map(capabilities.capabilities.map((entry) => [entry.id, entry]))
async function answer(caller: RunCaller, capability: string, input: Record<string, unknown>) {
  if (capability === 'catalog') {
    const { type, areas } = caller.scope
    const data = 'ids' in input ? ownForms(type, areas, input) : ownTools(type, areas)
    await authorizeRun(caller)
    return data
  }
  const entry = byId.get(capability)
  if (!entry) throw new Fault('forbidden')
  const { site, ...raw } = input
  try {
    return await execute(caller, entry, { site }, raw)
  } catch (error) {
    if (codeFor(error) !== 'invalid_request') throw error
    throw new WrongInput(error instanceof Fault ? error.details : {}, ownForm(entry))
  }
}
// Only behind the check of the run, so it names no query the run may not read.
class WrongInput extends Fault {
  readonly query: object
  constructor(details: Fault['details'], query: object) {
    super('invalid_request', details)
    this.query = query
  }
}

// The worker supplies no authority. A defect is logged under the call ID of the run event.
export function agentCatalog(db: Database, origin: string): CatalogChannel {
  const spend = budget()
  const turn = turns(4)
  return async (message, signal) => {
    let call: LogFields = {}
    try {
      const parsed = CatalogRequest.safeParse(message)
      if (!parsed.success) throw new Fault('forbidden')
      const { proof, callId, capability, input, project } = parsed.data
      call = { requestId: callId, tool: byId.has(capability) ? capability : 'catalog' }
      const data = await turn(async () => {
        if (signal?.aborted) throw new Fault('rate_limited')
        const count = (agent: string) => {
          spend('run:' + proof.runId, 241, 600000)
          spend('agent:' + agent, 300, 60000)
        }
        if (project) {
          const { token, ...lease } = proof
          const hash = createHash('sha256').update(token).digest('hex')
          return runProject(db, { ...project, ...lease, proof: hash }, capability, input, count, signal)
        }
        const caller = await openRun(db, origin, proof)
        count(caller.scope.agent_id)
        return answer(caller, capability, input)
      })
      return { ok: true, data }
    } catch (error) {
      const found = codeFor(error)
      const code = found === 'unauthorized' ? 'forbidden' : found
      logFailure('tool', error, { ...call, status: errorRules[code].status, code })
      if (!(error instanceof Fault && code === 'invalid_request')) return { ok: false, error: code }
      const query = error instanceof WrongInput ? error.query : undefined
      return { ok: false, error: code, help: { fields: error.details.fields, ...(query && { query }) } }
    }
  }
}

export function chatCatalog(db: Database, origin: string): ChatChannel {
  const turn = turns(4)
  const spend = budget()
  return async ({ chat, capability, input }, signal) => {
    try {
      const entry = byId.get(capability)
      if (!entry || signal?.aborted) throw new Fault('forbidden')
      spend(chat.turnId, 32, 90_000)
      const data = await turn(() => executeChat(db, knowledge, origin, chat, entry, input))
      return { ok: true, data }
    } catch (error) {
      return { ok: false, error: codeFor(error) }
    }
  }
}

// Agents also work without these reads, so a socket that does not open never stops the app.
export const serveCatalog = (db: Database, origin: string, endpoint?: string) =>
  listenCatalog(agentCatalog(db, origin), endpoint, chatCatalog(db, origin)).catch((error: unknown) => {
    logError('agent_catalog.unavailable', error)
    return undefined
  })
