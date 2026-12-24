import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  AgentEnvironment,
  AgentId,
  AgentReadiness,
  AgentSchedule,
  AgentsView,
  ConfigureAgent,
  RemoveAgent,
  SetAgentSchedule,
  SetAgentSource,
  SetEnvironment,
} from '@crawlfoundry/contracts/agents'
import { computerOptions } from '@crawlfoundry/core/computers'
import type { ProviderHub } from '@crawlfoundry/core/provider-settings'
import {
  AgentModelsControl,
  AgentModelsView,
  AgentModelTests,
  StartModelTest,
  SetModelRules,
  SetModelSelection,
} from '@crawlfoundry/contracts/agent-model-catalog'
import type { modelTests } from '@crawlfoundry/core/agent-model-catalog-tests'
import { Fault } from '@crawlfoundry/core'
import {
  agentModelsControl,
  agentModelsView,
  setAgentModels,
  setModelRules,
} from '@crawlfoundry/core/agent-model-catalog-service'
import {
  AgentResult,
  AgentState,
  agentReadiness,
  agentSchedule,
  agentsView,
  configureAgent,
  removeAgent,
  setAgentSchedule,
  setAgentSource,
  setAgentState,
  setEnvironment,
} from '@crawlfoundry/core/agents'
import { KNOWLEDGE_MAX_PARTS, knowledgeVersion, listTopics, readTopic } from '@crawlfoundry/knowledge'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Agents of an organization and the SEO basics (ADR 0012). Signed-in browser
// sessions only. API keys and MCP never manage agents.

export const KnowledgeBasics = z.strictObject({
  version: z.string().min(1).max(200),
  topics: z
    .array(
      z.strictObject({
        topic: z.string().min(1).max(200),
        title: z.string().min(1).max(300),
        summary: z.string().max(2000),
        ruleCount: z.int().nonnegative(),
        partCount: z.int().min(1).max(KNOWLEDGE_MAX_PARTS),
      }),
    )
    .max(200),
})
export const KnowledgeTopic = z.strictObject({
  topic: z.string().min(1).max(200),
  title: z.string().min(1).max(300),
  version: z.string().min(1).max(200),
  part: z.int().min(1).max(KNOWLEDGE_MAX_PARTS),
  partCount: z.int().min(1).max(KNOWLEDGE_MAX_PARTS),
  nextPart: z.int().min(2).max(KNOWLEDGE_MAX_PARTS).nullable(),
  markdown: z.string().max(100_000),
})
const Part = z.coerce.number().int().min(1).max(KNOWLEDGE_MAX_PARTS)

