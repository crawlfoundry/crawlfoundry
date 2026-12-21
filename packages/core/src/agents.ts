import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  type Agent,
  AgentEnvironment,
  AgentId,
  AgentResult,
  AgentsView,
  ConfigureAgent,
  RemoveAgent,
  SetEnvironment,
  SetSiteCap,
  SiteCap,
  type InstallationChannel,
} from '@crawlfoundry/contracts/agents'
import { agents, organizations, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { lastStart, nextStart } from './agent-schedule.ts'
import { moduleCommand } from './modules.ts'
import { platformAvailability } from './providers/agent-models.ts'
import type { AiProfile, ProviderHub } from './provider-settings.ts'

// Agents of an organization (ADR 0012, decisions 11 to 14). Only a signed-in
// session manages agents. SQL checks the role again on every call. API keys,
// MCP and agents never reach these commands.

// Next planned start of an active agent in the time zone of its organization.
// The worker runs the latest slot that has no run yet on its next tick, so such
// an agent starts now. Slots follow agent-schedule.ts, the worker's own plan.
export function nextStartAt(
  agent: Pick<Agent, 'pace' | 'state'>,
  lastRunAt: number | null,
  now: number,
  timeZone: string,
): number | null {
  if (agent.state !== 'active') return null
  const slot = lastStart(agent.pace, now, timeZone)
  if (slot !== null && (lastRunAt === null || lastRunAt < slot)) return now
  return nextStart(agent.pace, agent.state, now, timeZone)
}

// A cadence is not a promise to start an external or manually funded job.
export function scheduledStart(
  team: agents.AgentRecords,
  agent: agents.AgentRecords['agents'][number],
  now: number,
) {
  return team.automaticStarts ? nextStartAt(agent, agent.lastRunAt, now, team.timeZone) : null
}

function session(actor: Principal) {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  return actor
}
// The organization view the browser holds must still be current.
async function team(tx: Tx, actor: Principal, raw: OrganizationId) {
  const id = OrganizationId.parse(raw)
  const org = await organizations.info(tx, id)
  if (!org) throw new Fault('not_found')
  if (org.accessRevision !== session(actor).expectedAccess) throw new Fault('forbidden')
  return id
}

export function agentRows(
  records: agents.AgentRecords,
  now: number,
  channel: InstallationChannel,
  entry?: AiProfile,
): AgentsView {
  return AgentsView.parse({
    organizationId: records.organizationId,
    channel,
    canManage: records.canManage,
    environment: records.environment,
    agents: records.agents.map((a) => ({
      ...a,
      nextStartAt: scheduledStart(records, a, now),
    })),
    models: platformAvailability(records.environment.kind === 'crawlfoundry' ? entry : undefined),
  })
}

export async function agentsView(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  hub: Pick<ProviderHub, 'refresh' | 'profile'>,
) {
  session(actor)
  const mode = db.serviceMode ?? 'selfhost'
  const channel = mode === 'connect-local' || mode === 'connect-cloud' ? 'connect' : mode
  await hub.refresh()
  const entry = hub.profile().ai.openrouter
  return db.read(actor, async (tx) => {
    const org = await team(tx, actor, id)
    const records = await agents.overview(tx, org)
    const ready = entry?.agentReady && (await agents.modelsReady(tx, org, entry.grantId, entry.version))
    return agentRows(records, Date.now(), channel, ready ? entry : undefined)
  })
}

export { AgentResult }
function settled(change: agents.AgentChange): AgentResult {
  if (change.status === 'conflict' || change.status === 'strategist_exists') throw new Fault('conflict')
  if (change.status === 'not_found') throw new Fault('not_found')
  if (change.status === 'invalid') throw new Fault('invalid_request')
  return AgentResult.parse(change)
}

export function configureAgent(db: Database, actor: Principal, id: OrganizationId, raw: ConfigureAgent) {
  session(actor)
  const input = ConfigureAgent.parse(raw)
  return db.write(actor, async (tx) =>
    settled(await agents.configureAgent(tx, await team(tx, actor, id), input)),
  )
}

// Pause or resume keeps every other setting of the current revision.
export const AgentState = z.strictObject({
  state: z.enum(['active', 'paused']),
  revision: z.int().positive(),
})
export type AgentState = z.infer<typeof AgentState>
export function setAgentState(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  agentId: AgentId,
  raw: AgentState,
) {
  session(actor)
  const input = AgentState.parse(raw)
  const target = AgentId.parse(agentId)
  return db.write(actor, async (tx) => {
    const org = await team(tx, actor, id)
    const agent = (await agents.overview(tx, org)).agents.find((a) => a.agentId === target)
    if (!agent) throw new Fault('not_found')
    if (agent.revision !== input.revision) throw new Fault('conflict')
    return settled(
      await agents.configureAgent(tx, org, {
        agentId: agent.agentId,
        type: agent.type,
        workspaceId: agent.workspaceId,
        name: agent.name,
        instructions: agent.instructions,
        workTypes: agent.workTypes,
        pace: agent.pace,
        state: input.state,
        budgetCents: agent.budgetCents,
        model: agent.model,
        revision: agent.revision,
      }),
    )
  })
}

export function removeAgent(
  db: Database,
  actor: Principal,
  id: OrganizationId,
  agentId: AgentId,
  raw: RemoveAgent,
) {
  session(actor)
  const input = RemoveAgent.parse(raw)
  return db.write(actor, async (tx) =>
    settled(
      await agents.removeAgent(tx, await team(tx, actor, id), AgentId.parse(agentId), input.revision),
    ),
  )
}

export function setEnvironment(db: Database, actor: Principal, id: OrganizationId, raw: SetEnvironment) {
  session(actor)
  const input = SetEnvironment.parse(raw)
  return db.write(actor, async (tx) => {
    const result = await agents.setEnvironment(tx, await team(tx, actor, id), input.kind, input.revision)
    if (result.status === 'invalid') throw new Fault('invalid_request')
    if (result.status === 'conflict') throw new Fault('conflict')
    return AgentEnvironment.parse(result.environment)
  })
}

// Monthly cap of one website. Null removes the cap.
export function setSiteCap(db: Database, actor: Principal, site: WorkspaceId, raw: SetSiteCap) {
  const input = SetSiteCap.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const result = await agents.setSiteCap(tx, s, input.monthlyCents)
    if (result.status === 'invalid') throw new Fault('invalid_request')
    return SiteCap.parse(result.cap)
  })
}
