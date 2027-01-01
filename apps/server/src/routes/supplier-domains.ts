import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ConfirmDomainData,
  DomainData,
  DomainDataOrder,
  DomainDataOrders,
  DomainDataQuery,
  DomainDataQuote,
  DomainDataQuoteRequest,
} from '@crawlfoundry/contracts/data-suppliers'
import { DomainKeywordQuery, DomainKeywords } from '@crawlfoundry/contracts/domain-insights'
import { Fault } from '@crawlfoundry/core'
import { domainInsightService } from '@crawlfoundry/core/domain-insights'
import { supplierDomainService } from '@crawlfoundry/core/domain-profile'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

const LostQuery = z.strictObject({
  domain: DomainKeywordQuery.shape.domain,
  market: DomainKeywordQuery.shape.market,
  limit: DomainKeywordQuery.shape.limit,
  cursor: DomainKeywordQuery.shape.cursor,
})

export function supplierDomainRoutes({ actor, db }: Services) {
  const orders = supplierDomainService(db)
  const insights = domainInsightService(db)
  const session = sessionOnly(actor)
  const site = (raw: string) => input(WorkspaceId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/domains')
      .post(
        '/lost-keywords',
        validator('json', (raw) => input(LostQuery, raw)),
        async (c) =>
          respond(
            c,
            DomainKeywords,
            await insights.keywords(await session(c.req.raw), site(c.req.param('workspaceId')), {
              ...c.req.valid('json'),
              state: 'lost',
            }),
            200,
          ),
      )
      .post(
        '/quotes/data',
        validator('json', (raw) => input(DomainDataQuoteRequest, raw)),
        async (c) =>
          respond(
            c,
            DomainDataQuote,
            await orders.quote(
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/orders/data',
        validator('json', (raw) => input(ConfirmDomainData, raw)),
        async (c) =>
          respond(
            c,
            DomainDataOrder,
            await orders.confirm(
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              input(z.uuid(), c.req.header('Idempotency-Key')),
              c.req.valid('json'),
            ),
            202,
          ),
      )
      .get('/orders/data', async (c) =>
        respond(
          c,
          DomainDataOrders,
          await orders.list(await session(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      // Only names the query for the browser. It is read once the person is known.
      .get(
        '/data',
        validator('query', (raw) => raw as { domain: string; market: string }),
        async (c) => {
          if (!c.req.header('X-Crawl-Session') || c.req.header('Authorization') !== undefined)
            throw new Fault('forbidden')
          const person = await actor(c.req.raw)
          const query = input(DomainDataQuery, c.req.query())
          return respond(
            c,
            DomainData,
            await insights.supplied(person, site(c.req.param('workspaceId')), query),
            200,
          )
        },
      )
  )
}
export type SupplierDomainApi = ApplyGlobalResponse<
  ReturnType<typeof supplierDomainRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
