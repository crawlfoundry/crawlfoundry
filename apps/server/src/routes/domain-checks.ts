import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { OrganizationId, WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  CheckAdopted,
  CheckTarget,
  CheckChanged,
  CheckEntry,
  CheckList,
  CheckNamed,
  CheckOffer,
  CheckPage,
  CheckPageQuery,
  CheckPurchase,
  CheckQuery,
  CheckRequest,
  CheckStarted,
  CheckTerms,
  CheckTermsQuery,
} from '@crawlfoundry/contracts/domain-checks'
import { Fault } from '@crawlfoundry/core'
import { domainCheckService, type CheckAccounts } from '@crawlfoundry/core/domain-checks'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Checks of any domain, paid by one organization (docs/domain-checks.md). Only the
// signed-in app uses them. Domains and questions travel in bodies, never in addresses.
export function domainCheckRoutes({ actor, db }: Services, accounts: CheckAccounts) {
  const service = domainCheckService(db, accounts)
  const team = (raw: string | undefined) => input(OrganizationId, raw)
  const guard = (request: Request) => {
    if (new URL(request.url).search) throw new Fault('invalid_request')
    if (request.headers.has('authorization')) throw new Fault('forbidden')
    if (!request.headers.get('X-Crawl-Session') || !request.headers.get('X-Crawl-Access'))
      throw new Fault('forbidden')
  }
  return new Hono()
    .post(
      '/api/v1/workspaces/:workspaceId/adopt-check',
      validator('json', (raw) => input(CheckTarget, raw)),
      async (c) => {
        guard(c.req.raw)
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        const { number } = c.req.valid('json')
        return respond(c, CheckAdopted, await service.adopt(await actor(c.req.raw), site, number), 200)
      },
    )
    .basePath('/api/v1/organizations/:organizationId/checks')
    .use('*', async (c, next) => {
      guard(c.req.raw)
      await next()
    })
    .post(
      '/terms',
      validator('json', (raw) => input(CheckTermsQuery, raw)),
      async (c) =>
        respond(
          c,
          CheckTerms,
          await service.terms(
            await actor(c.req.raw),
            team(c.req.param('organizationId')),
            c.req.valid('json').kind,
          ),
          200,
        ),
    )
    .post(
      '/quote',
      validator('json', (raw) => input(CheckRequest, raw)),
      async (c) =>
        respond(
          c,
          CheckOffer,
          await service.quote(
            await actor(c.req.raw),
            team(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/buy',
      validator('json', (raw) => input(CheckPurchase, raw)),
      async (c) =>
        respond(
          c,
          CheckStarted,
          await service.buy(
            await actor(c.req.raw),
            team(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/list',
      validator('json', (raw) => input(CheckQuery, raw)),
      async (c) =>
        respond(
          c,
          CheckList,
          await service.list(
            await actor(c.req.raw),
            team(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/entry',
      validator('json', (raw) => input(CheckNamed, raw)),
      async (c) =>
        respond(
          c,
          CheckEntry,
          await service.entry(
            await actor(c.req.raw),
            team(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/page',
      validator('json', (raw) => input(CheckPageQuery, raw)),
      async (c) =>
        respond(
          c,
          CheckPage,
          await service.page(
            await actor(c.req.raw),
            team(c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/stop',
      validator('json', (raw) => input(CheckTarget, raw)),
      async (c) =>
        respond(
          c,
          CheckChanged,
          await service.stop(
            await actor(c.req.raw),
            team(c.req.param('organizationId')),
            c.req.valid('json').number,
          ),
          200,
        ),
    )
    .post(
      '/remove',
      validator('json', (raw) => input(CheckTarget, raw)),
      async (c) =>
        respond(
          c,
          CheckChanged,
          await service.remove(
            await actor(c.req.raw),
            team(c.req.param('organizationId')),
            c.req.valid('json').number,
          ),
          200,
        ),
    )
}

export type DomainCheckApi = ApplyGlobalResponse<
  ReturnType<typeof domainCheckRoutes>,
  { [Status in FailureStatus]: { json: Problem } }
>
