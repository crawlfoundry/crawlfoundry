import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  SearchRowPage,
  SearchRowQuery,
  SearchRowSyncRequest,
  SearchRowSyncResult,
} from '@crawlfoundry/contracts/analytics'
import {
  GoogleProvider,
  GoogleRequest,
  OAuthStart,
  AccountList,
  InspectionResult,
  InspectionHistory,
  SitemapResult,
  HistoryRequest,
  Inspect,
  Forget,
  GoogleChange,
  GoogleChoices,
  GoogleChoicesRequest,
  GoogleFind,
  GoogleFound,
} from '@crawlfoundry/contracts/google'
import { Fault, type GoogleAccounts, type GoogleFinder } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

export function googleRoutes({ actor }: Services, google: GoogleAccounts, finder: GoogleFinder) {
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/google')
    .use('*', async (c, next) => {
      if (new URL(c.req.url).search) throw new Fault('invalid_request')
      if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
        throw new Fault('forbidden')
      await next()
    })
    .get('/:provider', async (c) =>
      respond(
        c,
        AccountList,
        await google.list(
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(GoogleProvider, c.req.param('provider')),
        ),
        200,
      ),
    )
    .post(
      '/begin',
      validator('json', (raw) => input(GoogleRequest, raw)),
      async (c) =>
        respond(
          c,
          OAuthStart,
          await google.begin(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/choices',
      validator('json', (raw) => input(GoogleChoicesRequest, raw)),
      async (c) =>
        respond(
          c,
          GoogleChoices,
          await finder.choices(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/find',
      validator('json', (raw) => input(GoogleFind, raw)),
      async (c) =>
        respond(
          c,
          GoogleFound,
          await finder.find(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/change',
      validator('json', (raw) => input(GoogleChange, raw)),
      async (c) =>
        respond(
          c,
          AccountList,
          await google.change(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/forget',
      validator('json', (raw) => input(Forget, raw)),
      async (c) =>
        respond(
          c,
          AccountList,
          await google.forget(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/inspect',
      validator('json', (raw) => input(Inspect, raw)),
      async (c) =>
        respond(
          c,
          InspectionResult,
          await google.inspect(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/sitemaps',
      validator('json', (raw) => input(HistoryRequest, raw)),
      async (c) =>
        respond(
          c,
          SitemapResult,
          await google.sitemaps(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/history',
      validator('json', (raw) => input(HistoryRequest, raw)),
      async (c) =>
        respond(
          c,
          InspectionHistory,
          await google.history(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/search-rows',
      validator('json', (raw) => input(SearchRowQuery, raw)),
      async (c) =>
        respond(
          c,
          SearchRowPage,
          await google.searchRows(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/search-rows/sync',
      validator('json', (raw) => input(SearchRowSyncRequest, raw)),
      async (c) =>
        respond(
          c,
          SearchRowSyncResult,
          await google.syncSearchRows(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
}
export type GoogleApi = ApplyGlobalResponse<
  ReturnType<typeof googleRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
