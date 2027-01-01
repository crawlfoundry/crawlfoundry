import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ComparisonQuery,
  DomainComparison,
  DomainStatus,
  DomainTarget,
  DomainTrends,
  MarketExport,
  MarketExportDecision,
  OpenSurface,
  RecentDomains,
  RecentQuery,
  StatusQuery,
  SurfaceOpened,
  TargetQuery,
  TrendQuery,
  DomainEntities,
  DomainModules,
  DomainObservations,
  DomainProfileLatest,
  DomainTimeline,
  EntityQuery,
  ModulesQuery,
  ObservationQuery,
  ProfilePriceQuery,
  ProfilePrices,
  ProfileQuery,
  TimelineQuery,
} from '@crawlfoundry/contracts/domain-profile'
import { Fault } from '@crawlfoundry/core'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import type { SupplierSource } from '@crawlfoundry/core/market-supplier'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// The enriching domain profile of the customer (docs/domain-profile.md): newest
// figures, time series, merged lists, dated fetches and the newest module per
// domain. Read-only, bodies only, for the signed-in app with its headers.
export function domainProfileRoutes({ actor, db }: Services, supplier?: SupplierSource) {
  const service = domainProfileService(db, supplier)
  const site = (raw: string | undefined) => input(WorkspaceId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/domain-profile')
      .use('*', async (c, next) => {
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        await next()
      })
      .post(
        '/export',
        validator('json', (raw) => input(MarketExport, raw)),
        async (c) =>
          respond(
            c,
            MarketExportDecision,
            await service.exportDecision(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/recent',
        validator('json', (raw) => input(RecentQuery, raw)),
        async (c) =>
          respond(
            c,
            RecentDomains,
            await service.recent(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/latest',
        validator('json', (raw) => input(ProfileQuery, raw)),
        async (c) =>
          respond(
            c,
            DomainProfileLatest,
            await service.latest(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/timeline',
        validator('json', (raw) => input(TimelineQuery, raw)),
        async (c) =>
          respond(
            c,
            DomainTimeline,
            await service.timeline(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/entities',
        validator('json', (raw) => input(EntityQuery, raw)),
        async (c) =>
          respond(
            c,
            DomainEntities,
            await service.entities(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/observations',
        validator('json', (raw) => input(ObservationQuery, raw)),
        async (c) =>
          respond(
            c,
            DomainObservations,
            await service.observations(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Binding maximum per module of the domain overview. Creates no offer.
      .post(
        '/prices',
        validator('json', (raw) => input(ProfilePriceQuery, raw)),
        async (c) =>
          respond(
            c,
            ProfilePrices,
            await service.prices(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // One clear state per module: ready, running, failed with reason or missing with price.
      .post(
        '/status',
        validator('json', (raw) => input(StatusQuery, raw)),
        async (c) =>
          respond(
            c,
            DomainStatus,
            await service.status(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // The domains the overview compares with, with their shared keywords.
      .post(
        '/comparison',
        validator('json', (raw) => input(ComparisonQuery, raw)),
        async (c) =>
          respond(
            c,
            DomainComparison,
            await service.comparison(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Courses of figures over a period from the finest saved series.
      .post(
        '/trends',
        validator('json', (raw) => input(TrendQuery, raw)),
        async (c) =>
          respond(
            c,
            DomainTrends,
            await service.trends(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Records that a surface started its own fetch of the domain.
      .post(
        '/opened',
        validator('json', (raw) => input(OpenSurface, raw)),
        async (c) =>
          respond(
            c,
            SurfaceOpened,
            await service.open(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/modules',
        validator('json', (raw) => input(ModulesQuery, raw)),
        async (c) =>
          respond(
            c,
            DomainModules,
            await service.modules(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/target',
        validator('json', (raw) => input(TargetQuery, raw)),
        async (c) =>
          respond(
            c,
            DomainTarget,
            await service.target(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
  )
}
type Routes = ReturnType<typeof domainProfileRoutes>
export type DomainProfileApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
