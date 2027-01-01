import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ConfirmLinkData,
  LinkDataOrder,
  LinkDataOrders,
  LinkDataQuote,
  LinkDataQuoteRequest,
} from '@crawlfoundry/contracts/data-suppliers'
import { ExportFile } from '@crawlfoundry/contracts/exports'
import { LinkData, LinkDataQuery, SuppliedFile } from '@crawlfoundry/contracts/link-report'
import { exportService, exportSources, Fault } from '@crawlfoundry/core'
import { linkDataService } from '@crawlfoundry/core/link-insights'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

export function supplierLinkRoutes({ db, actor }: Services) {
  const service = linkDataService(db)
  const session = sessionOnly(actor)
  const site = (raw: string) => input(WorkspaceId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/links')
      .use('*', async (c, next) => {
        if (
          !c.req.header('X-Crawl-Session') ||
          !c.req.header('X-Crawl-Access') ||
          c.req.header('Authorization')
        )
          throw new Fault('forbidden')
        await next()
      })
      .post(
        '/quotes/data',
        validator('json', (raw) => input(LinkDataQuoteRequest, raw)),
        async (c) => {
          const user = await session(c.req.raw)
          const request = c.req.valid('json')
          const quote = await service.quote(user, site(c.req.param('workspaceId')), request)
          return respond(c, LinkDataQuote, quote, 200)
        },
      )
      .post(
        '/orders/data',
        validator('json', (raw) => input(ConfirmLinkData, raw)),
        async (c) => {
          const user = await session(c.req.raw)
          const key = input(z.uuid(), c.req.header('Idempotency-Key'))
          const consent = c.req.valid('json')
          const order = await service.confirm(user, site(c.req.param('workspaceId')), key, consent)
          return respond(c, LinkDataOrder, order, 202)
        },
      )
      .get('/orders/data', async (c) => {
        const orders = await service.list(await session(c.req.raw), site(c.req.param('workspaceId')))
        return respond(c, LinkDataOrders, orders, 200)
      })
      .post(
        '/export',
        validator('json', (raw) => input(SuppliedFile.required({ listId: true }), raw)),
        async (c) => {
          const user = await session(c.req.raw)
          const id = site(c.req.param('workspaceId'))
          const files = exportService(db, exportSources(db))
          const file = await files.create(user, id, {
            kind: 'backlinks.second_source',
            filter: c.req.valid('json'),
          })
          return respond(c, ExportFile, file, 200)
        },
      )
      // Only names the query for the browser. It is read once the person is known.
      .get(
        '/data',
        validator('query', (raw) => raw as { domain: string; limit?: string; cursor?: string }),
        async (c) => {
          const user = await actor(c.req.raw)
          const query = input(LinkDataQuery, c.req.query())
          const data = await service.read(user, site(c.req.param('workspaceId')), query)
          return respond(c, LinkData, data, 200)
        },
      )
  )
}
export type SupplierLinkApi = ApplyGlobalResponse<
  ReturnType<typeof supplierLinkRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
