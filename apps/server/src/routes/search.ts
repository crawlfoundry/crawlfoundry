import { Hono } from 'hono'
import type { ApplyGlobalResponse } from 'hono/client'
import { validator } from 'hono/validator'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ForgetSearch,
  RecentSearches,
  SearchChanged,
  SearchExtract,
  SearchPage,
  SearchPages,
  SearchQuery,
  SearchResults,
  SearchTarget,
} from '@crawlfoundry/contracts/search'
import { Fault } from '@crawlfoundry/core'
import {
  forgetSearch,
  recentSearches,
  rememberSearch,
  searchExtract,
  searchPages,
  searchWebsite,
} from '@crawlfoundry/core/search'
import { readerGuard } from '../auth.ts'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

export function searchRoutes({ db, actor }: Services) {
  const session = sessionOnly(actor)
  const guard = readerGuard(db, { sessions: true, limit: 5, window: 1000 })
  const site = (value: string | undefined) => input(WorkspaceId, value)
  async function person(request: Request) {
    const current = await session(request)
    if (current.kind !== 'session' || !current.expectedAccess) throw new Fault('forbidden')
    return current
  }
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/search')
    .post(
      '/',
      validator('json', (raw) => input(SearchQuery, raw)),
      async (c) => {
        const current = await guard(await person(c.req.raw))
        const data = await searchWebsite(
          db,
          current,
          site(c.req.param('workspaceId')),
          c.req.valid('json'),
        )
        return respond(c, SearchResults, data, 200)
      },
    )
    .post(
      '/pages',
      validator('json', (raw) => input(SearchPage, raw)),
      async (c) => {
        const current = await guard(await person(c.req.raw))
        const data = await searchPages(
          db,
          current,
          site(c.req.param('workspaceId')),
          c.req.valid('json'),
        )
        return respond(c, SearchPages, data, 200)
      },
    )
    .get('/recent', async (c) => {
      const data = await recentSearches(db, await person(c.req.raw), site(c.req.param('workspaceId')))
      return respond(c, RecentSearches, data, 200)
    })
    .get('/recent/export', async (c) => {
      const data = await searchExtract(db, await person(c.req.raw), site(c.req.param('workspaceId')))
      return respond(c, SearchExtract, data, 200)
    })
    .post(
      '/open',
      validator('json', (raw) => input(SearchTarget, raw)),
      async (c) => {
        const data = await rememberSearch(
          db,
          await person(c.req.raw),
          site(c.req.param('workspaceId')),
          c.req.valid('json'),
        )
        return respond(c, SearchChanged, data, 200)
      },
    )
    .post(
      '/forget',
      validator('json', (raw) => input(ForgetSearch, raw)),
      async (c) => {
        const data = await forgetSearch(
          db,
          await person(c.req.raw),
          site(c.req.param('workspaceId')),
          c.req.valid('json'),
        )
        return respond(c, SearchChanged, data, 200)
      },
    )
}

export type SearchApi = ApplyGlobalResponse<
  ReturnType<typeof searchRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
