import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import {
  ConfirmLocalVolume,
  LocalVolumeOrder,
  LocalVolumeOrders,
  LocalVolumeQuote,
  QuoteLocalVolume,
} from '@crawlfoundry/contracts/local-volume'
import { cancelOrder, Fault } from '@crawlfoundry/core'
import { buyLocalVolume, localVolumeOrders, quoteLocalVolume } from '@crawlfoundry/core/local-volume'
import type { SupplierSource } from '@crawlfoundry/core/market-supplier'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Search volume of one town or region. It stands before the keyword routes like the towns.
export function localVolumeRoutes({ db, actor }: Services, supplier: SupplierSource) {
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/keywords/local-volume')
      .use('*', async (c, next) => {
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        await next()
      })
      // Free of charge. Freezes the list and its price.
      .post(
        '/quotes',
        validator('json', (raw) => input(QuoteLocalVolume, raw)),
        async (c) =>
          respond(
            c,
            LocalVolumeQuote,
            await quoteLocalVolume(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
              supplier,
            ),
            200,
          ),
      )
      .post(
        '/orders',
        validator('json', (raw) => input(ConfirmLocalVolume, raw)),
        async (c) =>
          respond(
            c,
            LocalVolumeOrder,
            await buyLocalVolume(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
              supplier,
            ),
            200,
          ),
      )
      .get('/orders', async (c) =>
        respond(
          c,
          LocalVolumeOrders,
          await localVolumeOrders(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            supplier,
          ),
          200,
        ),
      )
      // Only until it was sent. Nothing left, so nothing is charged.
      .post('/orders/:orderId/cancel', async (c) =>
        respond(
          c,
          Cancellation,
          await cancelOrder(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            'localVolume',
            input(z.uuid(), c.req.param('orderId')),
          ),
          200,
        ),
      )
  )
}
export type LocalVolumeApi = ApplyGlobalResponse<
  ReturnType<typeof localVolumeRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
