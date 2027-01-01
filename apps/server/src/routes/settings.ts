import { ChatAvailability } from '@crawlfoundry/contracts/chat'
import { Connections, RemoveConnection } from '@crawlfoundry/contracts/connections'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  Settings,
  RegisterSite,
  RegisteredSite,
  PreferencePatch,
  AccessRequest,
  Readers,
  Issued,
  Revoke,
  Revoked,
} from '@crawlfoundry/contracts/settings'
import {
  Fault,
  getSettings,
  chatAvailability,
  getConnections,
  removeConnection,
  arrangeOverview,
  getModules,
  changeModule,
  registerSite,
  updateSettings,
  listReaders,
  issueReader,
  revokeReader,
} from '@crawlfoundry/core'
import { ArrangedOverview, ArrangeOverview, Modules, Toggle } from '@crawlfoundry/contracts/modules'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

export function settingsRoutes({ db, actor, applyTrackingPause }: Services, origin: string) {
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/settings')
    .use('*', async (c, next) => {
      if (new URL(c.req.url).search) throw new Fault('invalid_request')
      if (
        c.req.method === 'POST' &&
        (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
      )
        throw new Fault('forbidden')
      await next()
    })
    .get('/', async (c) =>
      respond(
        c,
        Settings,
        await getSettings(db, await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId'))),
        200,
      ),
    )
    .post(
      '/',
      validator('json', (raw) => input(PreferencePatch, raw)),
      async (c) =>
        respond(
          c,
          Settings,
          await updateSettings(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/sites',
      validator('json', (raw) => input(RegisterSite, raw)),
      async (c) =>
        respond(
          c,
          RegisteredSite,
          await registerSite(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/chat', async (c) =>
      respond(
        c,
        ChatAvailability,
        await chatAvailability(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
        ),
        200,
      ),
    )
    .get('/connections', async (c) =>
      respond(
        c,
        Connections,
        await getConnections(db, await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId'))),
        200,
      ),
    )
    .post(
      '/connections/remove',
      validator('json', (raw) => input(RemoveConnection, raw)),
      async (c) =>
        respond(
          c,
          Connections,
          await removeConnection(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/modules', async (c) =>
      respond(
        c,
        Modules,
        await getModules(db, await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId'))),
        200,
      ),
    )
    .post(
      '/modules',
      validator('json', (raw) => input(Toggle, raw)),
      async (c) => {
        const change = c.req.valid('json')
        const result = await changeModule(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
          change,
        )
        if (change.feature === 'monitoring') await applyTrackingPause?.()
        return respond(c, Modules, result, 200)
      },
    )
    .post(
      '/overview',
      validator('json', (raw) => input(ArrangeOverview, raw)),
      async (c) =>
        respond(
          c,
          ArrangedOverview,
          await arrangeOverview(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .get('/readers', async (c) =>
      respond(
        c,
        Readers,
        await listReaders(db, await actor(c.req.raw), input(WorkspaceId, c.req.param('workspaceId'))),
        200,
      ),
    )
    .post(
      '/readers',
      validator('json', (raw) => input(AccessRequest, raw)),
      async (c) =>
        respond(
          c,
          Issued,
          await issueReader(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
            origin,
          ),
          200,
        ),
    )
    .post(
      '/readers/revoke',
      validator('json', (raw) => input(Revoke, raw)),
      async (c) =>
        respond(
          c,
          Revoked,
          await revokeReader(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json').id,
          ),
          200,
        ),
    )
}
export type SettingsApi = ApplyGlobalResponse<
  ReturnType<typeof settingsRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
