import { readiness, cap, pause, settings } from './agent-controls.ts'
import { randomUUID } from 'node:crypto'
import {
  AddAgentInput,
  AgentDetails,
  AgentOnly,
  AgentSaved,
  ChangeAgentInput,
  ModelList,
  sample,
  Starts,
  StartsInput,
  Team,
  TeamInput,
  TeamRuns,
  TeamRunsInput,
  type TeamAgent,
} from '@crawlfoundry/contracts/agent/actions'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted } from '@crawlfoundry/contracts/agent/items'
import {
  AgentId,
  agentLimits,
  runMaximumCents,
  type Agent,
  type AgentSchedule,
} from '@crawlfoundry/contracts/agents'
import { Fault } from '../index.ts'
import { catalogAge } from '../agent-model-catalog.ts'
import { agentTeam, configureAgent, programReadiness, teamModelList } from '../agents.ts'
import { findAgentRuns } from '../task-work.ts'
import { wrong } from './execute.ts'
import { toTrash } from './items.ts'
import { ordered, slice } from './paging.ts'
import { capability, tool, type Call } from './registry.ts'
import { euro, runOf, time } from './task-rows.ts'
import { domainOf, websiteOf } from './websites.ts'

// The agent team of the organization, as far as it works for the websites of the
// connection. A Cloud balance needs confirmation by a person in the app.

type Organization = Call<'organization'>
async function readTeam({ db, actor, connection, as }: Organization) {
  const team = await agentTeam(db, actor, connection.organizationId)
  return { ...team, costs: team.costs && !!as('actions', 'buy') }
}
type Row = Agent & { monthUsedCents?: number | null; lastRunAt?: number | null }
function agentOf(call: Organization, agent: Row, costs: boolean, schedule?: AgentSchedule): TeamAgent {
  const next = (schedule?.starts ?? []).flatMap(({ agentId, nextStartAt }) =>
    agentId === agent.agentId && nextStartAt ? [nextStartAt] : [],
  )
  return {
    id: agent.agentId,
    type: agent.type,
    name: agent.name,
    website: domainOf(call, agent.workspaceId),
    state: agent.state,
    pausedBy: agent.pausedBy,
    budgetPauseUntil: time(agent.budgetPauseUntil),
    pace: agent.pace,
    budget: euro(costs ? agent.budgetCents : null),
    used: euro(costs ? agent.monthUsedCents : null),
    model: agent.model.policy === 'fixed' ? agent.model.fixedModel.model : 'auto',
    lastRunAt: time(agent.lastRunAt),
    nextStartAt: schedule?.active && next.length ? instant(Math.min(...next)) : null,
  }
}
const costs = (visible: boolean, fields: string[]) =>
  visible ? [] : [{ fields, reason: 'no_right' as const }]

