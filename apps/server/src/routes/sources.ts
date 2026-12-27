import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  Accepted,
  PublicApproval,
  PublicAudit,
  PublicSchedule,
  PublicStatus,
  RequestKey,
} from '@crawlfoundry/contracts/audit'
import {
  Attach,
  Candidates,
  ConnectResult,
  Disconnect,
  Refresh,
  UpdateRequest,
  DailyChange,
  DailyState,
  UpdateReceipt,
  PeriodRequest,
  PeriodResult,
  SourceState,
  SourceFeature,
  Login,
  Behavior,
  BehaviorQuery,
  VisitorQuery,
  VisitorResult,
  CheckQuery,
  CheckResult,
  VitalPageQuery,
  VitalPageResult,
  RecordedVitalsQuery,
  RecordedVitals,
} from '@crawlfoundry/contracts/sources'
import { LocalClicksLoaded } from '@crawlfoundry/contracts/documents'
import { Fault, type WebsiteSources } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

export function sourceRoutes({ actor }: Services, sources: WebsiteSources) {
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/sources')
    .use('*', async (c, next) => {
      if (new URL(c.req.url).search) throw new Fault('invalid_request')
      if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
        throw new Fault('forbidden')
      await next()
    })
    .get('/public-https', async (c) =>
      respond(
        c,
        PublicStatus,
        await sources.publicStatus(
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
        ),
        200,
      ),
    )
    .post(
      '/public-https/start',
      validator('json', (raw) => input(PublicAudit, raw)),
      async (c) =>
        respond(
          c,
          Accepted,
          await sources.publicStart(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            input(RequestKey, c.req.header('Idempotency-Key')),
            c.req.valid('json'),
            c.req.raw.signal,
          ),
          202,
        ),
    )
    .post(
      '/public-https/schedule',
      validator('json', (raw) => input(PublicSchedule, raw)),
      async (c) =>
        respond(
          c,
          PublicStatus,
          await sources.schedulePublic(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/public-https/revoke',
      validator('json', (raw) => input(PublicApproval, raw)),
      async (c) =>
        respond(
          c,
          PublicStatus,
          await sources.revokePublic(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/:feature', async (c) =>
      respond(
        c,
        SourceState,
        await sources.status(
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          input(SourceFeature, c.req.param('feature')),
        ),
        200,
      ),
    )
    .post(
      '/sites',
      validator('json', (raw) => input(Login, raw)),
      async (c) =>
        respond(
          c,
          Candidates,
          await sources.list(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/connect',
      validator('json', (raw) => input(Attach, raw)),
      async (c) =>
        respond(
          c,
          ConnectResult,
          await sources.connect(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/refresh',
      validator('json', (raw) => input(Refresh, raw)),
      async (c) =>
        respond(
          c,
          SourceState,
          await sources.refresh(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/update',
      validator('json', (raw) => input(UpdateRequest, raw)),
      async (c) =>
        respond(
          c,
          UpdateReceipt,
          await sources.update(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/schedule',
      validator('json', (raw) => input(DailyChange, raw)),
      async (c) =>
        respond(
          c,
          DailyState,
          await sources.schedule(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/disconnect',
      validator('json', (raw) => input(Disconnect, raw)),
      async (c) =>
        respond(
          c,
          SourceState,
          await sources.disconnect(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/period',
      validator('json', (raw) => input(PeriodRequest, raw)),
      async (c) =>
        respond(
          c,
          PeriodResult,
          await sources.period(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post('/local-clicks', async (c) =>
      respond(
        c,
        LocalClicksLoaded,
        await sources.localClicks(
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
        ),
        200,
      ),
    )
    .post(
      '/live',
      validator('json', (raw) => input(VisitorQuery, raw)),
      async (c) =>
        respond(
          c,
          VisitorResult,
          await sources.live(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/verify',
      validator('json', (raw) => input(CheckQuery, raw)),
      async (c) =>
        respond(
          c,
          CheckResult,
          await sources.verify(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/saved-vitals',
      validator('json', (raw) => input(RecordedVitalsQuery, raw)),
      async (c) =>
        respond(
          c,
          RecordedVitals,
          await sources.recordedVitals(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/vitals',
      validator('json', (raw) => input(VitalPageQuery, raw)),
      async (c) =>
        respond(
          c,
          VitalPageResult,
          await sources.pageVitals(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/behavior',
      validator('json', (raw) => input(BehaviorQuery, raw)),
      async (c) =>
        respond(
          c,
          Behavior,
          await sources.behavior(
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
}
export type SourceApi = ApplyGlobalResponse<
  ReturnType<typeof sourceRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
