import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { PlacePage, PlaceQuery, RequestPlaces } from '@crawlfoundry/contracts/market-places'
import { Fault } from '@crawlfoundry/core'
import { findPlaces, requestPlaces, type HasAccount } from '@crawlfoundry/core/market-places'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// The choice of a town for Maps, rankings and local search volume. It stands before the
// keyword routes, which accept no query string.
export function placeRoutes({ db, actor }: Services, hasAccount: HasAccount) {
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/keywords/places')
      .use('*', async (c, next) => {
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        await next()
      })
      .get(
        '/',
        validator('query', (raw) => input(PlaceQuery, raw)),
        async (c) =>
          respond(
            c,
            PlacePage,
            await findPlaces(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('query'),
              hasAccount,
            ),
            200,
          ),
      )
      // Free of charge. Marks the country, the supplier worker loads its lists.
      .post(
        '/',
        validator('json', (raw) => input(RequestPlaces, raw)),
        async (c) => {
          if (new URL(c.req.url).search) throw new Fault('invalid_request')
          return respond(
            c,
            PlacePage,
            await requestPlaces(
              db,
              await actor(c.req.raw),
              input(WorkspaceId, c.req.param('workspaceId')),
              c.req.valid('json'),
              hasAccount,
            ),
            200,
          )
        },
      )
  )
}
export type PlaceApi = ApplyGlobalResponse<
  ReturnType<typeof placeRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