const list = capability({
  id: 'actions.agents',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Agententeam', en: 'Agent team' },
  text: {
    de: 'Zahler und Bereitschaft der Verbindung sowie Agenten mit Pausengrund, Ende der Budgetpause, Tempo, Monatsgrenze und nächstem Start.',
    en: 'Payer and readiness for this connection, agents with pause reason, budget reset time, pace, monthly limit and next start.',
  },
  input: TeamInput,
  output: Team,
  untrusted: ['items.name', 'items.model'],
  rest: { method: 'GET', path: '/agents' },
  example: { state: 'active' },
  async run(call, { website, state }) {
    const { agents, schedule, costs: visible } = await readTeam(call)
    const site = website && websiteOf(call, website).id
    const { payer, ready, reason } = await programReadiness(
      call.db,
      call.actor,
      call.connection.organizationId,
    )
    const found = agents.filter(
      (agent) =>
        agent.state !== 'removed' &&
        (!state || agent.state === state) &&
        (!site || (agent.workspaceId ?? site) === site),
    )
    const { items, ...rest } = slice(call.page, found)
    return {
      ...rest,
      data: {
        payer,
        ready,
        reason,
        items: items.map((agent) => agentOf(call, agent, visible, schedule)),
      },
      source: 'entered',
      missing: costs(visible, ['budget', 'used']),
    }
  },
})
async function agentRuns(
  { db, actor, as }: Organization,
  sites: Organization['connection']['sites'],
  query: Parameters<typeof findAgentRuns>[3] & { limit: number },
) {
  const payer = !!as('actions', 'buy')
  const found = []
  for (const { id, domain } of sites) {
    const { items } = await findAgentRuns(db, actor, id, query)
    found.push(...items.map((run) => ({ website: domain, at: run.createdAt, run: runOf(run, payer) })))
  }
  return found.sort((a, b) => b.at - a.at || (a.run.id < b.run.id ? 1 : -1))
}
const one = capability({
  id: 'actions.agent',
  right: 'read',
  reach: 'organization',
  title: { de: 'Ein Agent', en: 'One agent' },
  text: {
    de: 'Ein Agent mit Anweisungen und seinen letzten zehn Läufen.',
    en: 'One agent with its instructions and its last ten runs.',
  },
  input: AgentOnly,
  output: AgentDetails,
  rest: { method: 'GET', path: '/agents/{agentId}' },
  untrusted: [
    'agent.name',
    'agent.model',
    'instructions',
    'runs.connection',
    'runs.model',
    'runs.failure',
  ],
  example: { agentId: sample.agent },
  async run(call, { agentId }) {
    const { agents, schedule, costs: visible } = await readTeam(call)
    const agent = agents.find((entry) => entry.agentId === agentId.toLowerCase())
    if (!agent) throw new Fault('not_found')
    const runs = await agentRuns(call, call.connection.sites, { agent: agent.agentId, limit: 10 })
    return {
      data: {
        agent: agentOf(call, agent, visible, schedule),
        // An agent for all websites may name other customers in its instructions.
        instructions: agent.workspaceId ? agent.instructions : null,
        workTypes: agent.workTypes,
        runs: runs.slice(0, 10).map(({ run }) => run),
      },
      source: 'entered',
      missing: [
        ...costs(visible, ['agent.budget', 'agent.used']),
        ...costs(visible, ['runs.maximum', 'runs.charged']),
        ...(agent.workspaceId
          ? []
          : [
              {
                fields: ['instructions'],
                reason: 'no_right' as const,
                next: 'This agent works for all websites of the organization. People read its instructions in the app.',
              },
            ]),
      ],
    }
  },
})
const schedule = capability({
  id: 'actions.agent_schedule',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Zeitplan der Agenten', en: 'Schedule of the agents' },
  text: {
    de: 'Nächste Starts je Agent und Website und was einen Start verhindert.',
    en: 'Next starts by agent and website and what prevents a start.',
  },
  input: StartsInput,
  output: Starts,
  rest: { method: 'GET', path: '/agents/schedule' },
  example: {},
  async run(call) {
    const { schedule: plan } = await readTeam(call)
    const { items, ...rest } = slice(call.page, plan.starts)
    return {
      ...rest,
      data: {
        revision: plan.revision,
        active: plan.active,
        approvedAt: time(plan.approvedAt),
        blockedBy: plan.blockedBy,
        reason: plan.reason,
        items: items.map(({ agentId, workspaceId, nextStartAt, blockedBy, reason, last }) => ({
          agent: agentId,
          website: domainOf(call, workspaceId),
          nextStartAt: time(nextStartAt),
          blockedBy,
          reason,
          last: last && {
            at: instant(last.plannedAt),
            checkedAt: instant(last.checkedAt),
            reason: last.reason,
            outcome: last.outcome,
            task: last.packageId,
            run: last.runId,
          },
        })),
      },
      source: 'calculated',
    }
  },
})
const models = capability({
  id: 'actions.agent_models',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Modelle der Agenten', en: 'Models of the agents' },
  text: {
    de: 'Freigegebene Modelle und der Höchstbetrag eines Laufs. Die Auswahl einer Person begrenzt die Modellwahl.',
    en: 'Allowed models and the most one run may cost. A person sets the allowed selection.',
  },
  input: StartsInput,
  output: ModelList,
  untrusted: ['items.id', 'items.name'],
  rest: { method: 'GET', path: '/agent-models' },
  example: {},
  async run(call) {
    const { db, actor, connection } = call
    const { items: offered, checkedAt } = await teamModelList(db, actor, connection.organizationId)
    const { items, ...rest } = slice(call.page, offered)
    return {
      ...rest,
      data: {
        checkedAt: time(checkedAt),
        stale: catalogAge(checkedAt).stale,
        runMaximum: {
          strategist: euro(runMaximumCents.strategist)!,
          watcher: euro(runMaximumCents.watcher)!,
          maker: euro(runMaximumCents.maker)!,
          reviewer: euro(runMaximumCents.reviewer)!,
        },
        items: items.map(({ model, name }) => ({ id: model, name })),
      },
      source: 'entered',
    }
  },
})
const day = 86_400_000
const runs = capability({
  id: 'actions.team_runs',
  right: 'read',
  reach: 'organization',
  paged: true,
  title: { de: 'Läufe aller Websites', en: 'Runs of all websites' },
  text: {
    de: 'Läufe von Agenten und Verbindungen über alle Websites der Verbindung, der neueste zuerst.',
    en: 'Runs of agents and connections across the websites of the connection, the newest first.',
  },
  input: TeamRunsInput,
  output: TeamRuns,
  rest: { method: 'GET', path: '/agent-runs' },
  untrusted: ['items.connection', 'items.model', 'items.failure'],
  example: { runState: 'claimed' },
  async run(call, { website, runState, agent, from, to }) {
    ordered(from, to)
    const { connection, page } = call
    const wanted = website ? [websiteOf(call, website)] : connection.sites
    const limit = Math.min(page.limit, 199)
    const found = await agentRuns(call, wanted, {
      ...(runState && { states: [runState] }),
      ...(agent && { agent: AgentId.parse(agent) }),
      ...(from && { from: Date.parse(from) }),
      ...(to && { to: Date.parse(to) + day - 1 }),
      ...(page.after && { cursor: page.after }),
      limit: limit + 1,
    })
    const items = found.slice(0, limit)
    const last = items.at(-1)
    return {
      data: { items: items.map(({ run, website }) => ({ ...run, website })) },
      next: last && found.length > limit ? `${last.at}.${last.run.id}` : null,
      source: 'calculated',
    }
  },
})

