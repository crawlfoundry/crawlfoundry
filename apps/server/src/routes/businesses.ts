import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  AreaRunReport,
  AreaScheduleId,
  AreaLocationQuery,
  AreaLocations,
  MapsReferenceInput,
  MapsResolution,
  LocalBusinessCommand,
  LocalBusinessPage,
} from '@crawlfoundry/contracts/documents'
import { Fault } from '@crawlfoundry/core'
import {
  changeBusiness,
  lastAreaRun,
  readBusinesses,
  resolveBusinessReference,
  searchAreaLocations,
} from '@crawlfoundry/core/local-businesses'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// The places a website follows on Google Maps, and how the last run of a local schedule ended.
export function businessRoutes({ db, actor }: Services) {
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/keywords/businesses')
    .use('*', async (c, next) => {
      if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
        throw new Fault('forbidden')
      if (new URL(c.req.url).search) throw new Fault('invalid_request')
      await next()
    })
    .get('/', async (c) =>
      respond(
        c,
        LocalBusinessPage,
        await readBusinesses(db, await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId'))),
        200,
      ),
    )
    .post(
      '/',
      validator('json', (raw) => input(LocalBusinessCommand, raw)),
      async (c) =>
        respond(
          c,
          LocalBusinessPage,
          await changeBusiness(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/locations',
      validator('json', (raw) => input(AreaLocationQuery, raw)),
      async (c) =>
        respond(
          c,
          AreaLocations,
          await searchAreaLocations(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json').q,
          ),
          200,
        ),
    )
    .post(
      '/resolve',
      validator('json', (raw) => input(MapsReferenceInput, raw)),
      async (c) =>
        respond(
          c,
          MapsResolution,
          await resolveBusinessReference(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json').reference,
          ),
          200,
        ),
    )
    .get('/runs/:schedule', async (c) =>
      respond(
        c,
        AreaRunReport,
        await lastAreaRun(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(AreaScheduleId, c.req.param('schedule')),
        ),
        200,
      ),
    )
}
export type BusinessApi = ApplyGlobalResponse<
  ReturnType<typeof businessRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
