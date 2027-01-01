import { Hono, type Context } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ConnectAction,
  ConnectOrders,
  ConnectResult,
  ConnectView,
} from '@crawlfoundry/contracts/connect-installation'
import {
  ConnectedInstallations,
  InstallationOrigin,
  OriginProof,
  originPath,
  LinkChange,
  LinkOutcome,
  PairDecision,
  PairOutcome,
  PairRequest,
  Ticket,
  TicketRequest,
} from '@crawlfoundry/contracts/connect-link'
import type { ConnectCloudService } from '@crawlfoundry/core/connect-cloud'
import type { ConnectService } from '@crawlfoundry/core/connect-installation'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

const uuid = (raw: string) => input(z.uuid(), raw)
const OrdersBefore = z.strictObject({ before: z.int().positive().nullable() })

export function originRoute(
  service: ConnectService,
  visitor: (c: Context) => string,
  limit: (area: 'origin_ip', network: string) => Promise<void>,
) {
  return new Hono().get(originPath, async (c) => {
    await limit('origin_ip', visitor(c))
    return respond(c, OriginProof, await service.originProof(c.req.header('X-Crawl-Challenge')), 200)
  })
}

// The installation: only its operator connects, disconnects and shares the
// budget. The database checks the operator again. Keys never leave the server.
export function connectInstallationRoutes({ actor }: Services, service: ConnectService) {
  const session = sessionOnly(actor)
  return new Hono()
    .basePath('/api/v1/operator/connect')
    .get('/', async (c) => respond(c, ConnectView, await service.view(await session(c.req.raw)), 200))
    .post(
      '/',
      validator('json', (raw) => input(ConnectAction, raw)),
      async (c) =>
        respond(c, ConnectResult, await service.act(await session(c.req.raw), c.req.valid('json')), 200),
    )
    .post(
      '/orders',
      validator('json', (raw) => input(OrdersBefore, raw)),
      async (c) => {
        const { before } = c.req.valid('json')
        return respond(
          c,
          ConnectOrders,
          { items: await service.orders(await session(c.req.raw), before) },
          200,
        )
      },
    )
}

// Crawl Foundry: the owner of the paying organization decides.
export function connectCloudRoutes({ actor }: Services, service: ConnectCloudService) {
  const session = sessionOnly(actor)
  const organization = (raw: string) => input(OrganizationId, raw)
  return new Hono()
    .basePath('/api/v1')
    .get('/connect-requests/:id', async (c) =>
      respond(
        c,
        PairRequest,
        await service.request(await session(c.req.raw), uuid(c.req.param('id'))),
        200,
      ),
    )
    .post(
      '/organizations/:organizationId/connect-requests/:id',
      validator('json', (raw) => input(PairDecision, raw)),
      async (c) =>
        respond(
          c,
          PairOutcome,
          await service.decide(
            await session(c.req.raw),
            organization(c.req.param('organizationId')),
            uuid(c.req.param('id')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/organizations/:organizationId/installations', async (c) =>
      respond(
        c,
        ConnectedInstallations,
        await service.list(await session(c.req.raw), organization(c.req.param('organizationId'))),
        200,
      ),
    )
    .post(
      '/organizations/:organizationId/installations',
      validator('json', (raw) => input(TicketRequest, raw)),
      async (c) =>
        respond(
          c,
          Ticket,
          await service.ticket(
            await session(c.req.raw),
            organization(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/organizations/:organizationId/installations/:id/origin', async (c) =>
      respond(
        c,
        InstallationOrigin,
        await service.origin(
          await session(c.req.raw),
          organization(c.req.param('organizationId')),
          uuid(c.req.param('id')),
        ),
        200,
      ),
    )
    .post(
      '/organizations/:organizationId/installations/:id',
      validator('json', (raw) => input(LinkChange, raw)),
      async (c) =>
        respond(
          c,
          LinkOutcome,
          await service.change(
            await session(c.req.raw),
            organization(c.req.param('organizationId')),
            uuid(c.req.param('id')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
}
type Answers<T> = ApplyGlobalResponse<T & object, { [K in FailureStatus]: { json: Problem } }>
export type ConnectInstallationApi = Answers<ReturnType<typeof connectInstallationRoutes>>
export type ConnectCloudApi = Answers<ReturnType<typeof connectCloudRoutes>>