const add = capability({
  id: 'actions.agent_create',
  right: 'write',
  reach: 'organization',
  title: { de: 'Agent hinzufügen', en: 'Add an agent' },
  text: {
    de: 'Fügt für eine Website einen pausierten Agenten ohne Budget hinzu. Ein Mensch gibt ihm in der App ein Budget und startet ihn.',
    en: 'Adds a paused agent without a budget for one website. A person gives it a budget and starts it in the app.',
  },
  input: AddAgentInput,
  output: AgentSaved,
  untrusted: ['agent.name', 'agent.model'],
  rest: { method: 'POST', path: '/agents' },
  additive: true,
  example: { type: 'content_maker', website: 'garten.example', pace: 'weekly' },
  async run(call, { type, website, name, instructions = '', workTypes = [], pace = 'daily' }) {
    const { db, actor, connection } = call
    const site = websiteOf(call, website)
    custom(type, { name, workTypes }, true)
    const { agent } = await configureAgent(db, actor, connection.organizationId, {
      agentId: AgentId.parse(randomUUID()),
      type,
      workspaceId: site.id,
      name: name ?? null,
      instructions,
      workTypes,
      pace,
      state: 'paused',
      budgetCents: 0,
      model: { policy: 'auto' },
    })
    return { data: { agent: agentOf(call, agent, !!call.as('actions', 'buy')) } }
  },
})
// Only a custom agent has a name and work types of its own.
function custom(
  type: Agent['type'],
  { name, workTypes = [] }: { name?: string | undefined; workTypes?: readonly string[] | undefined },
  isNew: boolean,
) {
  if (type === 'custom') {
    if (isNew && !name) throw wrong('name', 'required')
  } else {
    if (name) throw wrong('name', 'invalid_value')
    if (workTypes.length) throw wrong('workTypes', 'invalid_value')
  }
}
const change = capability({
  id: 'actions.agent_update',
  right: 'write',
  reach: 'organization',
  title: { de: 'Agent ändern', en: 'Change an agent' },
  text: {
    de: 'Ändert Anweisungen und Zustand eines Agenten oder senkt seine Monatsgrenze. Nach neuen Anweisungen startet er erst wieder von selbst, wenn ein Mensch den Zeitplan bestätigt.',
    en: 'Changes instructions and state of an agent or lowers its monthly limit. After new instructions it starts by itself again once a person confirms the schedule.',
  },
  input: ChangeAgentInput,
  output: AgentSaved,
  untrusted: ['agent.name', 'agent.model'],
  rest: { method: 'PATCH', path: '/agents/{agentId}' },
  idempotent: true,
  example: { agentId: sample.agent, state: 'paused' },
  async run(call, { agentId, name, instructions, workTypes, pace, state, budgetCents }) {
    const { db, actor, connection } = call
    const { agents, costs: visible } = await readTeam(call)
    const before = agents.find((a) => a.agentId === agentId.toLowerCase())
    if (!before || before.state === 'removed') throw new Fault('not_found')
    custom(before.type, { name, workTypes }, false)
    const changingPace = pace !== undefined && pace !== before.pace
    const activating = state === 'active' && before.state !== 'active'
    if (activating && !call.as('actions', 'buy')) throw new Fault('forbidden')
    const author = changingPace || activating ? call.as('actions', 'run') : actor
    if (!author) throw new Fault('forbidden')
    if (budgetCents !== undefined && budgetCents > Math.min(before.budgetCents, agentLimits.budgetCents))
      throw wrong('budgetCents', 'too_big')
    const { agent } = await configureAgent(
      db,
      author,
      connection.organizationId,
      {
        agentId: before.agentId,
        type: before.type,
        workspaceId: before.workspaceId,
        name: name ?? before.name,
        instructions: instructions ?? before.instructions,
        workTypes: workTypes ?? before.workTypes,
        pace: pace ?? before.pace,
        state: state ?? before.state,
        budgetCents: budgetCents ?? before.budgetCents,
        model: before.model,
        revision: before.revision,
      },
      state === 'paused',
    )
    return { data: { agent: agentOf(call, { ...before, ...agent }, visible) } }
  },
})
// The tool for it is items_delete.
const remove = capability({
  id: 'actions.agent_delete',
  right: 'delete',
  reach: 'organization',
  title: { de: 'Agent entfernen', en: 'Remove an agent' },
  text: {
    de: 'Legt den Agenten einer Website für 30 Tage in den Papierkorb. Sein Verlauf bleibt.',
    en: 'Moves the agent of one website to the trash for 30 days. Its history stays.',
  },
  input: AgentOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/agents/{agentId}' },
  untrusted: ['label'],
  example: { agentId: sample.retired },
  async run(call, { agentId }) {
    const agent = (await readTeam(call)).agents.find((a) => a.agentId === agentId.toLowerCase())
    const site = call.connection.sites.find(({ id }) => id === agent?.workspaceId)
    // An agent for all websites belongs to people who manage the whole organization.
    if (agent && !agent.workspaceId) throw new Fault('forbidden')
    if (!agent || !site) throw new Fault('not_found')
    const at: Call = { ...call, site: { ...site, path: '' } }
    return { data: await toTrash(at, 'actions.agent', agent.agentId) }
  },
})

