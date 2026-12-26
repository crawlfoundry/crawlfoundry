import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ComparisonTask,
  ComparisonTaskCreated,
  ConfirmResults,
  OwnPages,
  OwnPagesQuery,
  ResultComparison,
  ResultCourse,
  RestoreResults,
  ResultOrder,
  ResultPage,
  ResultPages,
  ResultPagesQuery,
  ResultQuote,
  ResultsRemoved,
  ResultSubject,
  ResultSubjects,
  ResultWish,
  StartComparison,
} from '@crawlfoundry/contracts/result-pages'
import { Fault } from '@crawlfoundry/core'
import {
  comparisonTask,
  ownPages,
  resultComparison,
  startComparison,
} from '@crawlfoundry/core/result-comparison'
import {
  courseCsv,
  removeResults,
  restoreResults,
  resultCourse,
  resultOrders,
  resultPage,
  resultPages,
  resultsCsv,
} from '@crawlfoundry/core/result-pages'
import type { Services } from '../services.ts'
import { input, respond, respondDownload, type FailureStatus } from '../transport.ts'

// Result pages of any phrase for the signed-in app. Programs use the capabilities instead.
export function resultPageRoutes({ db, actor }: Services, research: Parameters<typeof resultOrders>[1]) {
  const orders = resultOrders(db, research)
  const site = (raw: string | undefined) => input(WorkspaceId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/result-pages')
      .use('*', async (c, next) => {
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        await next()
      })
      .post(
        '/list',
        validator('json', (raw) => input(ResultPagesQuery, raw)),
        async (c) =>
          respond(
            c,
            ResultPages,
            await resultPages(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/page',
        validator('json', (raw) => input(ResultSubject, raw)),
        async (c) =>
          respond(
            c,
            ResultPage,
            await resultPage(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/course',
        validator('json', (raw) => input(ResultSubject, raw)),
        async (c) =>
          respond(
            c,
            ResultCourse,
            await resultCourse(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/course/export',
        validator('json', (raw) => input(ResultSubject, raw)),
        async (c) => {
          const lines = await courseCsv(
            db,
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            c.req.valid('json'),
          )
          return respondDownload(c, {
            name: 'result-course.csv',
            type: 'text/csv; charset=utf-8',
            body: Readable.from(lines),
          })
        },
      )
      // The own page beside the first ten results. Free of charge.
      .post(
        '/comparison',
        validator('json', (raw) => input(ResultSubject, raw)),
        async (c) =>
          respond(
            c,
            ResultComparison,
            await resultComparison(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/comparison/start',
        validator('json', (raw) => input(StartComparison, raw)),
        async (c) =>
          respond(
            c,
            ResultComparison,
            await startComparison(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            202,
          ),
      )
      .post(
        '/comparison/task',
        validator('json', (raw) => input(ComparisonTask, raw)),
        async (c) =>
          respond(
            c,
            ComparisonTaskCreated,
            await comparisonTask(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/own-pages',
        validator('json', (raw) => input(OwnPagesQuery, raw)),
        async (c) =>
          respond(
            c,
            OwnPages,
            await ownPages(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json').search,
            ),
            200,
          ),
      )
      .post(
        '/export',
        validator('json', (raw) => input(ResultSubjects, raw)),
        async (c) => {
          const lines = await resultsCsv(
            db,
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            c.req.valid('json').subjects,
          )
          return respondDownload(c, {
            name: 'result-pages.csv',
            type: 'text/csv; charset=utf-8',
            body: Readable.from(lines),
          })
        },
      )
      // Into the trash for 30 days, and back while the person is still there.
      .post(
        '/remove',
        validator('json', (raw) => input(ResultSubjects, raw)),
        async (c) =>
          respond(
            c,
            ResultsRemoved,
            await removeResults(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json').subjects,
            ),
            200,
          ),
      )
      .post(
        '/restore',
        validator('json', (raw) => input(RestoreResults, raw)),
        async (c) =>
          respond(
            c,
            ResultsRemoved,
            await restoreResults(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json').entries,
            ),
            200,
          ),
      )
      // Free of charge. Freezes the list and its price.
      .post(
        '/quotes',
        validator('json', (raw) => input(ResultWish, raw)),
        async (c) =>
          respond(
            c,
            ResultQuote,
            await orders.quote(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/orders',
        validator('json', (raw) => input(ConfirmResults, raw)),
        async (c) =>
          respond(
            c,
            ResultOrder,
            await orders.confirm(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              input(z.uuid(), c.req.header('Idempotency-Key')),
              c.req.valid('json'),
            ),
            202,
          ),
      )
      .get('/orders/:orderId', async (c) =>
        respond(
          c,
          ResultOrder,
          await orders.order(
            await actor(c.req.raw),
            site(c.req.param('workspaceId')),
            input(z.uuid(), c.req.param('orderId')),
          ),
          200,
        ),
      )
  )
}
export type ResultPagesApi = ApplyGlobalResponse<
  ReturnType<typeof resultPageRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
