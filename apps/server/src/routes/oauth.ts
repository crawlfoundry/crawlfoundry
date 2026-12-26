import { Hono, type MiddlewareHandler } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  OAuthConnections,
  OAuthDecisionResult,
  OAuthRequestDecision,
  OAuthRequestPreview,
  OAuthRequestTicket,
} from '@crawlfoundry/contracts/oauth'
import { Fault, oauth } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Only for the addresses of the sign-in: the list of purchases has a cursor.
const plain: MiddlewareHandler = async (c, next) => {
  if (new URL(c.req.url).search) throw new Fault('invalid_request')
  if (c.req.method === 'POST' && !c.req.header('X-Crawl-Session')) throw new Fault('forbidden')
  await next()
}
export function oauthApiRoutes({ db, actor }: Services) {
  return new Hono()
    .basePath('/api/v1')
    .use('/oauth/*', plain)
    .use('/workspaces/:workspaceId/oauth/*', plain)
    .post(
      '/oauth/request/preview',
      validator('json', (raw) => input(OAuthRequestTicket, raw)),
      async (c) =>
        respond(
          c,
          OAuthRequestPreview,
          await oauth.previewRequest(db, await actor(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/oauth/request/decide',
      validator('json', (raw) => input(OAuthRequestDecision, raw)),
      async (c) =>
        respond(
          c,
          OAuthDecisionResult,
          await oauth.decideRequest(db, await actor(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .get('/workspaces/:workspaceId/oauth/connections', async (c) =>
      respond(
        c,
        OAuthConnections,
        await oauth.listConnections(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
        ),
        200,
      ),
    )
}

export type OAuthApi = ApplyGlobalResponse<
  ReturnType<typeof oauthApiRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
