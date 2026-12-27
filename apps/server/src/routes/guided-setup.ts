import { Hono } from 'hono'
import type { ApplyGlobalResponse } from 'hono/client'
import { validator } from 'hono/validator'
import type { Problem } from '@crawlfoundry/contracts/access'
import { SetupProgress, SetupServices } from '@crawlfoundry/contracts/session'
import { ModuleDefaults, SetModuleDefaults } from '@crawlfoundry/contracts/modules'
import { SetupSources } from '@crawlfoundry/contracts/provider-settings'
import type { guidedSetup } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

export function guidedSetupRoutes({ actor }: Services, guide: ReturnType<typeof guidedSetup>) {
  const session = sessionOnly(actor)
  return new Hono()
    .basePath('/api/v1/operator/setup')
    .get('/', async (c) =>
      respond(c, SetupProgress, await guide.progress(await session(c.req.raw)), 200),
    )
    .post(
      '/',
      validator('json', (raw) => input(SetupProgress, raw)),
      async (c) =>
        respond(
          c,
          SetupProgress,
          await guide.progress(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .get('/modules', async (c) =>
      respond(c, ModuleDefaults, await guide.modules(await session(c.req.raw)), 200),
    )
    .post(
      '/modules',
      validator('json', (raw) => input(SetModuleDefaults, raw)),
      async (c) =>
        respond(
          c,
          ModuleDefaults,
          await guide.modules(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .get('/services', async (c) =>
      respond(c, SetupServices, await guide.services(await session(c.req.raw)), 200),
    )
    .get('/sources', async (c) =>
      respond(c, SetupSources, await guide.sources(await session(c.req.raw)), 200),
    )
}
export type GuidedSetupApi = ApplyGlobalResponse<
  ReturnType<typeof guidedSetupRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
