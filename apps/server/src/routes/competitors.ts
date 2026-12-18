import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  CompetitorPool,
  PoolChange,
  PoolQuery,
  PoolRemoval,
  PoolResult,
} from '@crawlfoundry/contracts/competitors'
import { Fault } from '@crawlfoundry/core'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// The competitor pool of one website (docs/competitors.md), shared by rankings,
// the competitor analysis and keyword research. Bodies only, never query
// strings, and only for the signed-in app with its headers.
export function competitorRoutes({ actor, db }: Services) {
  const service = competitorPoolService(db)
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
  )
}
type Routes = ReturnType<typeof competitorRoutes>
export type CompetitorApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
