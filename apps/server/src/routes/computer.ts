import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import { AgentRunId } from '@crawlfoundry/contracts/agents'
import {
  StarterCode,
  StarterPairing,
  StarterControl,
  StarterKey,
  StarterMessage,
  StarterPair,
  StarterResponse,
  StarterView,
  ComputerBeat,
  ComputerBeatReply,
  ComputerCall,
  ComputerCode,
  ComputerEnded,
  ComputerRemoved,
  ComputerReply,
  ComputerView,
  EndComputerRun,
  IssueComputerCode,
  PairComputer,
  PairedComputer,
  RemoveComputer,
} from '@crawlfoundry/contracts/computer'
import {
  computerBeat,
  computerCall,
  computerView,
  deviceKey,
  endComputerRun,
  computerOptions,
  issueComputerCode,
  pairComputer,
  removeComputer,
  type ComputerOptions,
} from '@crawlfoundry/core/computers'
import { starterService } from '@crawlfoundry/core/starter'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

// The own computer (docs/external-agent.md). The browser part takes signed-in
// sessions only. The device part takes the key of one computer only, never a
// session, an API key or an MCP key.

export const computerPairPath = '/api/v1/computer/pair'
export function computerRoutes(
  { db, actor }: Services,
  origin: string,
  options: ComputerOptions = computerOptions(process.env),
) {
  const session = sessionOnly(actor)
  const starter = starterService(db, origin, options.subscription)
  const org = (raw: string | undefined) => input(OrganizationId, raw)
  const run = (raw: string | undefined) => input(AgentRunId, raw)
  return (
    new Hono()
      .basePath('/api/v1')
      .get('/account/starter', async (c) =>
        respond(c, StarterView, await starter.view(await session(c.req.raw)), 200),
      )
      .post(
        '/account/starter/code',
        validator('json', (raw) => input(StarterCode, raw)),
        async (c) => respond(c, StarterPairing, await starter.code(await session(c.req.raw)), 200),
      )
      .post(
        '/account/starter',
        validator('json', (raw) => input(StarterControl, raw)),
        async (c) =>
          respond(
            c,
            ComputerRemoved,
            await starter.control(await session(c.req.raw), c.req.valid('json')),
            200,
          ),
      )
      .post(
        '/starter/pair',
        validator('json', (raw) => input(StarterPair, raw)),
        async (c) => respond(c, StarterKey, await starter.pair(c.req.raw, c.req.valid('json')), 200),
      )
      .post(
        '/starter/messages',
        validator('json', (raw) => input(StarterMessage, raw)),
        async (c) =>
          respond(c, StarterResponse, await starter.message(c.req.raw, c.req.valid('json')), 200),
      )
      .get('/organizations/:organizationId/computer', async (c) =>
        respond(
          c,
          ComputerView,
          await computerView(db, await session(c.req.raw), org(c.req.param('organizationId')), options),
          200,
        ),
      )
      // Managers only. The answer holds the one-time code.
      .post(
        '/organizations/:organizationId/computer/code',
        validator('json', (raw) => input(IssueComputerCode, raw)),
        async (c) =>
          respond(
            c,
            ComputerCode,
            await issueComputerCode(
              db,
              await session(c.req.raw),
              org(c.req.param('organizationId')),
              c.req.valid('json'),
              options,
              origin,
            ),
            200,
          ),
      )
      .delete(
        '/organizations/:organizationId/computer',
        validator('json', (raw) => input(RemoveComputer, raw)),
        async (c) =>
          respond(
            c,
            ComputerRemoved,
            await removeComputer(
              db,
              await session(c.req.raw),
              org(c.req.param('organizationId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/computer/pair',
        validator('json', (raw) => input(PairComputer, raw)),
        async (c) =>
          respond(c, PairedComputer, await pairComputer(db, c.req.valid('json'), options), 200),
      )
      .post(
        '/computer/beat',
        validator('json', (raw) => input(ComputerBeat, raw)),
        async (c) =>
          respond(
            c,
            ComputerBeatReply,
            await computerBeat(db, deviceKey(c.req.raw), c.req.valid('json'), options),
            200,
          ),
      )
      .post(
        '/computer/runs/:runId/tools',
        validator('json', (raw) => input(ComputerCall, raw)),
        async (c) =>
          respond(
            c,
            ComputerReply,
            await computerCall(db, deviceKey(c.req.raw), run(c.req.param('runId')), c.req.valid('json')),
            200,
          ),
      )
      .post(
        '/computer/runs/:runId/end',
        validator('json', (raw) => input(EndComputerRun, raw)),
        async (c) =>
          respond(
            c,
            ComputerEnded,
            await endComputerRun(
              db,
              deviceKey(c.req.raw),
              run(c.req.param('runId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
  )
}
type Routes = ReturnType<typeof computerRoutes>
export type ComputerApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
