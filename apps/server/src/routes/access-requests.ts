import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  AccessAsk,
  AccessContact,
  AccessDecision,
  AccessDecisionResult,
  AccessNoticeRead,
  AccessNoticeReadResult,
  AccessNotices,
  AccessReceipt,
  AccessRequestInput,
  AccessRequestList,
} from '@crawlfoundry/contracts/access-requests'
import { accessRequestService, Fault } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Access requests belong to signed-in browser sessions only. API keys, MCP
// and agents never ask for or grant access.
export function accessRequestRoutes({ db, actor }: Services) {
  const requests = accessRequestService(db)
  function session(req: Request, scoped = true) {
    if (new URL(req.url).search) throw new Fault('invalid_request')
    if (req.headers.has('authorization')) throw new Fault('forbidden')
    if (!req.headers.get('X-Crawl-Session') || (scoped && !req.headers.get('X-Crawl-Access')))
      throw new Fault('forbidden')
    return actor(req)
  }
  const id = (raw: string) => input(OrganizationId, raw)
  const requestId = (raw: string) => input(z.uuid().toLowerCase(), raw)
  const organization = new Hono()
    .basePath('/api/v1/organizations/:organizationId/access-requests')
    .get('/', async (c) =>
      respond(
        c,
        AccessRequestList,
        await requests.list(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .post(
      '/',
      validator('json', (raw) => input(AccessRequestInput, raw)),
      async (c) =>
        respond(
          c,
          AccessReceipt,
          await requests.ask(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/contact',
      validator('json', (raw) => input(AccessAsk, raw)),
      async (c) =>
        respond(
          c,
          AccessContact,
          await requests.contact(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/:requestId/decision',
      validator('json', (raw) => input(AccessDecision, raw)),
      async (c) =>
        respond(
          c,
          AccessDecisionResult,
          await requests.decide(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            requestId(c.req.param('requestId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
  const notices = new Hono()
    .basePath('/api/v1/access-requests')
    .get('/notices', async (c) =>
      respond(c, AccessNotices, await requests.notices(await session(c.req.raw, false)), 200),
    )
    .post(
      '/notices/read',
      validator('json', (raw) => input(AccessNoticeRead, raw)),
      async (c) =>
        respond(
          c,
          AccessNoticeReadResult,
          await requests.markRead(await session(c.req.raw, false), c.req.valid('json').ids),
          200,
        ),
    )
  return new Hono().route('/', organization).route('/', notices)
}
export type AccessRequestApi = ApplyGlobalResponse<
  ReturnType<typeof accessRequestRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
