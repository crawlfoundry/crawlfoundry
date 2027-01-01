import { Hono, type Context, type Next } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, OrganizationId, type Problem } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  ReportPreview,
  AnswerQuery,
  ReportAnswers,
  ReportReply,
  ReplyState,
  ReportSchedule,
  ScheduleCommand,
  ReleaseState,
  ReleaseCommand,
  SharedReport,
  SharedReportKey,
  SharedReportsQuery,
  SharedReportIndex,
} from '@crawlfoundry/contracts/shared-reports'
import { sharedReports, Fault } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

async function authenticated(c: Context, next: Next) {
  if (new URL(c.req.url).search) throw new Fault('invalid_request')
  if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access')) throw new Fault('forbidden')
  await next()
}

export function sharedReportRoutes({ db, actor }: Services) {
  const manage = new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/report-release')
    .use('*', authenticated)
    .post(
      '/answers',
      validator('json', (raw) => input(AnswerQuery, raw)),
      async (c) =>
        respond(
          c,
          ReportAnswers,
          await sharedReports.answers(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json').ids,
          ),
          200,
        ),
    )
    .get('/:id/preview', async (c) =>
      respond(
        c,
        ReportPreview,
        await sharedReports.preview(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(DocumentId, c.req.param('id')),
        ),
        200,
      ),
    )
    .get('/:id', async (c) =>
      respond(
        c,
        ReleaseState,
        await sharedReports.state(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(DocumentId, c.req.param('id')),
        ),
        200,
      ),
    )
    .post(
      '/',
      validator('json', (raw) => input(ReleaseCommand, raw)),
      async (c) =>
        respond(
          c,
          ReleaseState,
          await sharedReports.change(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
  const schedules = new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/report-schedules')
    .use('*', authenticated)
    .get('/:id', async (c) =>
      respond(
        c,
        ReportSchedule,
        await sharedReports.schedule(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(DocumentId, c.req.param('id')),
        ),
        200,
      ),
    )
    .post(
      '/',
      validator('json', (raw) => input(ScheduleCommand, raw)),
      async (c) =>
        respond(
          c,
          ReportSchedule,
          await sharedReports.changeSchedule(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
  const customer = new Hono()
    .basePath('/api/v1/organizations/:organizationId/shared-reports')
    .use('*', authenticated)
    .post(
      '/browse',
      validator('json', (raw) => input(SharedReportsQuery, raw)),
      async (c) =>
        respond(
          c,
          SharedReportIndex,
          await sharedReports.list(
            db,
            await actor(c.req.raw),
            input(OrganizationId, c.req.param('organizationId')),
            c.req.valid('json').page,
          ),
          200,
        ),
    )
    .post(
      '/:key/reply',
      validator('json', (raw) => input(ReportReply, raw)),
      async (c) =>
        respond(
          c,
          ReplyState,
          await sharedReports.reply(
            db,
            await actor(c.req.raw),
            input(OrganizationId, c.req.param('organizationId')),
            input(SharedReportKey, c.req.param('key')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/:key', async (c) =>
      respond(
        c,
        SharedReport,
        await sharedReports.detail(
          db,
          await actor(c.req.raw),
          input(OrganizationId, c.req.param('organizationId')),
          input(SharedReportKey, c.req.param('key')),
        ),
        200,
      ),
    )
  return new Hono().route('/', manage).route('/', schedules).route('/', customer)
}
export type SharedReportApi = ApplyGlobalResponse<
  ReturnType<typeof sharedReportRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
