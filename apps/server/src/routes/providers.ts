import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import {
  ProgramConsentInput,
  ProviderResult,
  ProviderKind,
  ProviderSettings,
  ProviderSettingsInput,
  ProviderTest,
  RemoveProviderSettings,
  TestProviderSettings,
} from '@crawlfoundry/contracts/provider-settings'
import type { providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { Fault } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

// Shared provider endpoints carry the intended provider separately so that
// a hosted installation can refuse direct credentials before reading a body.
export function hostedProvider(req: Request) {
  const kind = ProviderKind.safeParse(req.headers.get('X-Crawl-Provider'))
  if (!kind.success || kind.data === 'dataforseo' || kind.data === 'seranking')
    throw new Fault('forbidden')
  return kind.data
}

// Only the installation operator reads or changes the external providers.
// The database checks the operator again. Secrets never leave the server.
export function providerRoutes(
  { actor }: Services,
  service: ReturnType<typeof providerSettingsService>,
  hosted = false,
) {
  const session = sessionOnly(actor)
  function permitted(req: Request, raw: unknown) {
    if (
      hosted &&
      (!raw || typeof raw !== 'object' || !('kind' in raw) || raw.kind !== hostedProvider(req))
    )
      throw new Fault('forbidden')
    return raw
  }
  return new Hono()
    .basePath('/api/v1/operator')
    .get('/providers', async (c) =>
      respond(c, ProviderSettings, await service.view(await session(c.req.raw)), 200),
    )
    .post(
      '/providers',
      validator('json', (raw, c) => input(ProviderSettingsInput, permitted(c.req.raw, raw))),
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
      validator('json', (raw, c) => input(TestProviderSettings, permitted(c.req.raw, raw))),
      async (c) =>
        respond(c, ProviderTest, await service.test(await session(c.req.raw), c.req.valid('json')), 200),
    )
    .post(
      '/providers/remove',
      validator('json', (raw, c) => input(RemoveProviderSettings, permitted(c.req.raw, raw))),
      async (c) =>
        respond(
          c,
          ProviderResult,
          await service.remove(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/providers/programs',
      validator('json', (raw) => {
        // Cloud sells the data itself, so its own agreement decides there.
        if (hosted) throw new Fault('forbidden')
        return input(ProgramConsentInput, raw)
      }),
      async (c) =>
        respond(
          c,
          ProviderResult,
          await service.allowPrograms(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
}
export type ProvidersApi = ApplyGlobalResponse<
  ReturnType<typeof providerRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
