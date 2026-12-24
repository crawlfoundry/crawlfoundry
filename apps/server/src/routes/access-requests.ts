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
  MySpending,
  SpendingAsk,
  SpendingDecision,
  SpendingRequestList,
} from '@crawlfoundry/contracts/access-requests'
import { accessRequestService, Fault, spendingService } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Access requests belong to signed-in browser sessions only. API keys, MCP
// and agents never ask for or grant access.
export function accessRequestRoutes({ db, actor }: Services) {
  const requests = accessRequestService(db)
  const spending = spendingService(db)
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
  const allowance = new Hono()
    .basePath('/api/v1/organizations/:organizationId/spending')
    .get('/', async (c) =>
      respond(
        c,
        MySpending,
        await spending.mine(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .get('/requests', async (c) =>
      respond(
        c,
        SpendingRequestList,
        await spending.requests(await session(c.req.raw), id(c.req.param('organizationId'))),
        200,
      ),
    )
    .post(
      '/requests',
      validator('json', (raw) => input(SpendingAsk, raw)),
      async (c) =>
        respond(
          c,
          AccessReceipt,
          await spending.ask(
            await session(c.req.raw),
            id(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/requests/:requestId/decision',
      validator('json', (raw) => input(SpendingDecision, raw)),
      async (c) =>
        respond(
          c,
          AccessDecisionResult,
          await spending.decide(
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
  return new Hono().route('/', organization).route('/', allowance).route('/', notices)
}
export type AccessRequestApi = ApplyGlobalResponse<
  ReturnType<typeof accessRequestRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