export const agentTools = {
  tools: [
    tool(
      {
        name: 'agents_adjust',
        title: { de: 'Agenten begrenzen', en: 'Adjust agent limits' },
        text: {
          de: 'Senke die Monatsgrenze, wähle ein erlaubtes Modell oder vergrößere die Abstände zwischen Läufen.',
          en: 'Lower a site limit, select an approved model or reduce the frequency of runs.',
        },
      },
      { action: { cap, settings } },
    ),
    tool(
      {
        name: 'agents_list',
        title: { de: 'Agententeam ansehen', en: 'See the agent team' },
        text: {
          de: 'Zeigt kostenlos Agenten, Zahler, Bereitschaft, Läufe, Zeitplan und Modelle. In der Cloud starten nur angemeldete Personen Läufe aus dem Guthaben. Für eigene Arbeit nutze actions_work.',
          en: 'Lists agents, payer, readiness, runs, schedule and models for free. Only signed-in people can start runs from the Cloud balance. Use actions_work for your own work.',
        },
      },
      { view: { team: list, agent: one, schedule, models, runs, readiness } },
    ),
    tool(
      {
        name: 'agents_save',
        title: { de: 'Agenten einrichten', en: 'Set up agents' },
        text: {
          de: 'Fügt einen pausierten Agenten hinzu oder ändert Anweisungen und Zustand. Zum Verlangsamen brauchst du das Recht zum Ausführen. Nur du kannst den Zeitplan bestätigen oder die Grenze erhöhen.',
          en: 'Add a paused agent or change instructions and state. Slowing it down requires run permission. Only a person can confirm a schedule or increase the limit.',
        },
      },
      { action: { create: add, update: change } },
    ),
  ],
  rest: [remove, pause],
}
