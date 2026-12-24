import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  BrandQuery,
  KnownBrand,
  AnalysisPrices,
  AnalysisQuery,
  CompetitorAnalysis,
  CompetitorDuel,
  CompetitorPool,
  DuelQuery,
  PriceQuery,
  PoolChange,
  PoolQuery,
  PoolRemoval,
  PoolResult,
} from '@crawlfoundry/contracts/competitors'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { marketPreviewHeader } from '@crawlfoundry/contracts/market-orders'
import { Fault, type KeywordPolicy } from '@crawlfoundry/core'
import { competitorAnalysisService, competitorPoolService } from '@crawlfoundry/core/competitors'
import type { SupplierSource } from '@crawlfoundry/core/market-supplier'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// The competitor pool of one website (docs/competitors.md), shared by rankings,
// the competitor analysis and keyword research. Bodies only, never query
// strings, and only for the signed-in app with its headers.
export function competitorRoutes(
  { actor, db }: Services,
  supplier?: SupplierSource,
  policy?: RateCard | KeywordPolicy,
) {
  const service = competitorPoolService(db)
  const analysis = competitorAnalysisService(db, supplier, policy)
  const site = (raw: string | undefined) => input(WorkspaceId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/competitors')
      .use('*', async (c, next) => {
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        await next()
      })
      // One page of confirmed, suggested or hidden hosts with the counts of all three.
      .post(
        '/pool/list',
        validator('json', (raw) => input(PoolQuery, raw)),
        async (c) =>
          respond(
            c,
            CompetitorPool,
            await service.list(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // A brand name already known for a domain, or null. Free.
      .post(
        '/brand',
        validator('json', (raw) => input(BrandQuery, raw)),
        async (c) =>
          respond(
            c,
            KnownBrand,
            await service.brand(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Puts a host into a state. Needs edit access. A full pool answers 409 limit_reached.
      .put(
        '/pool',
        validator('json', (raw) => input(PoolChange, raw)),
        async (c) =>
          respond(
            c,
            PoolResult,
            await service.change(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Takes a host out of the pool. Needs edit access.
      .delete(
        '/pool',
        validator('json', (raw) => input(PoolRemoval, raw)),
        async (c) =>
          respond(
            c,
            PoolResult,
            await service.remove(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // The own website and the confirmed pool on the rankings measurement of the period.
      .post(
        '/analysis',
        validator('json', (raw) => input(AnalysisQuery, raw)),
        async (c) =>
          respond(
            c,
            CompetitorAnalysis,
            await analysis.analysis(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Two sides of the pool or the own website. Other hosts answer 404.
      .post(
        '/duel',
        validator('json', (raw) => input(DuelQuery, raw)),
        async (c) =>
          respond(
            c,
            CompetitorDuel,
            await analysis.duel(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Binding maximum per market module as a fresh quote would state it. Creates no offer.
      .post(
        '/prices',
        validator('json', (raw) => input(PriceQuery, raw)),
        async (c) =>
          respond(
            c,
            AnalysisPrices,
            await analysis.prices(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
              c.req.header(marketPreviewHeader) === '1',
            ),
            200,
          ),
      )
  )
}
type Routes = ReturnType<typeof competitorRoutes>
export type CompetitorApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