export function agentRoutes(
  { db, actor }: Services,
  hub: ProviderHub,
  tests: Pick<ReturnType<typeof modelTests>, 'view' | 'request'>,
) {
  async function session(req: Request, scoped = true) {
    if (new URL(req.url).search) throw new Fault('invalid_request')
    if (req.headers.has('authorization')) throw new Fault('forbidden')
    if (!req.headers.get('X-Crawl-Session') || (scoped && !req.headers.get('X-Crawl-Access')))
      throw new Fault('forbidden')
    const principal = await actor(req)
    if (principal.kind !== 'session') throw new Fault('forbidden')
    return principal
  }
  const org = (raw: string | undefined) => input(OrganizationId, raw)
  const agent = (raw: string | undefined) => input(AgentId, raw)
  function topic(name: string, part: number) {
    const found = readTopic(name, part)
    const summary = listTopics().find((t) => t.topic === name)
    if (!found || !summary) throw new Fault('not_found')
    return {
      topic: found.id,
      title: summary.title,
      version: found.version,
      part: found.part,
      partCount: found.partCount,
      nextPart: found.nextPart,
      markdown: found.markdown,
    }
  }
  return (
    new Hono()
      .basePath('/api/v1')
      .get('/organizations/:organizationId/agents', async (c) =>
        respond(
          c,
          AgentsView,
          await agentsView(db, await session(c.req.raw), org(c.req.param('organizationId')), hub),
          200,
        ),
      )
      // Where the inference comes from, where agents work, what is missing.
      .get('/organizations/:organizationId/agents/readiness', async (c) =>
        respond(
          c,
          AgentReadiness,
          await agentReadiness(
            db,
            await session(c.req.raw),
            org(c.req.param('organizationId')),
            computerOptions(process.env).subscription,
          ),
          200,
        ),
      )
      .put(
        '/organizations/:organizationId/agents/source',
        validator('json', (raw) => input(SetAgentSource, raw)),
        async (c) =>
          respond(
            c,
            AgentReadiness,
            await setAgentSource(
              db,
              await session(c.req.raw),
              org(c.req.param('organizationId')),
              c.req.valid('json'),
              computerOptions(process.env).subscription,
            ),
            200,
          ),
      )
      // The model list with prices and the selection. 404 without a list or account.
      .get('/organizations/:organizationId/agent-models', async (c) =>
        respond(
          c,
          AgentModelsView,
          await agentModelsView(db, await session(c.req.raw), org(c.req.param('organizationId')), hub),
          200,
        ),
      )
      .put(
        '/organizations/:organizationId/agent-models',
        validator('json', (raw) => input(SetModelSelection, raw)),
        async (c) =>
          respond(
            c,
            AgentModelsView,
            await setAgentModels(
              db,
              await session(c.req.raw),
              org(c.req.param('organizationId')),
              hub,
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // The operator of the installation blocks models and sets a ceiling.
      .get('/operator/agent-models', async (c) =>
        respond(
          c,
          AgentModelsControl,
          await agentModelsControl(db, await session(c.req.raw, false), hub),
          200,
        ),
      )
      .put(
        '/operator/agent-models',
        validator('json', (raw) => input(SetModelRules, raw)),
        async (c) =>
          respond(
            c,
            AgentModelsControl,
            await setModelRules(db, await session(c.req.raw, false), hub, c.req.valid('json')),
            200,
          ),
      )
      // New models of the public list and the test that lets agents use them.
      .get('/operator/agent-models/tests', async (c) =>
        respond(c, AgentModelTests, await tests.view(await session(c.req.raw, false)), 200),
      )
      .post(
        '/operator/agent-models/tests',
        validator('json', (raw) => input(StartModelTest, raw)),
        async (c) =>
          respond(
            c,
            AgentModelTests,
            await tests.request(await session(c.req.raw, false), c.req.valid('json')),
            202,
          ),
      )
      // Whether agents start on their own, when, and what stands in the way.
      .get('/organizations/:organizationId/agents/schedule', async (c) =>
        respond(
          c,
          AgentSchedule,
          await agentSchedule(db, await session(c.req.raw), org(c.req.param('organizationId'))),
          200,
        ),
      )
      .put(
        '/organizations/:organizationId/agents/schedule',
        validator('json', (raw) => input(SetAgentSchedule, raw)),
        async (c) =>
          respond(
            c,
            AgentSchedule,
            await setAgentSchedule(
              db,
              await session(c.req.raw),
              org(c.req.param('organizationId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Creates an agent. Owners, admins and managers only.
      .post(
        '/organizations/:organizationId/agents',
        validator('json', (raw) => input(ConfigureAgent, raw)),
        async (c) => {
          const body = c.req.valid('json')
          if (body.revision !== undefined) throw new Fault('invalid_request')
          return respond(
            c,
            AgentResult,
            await configureAgent(db, await session(c.req.raw), org(c.req.param('organizationId')), body),
            200,
          )
        },
      )
      // Changes every setting of the current revision.
      .patch(
        '/organizations/:organizationId/agents/:agentId',
        validator('json', (raw) => input(ConfigureAgent, raw)),
        async (c) => {
          const body = c.req.valid('json')
          if (body.revision === undefined || body.agentId !== agent(c.req.param('agentId')))
            throw new Fault('invalid_request')
          return respond(
            c,
            AgentResult,
            await configureAgent(db, await session(c.req.raw), org(c.req.param('organizationId')), body),
            200,
          )
        },
      )
      // Pauses or resumes an agent and keeps its other settings.
      .put(
        '/organizations/:organizationId/agents/:agentId/state',
        validator('json', (raw) => input(AgentState, raw)),
        async (c) =>
          respond(
            c,
            AgentResult,
            await setAgentState(
              db,
              await session(c.req.raw),
              org(c.req.param('organizationId')),
              agent(c.req.param('agentId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .delete(
        '/organizations/:organizationId/agents/:agentId',
        validator('json', (raw) => input(RemoveAgent, raw)),
        async (c) =>
          respond(
            c,
            AgentResult,
            await removeAgent(
              db,
              await session(c.req.raw),
              org(c.req.param('organizationId')),
              agent(c.req.param('agentId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .put(
        '/organizations/:organizationId/agent-environment',
        validator('json', (raw) => input(SetEnvironment, raw)),
        async (c) =>
          respond(
            c,
            AgentEnvironment,
            await setEnvironment(
              db,
              await session(c.req.raw),
              org(c.req.param('organizationId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // The bundled SEO knowledge base. Third-party content, read-only and free.
      .get('/knowledge/basics', async (c) => {
        await session(c.req.raw, false)
        return respond(
          c,
          KnowledgeBasics,
          {
            version: knowledgeVersion().version,
            topics: listTopics().map((t) => ({
              topic: t.topic,
              title: t.title,
              summary: t.summary,
              ruleCount: t.ruleCount,
              partCount: t.partCount,
            })),
          },
          200,
        )
      })
      .get('/knowledge/basics/:topic', async (c) => {
        await session(c.req.raw, false)
        return respond(c, KnowledgeTopic, topic(c.req.param('topic'), 1), 200)
      })
      .get('/knowledge/basics/:topic/parts/:part', async (c) => {
        await session(c.req.raw, false)
        return respond(
          c,
          KnowledgeTopic,
          topic(c.req.param('topic'), input(Part, c.req.param('part'))),
          200,
        )
      })
  )
}
type Routes = ReturnType<typeof agentRoutes>
export type AgentApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
