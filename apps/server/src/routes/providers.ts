import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import {
  ProviderResult,
  ProviderSettings,
  ProviderSettingsInput,
  ProviderTest,
  RemoveProviderSettings,
  TestProviderSettings,
} from '@crawlfoundry/contracts/provider-settings'
import { Fault } from '@crawlfoundry/core'
import type { providerSettingsService } from '@crawlfoundry/core/provider-settings'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Only the installation operator reads or changes the external providers.
// The database checks the operator again. Secrets never leave the server.
export function providerRoutes(
  { actor }: Services,
  service: ReturnType<typeof providerSettingsService>,
) {
  function session(request: Request) {
    if (new URL(request.url).search) throw new Fault('invalid_request')
    if (!request.headers.get('X-Crawl-Session') || request.headers.has('Authorization'))
      throw new Fault('forbidden')
    return actor(request)
  }
  return new Hono()
    .basePath('/api/v1/operator')
    .get('/providers', async (c) =>
      respond(c, ProviderSettings, await service.view(await session(c.req.raw)), 200),
    )
    .post(
      '/providers',
      validator('json', (raw) => input(ProviderSettingsInput, raw)),
      async (c) =>
        respond(
          c,
          ProviderResult,
          await service.save(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/providers/test',
      validator('json', (raw) => input(TestProviderSettings, raw)),
      async (c) =>
        respond(c, ProviderTest, await service.test(await session(c.req.raw), c.req.valid('json')), 200),
    )
    .post(
      '/providers/remove',
      validator('json', (raw) => input(RemoveProviderSettings, raw)),
      async (c) =>
        respond(
          c,
          ProviderResult,
          await service.remove(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
}
export type ProvidersApi = ApplyGlobalResponse<
  ReturnType<typeof providerRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
