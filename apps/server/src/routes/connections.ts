import { Hono } from 'hono'
import type { ApplyGlobalResponse } from 'hono/client'
import { validator } from 'hono/validator'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ApproveConnection,
  ChangeConnection,
  Connection,
  ConnectionActivity,
  ConnectionId,
  ConnectionList,
  ConnectionTargets,
  ConnectRequest,
  CreateConnection,
  CreatedConnection,
  EndedConnection,
} from '@crawlfoundry/contracts/agent/connections'
import { OAuthDecisionResult, OAuthRequestTicket } from '@crawlfoundry/contracts/oauth'
import { agentConnections } from '@crawlfoundry/core'
import { titleOf } from '../capabilities/index.ts'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

// The page of the owner for connected programs. The programs themselves use
// capabilities/rest.ts and never reach these routes.
const team = '/organizations/:organizationId/connections'
export function connectionRoutes({ db, actor }: Services, origin: string) {
  const session = sessionOnly(actor)
  const org = (value: string) => input(OrganizationId, value)
  const target = (value: string) => input(ConnectionId, value)
  return new Hono()
    .basePath('/api/v1')
    .get('/connection-targets', async (c) =>
      respond(
        c,
        ConnectionTargets,
        await agentConnections.connectionTargets(db, await session(c.req.raw), origin),
        200,
      ),
    )
    .get(team, async (c) =>
      respond(
        c,
        ConnectionList,
        await agentConnections.listConnections(
          db,
          await session(c.req.raw),
          org(c.req.param('organizationId')),
        ),
        200,
      ),
    )
    .post(
      team,
      validator('json', (raw) => input(CreateConnection, raw)),
      async (c) =>
        respond(
          c,
          CreatedConnection,
          await agentConnections.createConnection(
            db,
            await session(c.req.raw),
            org(c.req.param('organizationId')),
            origin,
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      `${team}/:connectionId/change`,
      validator('json', (raw) => input(ChangeConnection, raw)),
      async (c) =>
        respond(
          c,
          Connection,
          await agentConnections.changeConnection(
            db,
            await session(c.req.raw),
            org(c.req.param('organizationId')),
            target(c.req.param('connectionId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(`${team}/:connectionId/end`, async (c) =>
      respond(
        c,
        EndedConnection,
        await agentConnections.endConnection(
          db,
          await session(c.req.raw),
          org(c.req.param('organizationId')),
          target(c.req.param('connectionId')),
        ),
        200,
      ),
    )
    .get(`${team}/:connectionId/activity`, async (c) =>
      respond(
        c,
        ConnectionActivity,
        await agentConnections.connectionActivity(
          db,
          await session(c.req.raw),
          org(c.req.param('organizationId')),
          target(c.req.param('connectionId')),
          titleOf,
        ),
        200,
      ),
    )
    .post(
      '/oauth/connect/preview',
      validator('json', (raw) => input(OAuthRequestTicket, raw)),
      async (c) =>
        respond(
          c,
          ConnectRequest,
          await agentConnections.connectRequest(db, await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/oauth/connect/approve',
      validator('json', (raw) => input(ApproveConnection, raw)),
      async (c) =>
        respond(
          c,
          OAuthDecisionResult,
          await agentConnections.approveConnection(db, await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
}

export type ConnectionApi = ApplyGlobalResponse<
  ReturnType<typeof connectionRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
