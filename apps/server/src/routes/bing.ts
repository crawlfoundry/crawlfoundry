import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  BingConnection,
  BingCourseQuery,
  BingLogin,
  BingReport,
  BingReportQuery,
  BingRowCourse,
  bingSpans,
  BingStart,
} from '@crawlfoundry/contracts/bing'
import { Fault, type BingService } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

const nothing = validator('json', (raw) => input(z.strictObject({}), raw))
// Bing Webmaster Tools for people: the connection and the figures next to Search Console.
export function bingRoutes({ actor }: Services, bing: BingService) {
  const site = (id: string) => input(WorkspaceId, id)
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/bing')
    .use('*', async (c, next) => {
      if (new URL(c.req.url).search) throw new Fault('invalid_request')
      if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
        throw new Fault('forbidden')
      await next()
    })
    .get('/', async (c) =>
      respond(
        c,
        BingConnection,
        await bing.read(await actor(c.req.raw), site(c.req.param('workspaceId'))),
        200,
      ),
    )
    .post(
      '/report',
      validator('json', (raw) => input(BingReportQuery, raw)),
      async (c) =>
        respond(
          c,
          BingReport,
          await bing.summary(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            bingSpans[c.req.valid('json').span],
          ),
          200,
        ),
    )
    .post(
      '/course',
      validator('json', (raw) => input(BingCourseQuery, raw)),
      async (c) => {
        const workspaceId = site(c.req.param('workspaceId'))
        const { kind, name, span } = c.req.valid('json')
        const person = await actor(c.req.raw)
        const weeks = await bing.course(person, workspaceId, kind, name, bingSpans[span])
        return respond(c, BingRowCourse, { workspaceId, weeks }, 200)
      },
    )
    .post('/connect', nothing, async (c) =>
      respond(
        c,
        BingConnection,
        await bing.connect(await actor(c.req.raw), site(c.req.param('workspaceId'))),
        200,
      ),
    )
    .post(
      '/begin',
      validator('json', (raw) => input(BingLogin, raw)),
      async (c) =>
        respond(
          c,
          BingStart,
          await bing.begin(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post('/refresh', nothing, async (c) =>
      respond(
        c,
        BingConnection,
        await bing.refresh(await actor(c.req.raw), site(c.req.param('workspaceId'))),
        200,
      ),
    )
    .post('/disconnect', nothing, async (c) => {
      const person = await actor(c.req.raw)
      const id = site(c.req.param('workspaceId'))
      await bing.disconnect(person, id)
      return respond(c, BingConnection, await bing.read(person, id), 200)
    })
}
export type BingApi = ApplyGlobalResponse<
  ReturnType<typeof bingRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
