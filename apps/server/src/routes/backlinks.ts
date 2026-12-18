import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { type z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  BacklinkPrices,
  BacklinkQuery,
  BacklinkTable,
  BacklinkTableQuery,
  BacklinkView,
} from '@crawlfoundry/contracts/backlinks'
import { Fault } from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import type { SupplierSource } from '@crawlfoundry/core/market-supplier'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

const PriceQuery = BacklinkQuery.pick({ domain: true })

// The backlink situation of one domain from saved observations, its tables and
// the prices of a new purchase (docs/backlinks.md). Purchases themselves run
// through the market order routes. Bodies only, for the signed-in app.
export function backlinkRoutes({ actor, db }: Services, supplier?: SupplierSource) {
  const service = backlinkService(db, supplier)
  const site = (raw: string | undefined) => input(WorkspaceId, raw)
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/backlinks')
    .use('*', async (c, next) => {
      if (new URL(c.req.url).search) throw new Fault('invalid_request')
      if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
        throw new Fault('forbidden')
      await next()
    })
    .post(
      '/view',
      validator('json', (raw) => input(BacklinkQuery, raw)),
      async (c) =>
        respond(
          c,
          BacklinkView,
          await service.view(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/table',
      validator('json', (raw) => input(BacklinkTableQuery, raw) as z.input<typeof BacklinkTableQuery>),
      async (c) =>
        respond(
          c,
          BacklinkTable,
          await service.table(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/prices',
      validator('json', (raw) => input(PriceQuery, raw)),
      async (c) =>
        respond(
          c,
          BacklinkPrices,
          await service.prices(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
}
type Routes = ReturnType<typeof backlinkRoutes>
export type BacklinkApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
