import { z } from 'zod'
import { AgentId, AgentReadiness, ModelName, Pace, SiteCap } from '@crawlfoundry/contracts/agents'
import { sample, TeamStatus } from '@crawlfoundry/contracts/agent/actions'
import {
  agentTeam,
  teamModels,
  configureAgent,
  programReadiness,
  setSiteCap,
  pauseSchedule,
} from '../agents.ts'
import { Fault } from '../access.ts'
import { capability } from './registry.ts'

export const readiness = capability({
  id: 'actions.readiness',
  right: 'read',
  reach: 'organization',
  title: { de: 'Bereitschaft und Umgebung', en: 'Readiness and environment' },
  text: {
    de: 'Zeigt Arbeitsort, Zahler und Bereitschaft für diese Verbindung. Nur angemeldete Personen können in der Cloud Läufe aus dem Guthaben starten.',
    en: 'Shows where agents work, who pays and readiness for this connection. Only signed-in people can start runs from the Cloud balance.',
  },
  input: z.strictObject({}),
  output: TeamStatus.extend({
    environment: AgentReadiness.shape.place.shape.kind,
    state: AgentReadiness.shape.place.shape.state,
    checks: AgentReadiness.shape.checks.unwrap(),
  }),
  rest: { method: 'GET', path: '/agents/readiness' },
  example: {},
  async run({ db, actor, connection }) {
    return { data: await programReadiness(db, actor, connection.organizationId) }
  },
})
export const cap = capability({
  id: 'actions.site_cap',
  right: 'run',
  title: { de: 'Monatsgrenze senken', en: 'Lower the monthly limit' },
  text: {
    de: 'Begrenzt die Agentenkosten der Website in Cent.',
    en: 'Set a lower ceiling for agent spending on this site, in cents.',
  },
  input: z.strictObject({ monthlyCents: SiteCap.shape.monthlyCents.unwrap() }),
  output: SiteCap,
  rest: { method: 'PUT', path: '/agents/monthly-limit' },
  example: { monthlyCents: 0 },
  async run({ db, actor, site }, input) {
    return { data: await setSiteCap(db, actor, site.id, input) }
  },
})
export const pause = capability({
  id: 'actions.schedule_save',
  right: 'run',
  reach: 'organization',
  title: { de: 'Zeitplan anhalten', en: 'Pause the schedule' },
  text: {
    de: 'Hält automatische Starts in der gesamten Organisation an. Eine Person kann sie wieder erlauben.',
    en: 'Pause automatic starts for the whole organization. A person can approve them again.',
  },
  input: z.strictObject({ revision: z.int().nonnegative() }),
  output: z.strictObject({ active: z.literal(false) }),
  rest: { method: 'POST', path: '/agents/schedule/pause' },
  example: { revision: 0 },
  async run({ db, actor, connection }, { revision }) {
    return { data: await pauseSchedule(db, actor, connection.organizationId, revision) }
  },
})
export const settings = capability({
  id: 'actions.agent_settings',
  right: 'run',
  title: { de: 'Modell oder Häufigkeit ändern', en: 'Change model or frequency' },
  text: {
    de: 'Wähle ein freigegebenes Modell oder lass den Agenten seltener starten.',
    en: 'Choose a model approved by a person or reduce the frequency of starts.',
  },
  input: z.strictObject({ agentId: AgentId, model: ModelName.optional(), pace: Pace.optional() }),
  output: z.strictObject({ agentId: AgentId, pace: Pace, model: ModelName }),
  rest: { method: 'PATCH', path: '/agents/{agentId}/settings' },
  example: { agentId: sample.agent, pace: 'weekly' },
  async run({ db, actor, connection, site }, { agentId, pace, model }) {
    if (!model && !pace) throw new Fault('invalid_request')
    const org = connection.organizationId
    const before = (await agentTeam(db, actor, org)).agents.find(
      (a) => a.agentId === agentId && a.workspaceId === site.id,
    )
    if (!before || before.state === 'removed') throw new Fault('not_found')
    if (model && !(await teamModels(db, actor, org)).some((item) => item.model === model))
      throw new Fault('forbidden')
    const { name, instructions, workTypes, type, budgetCents, state, revision } = before
    const { agent } = await configureAgent(db, actor, org, {
      name,
      instructions,
      workTypes,
      type,
      budgetCents,
      state,
      revision,
      agentId,
      workspaceId: site.id,
      pace: pace ?? before.pace,
      model: model ? { policy: 'fixed', fixedModel: { model, provider: 'crawlfoundry' } } : before.model,
    })
    return {
      data: {
        agentId,
        pace: agent.pace,
        model: agent.model.policy === 'fixed' ? agent.model.fixedModel.model : 'auto',
      },
    }
  },
})
