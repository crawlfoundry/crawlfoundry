import { Hono } from 'hono'
import { LocalChange, LocalSetting } from '@crawlfoundry/contracts/chat'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import type { Problem } from '@crawlfoundry/contracts/access'
import {
  ProgramConsentInput,
  GithubSetup,
  GithubHookSetting,
  ProviderSetup,
  ProviderSetups,
  SignInPreview,
  SignInPreviewResult,
  ProviderModelList,
  ProviderModelRequest,
  ProviderResult,
  ProviderKind,
  ProviderSettings,
  ProviderSettingsInput,
  SuggestionSetting,
  SuggestionSwitch,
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
  refreshModels?: () => void,
  github?: Parameters<typeof service.github>[1],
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
    .use('/providers/local-chat', async (_, next) => {
      if (hosted) throw new Fault('forbidden')
      await next()
    })
    .get('/providers/local-chat', async (c) =>
      respond(c, LocalSetting, await service.localChat(await session(c.req.raw)), 200),
    )
    .post(
      '/providers/local-chat',
      validator('json', (raw) => input(LocalChange, raw)),
      async (c) =>
        respond(
          c,
          LocalSetting,
          await service.localChat(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .get('/providers/suggestions', async (c) =>
      respond(c, SuggestionSetting, await service.suggestions(await session(c.req.raw)), 200),
    )
    .post(
      '/providers/suggestions',
      validator('json', (raw) => input(SuggestionSwitch, raw)),
      async (c) =>
        respond(
          c,
          SuggestionSetting,
          await service.suggestions(await session(c.req.raw), c.req.valid('json').enabled),
          200,
        ),
    )
    .post(
      '/github/setup',
      validator('json', (raw) => input(GithubHookSetting, raw)),
      async (c) => {
        const actor = await session(c.req.raw)
        await service.githubHook(actor, c.req.valid('json'))
        return respond(c, GithubSetup, await service.github(actor, github), 200)
      },
    )
    .get('/github/setup', async (c) =>
      respond(c, GithubSetup, await service.github(await session(c.req.raw), github), 200),
    )
    .get('/providers/setup', async (c) =>
      respond(c, ProviderSetups, await service.setups(await session(c.req.raw)), 200),
    )
    .get('/providers/setup/:kind', async (c) =>
      respond(
        c,
        ProviderSetup,
        await service.setup(await session(c.req.raw), input(ProviderKind, c.req.param('kind'))),
        200,
      ),
    )
    .post(
      '/providers/preview',
      validator('json', (raw, c) => input(SignInPreview, permitted(c.req.raw, raw))),
      async (c) =>
        respond(
          c,
          SignInPreviewResult,
          await service.preview(await session(c.req.raw), c.req.valid('json')),
          200,
        ),
    )
    .get(
      '/providers/models',
      validator('query', (raw) => input(ProviderModelRequest, raw)),
      async (c) =>
        respond(
          c,
          ProviderModelList,
          await service.models(await session(c.req.raw), c.req.valid('query').kind),
          200,
        ),
    )
    .post(
      '/providers/models',
      validator('json', (raw, c) => input(ProviderModelRequest, permitted(c.req.raw, raw))),
      async (c) =>
        respond(
          c,
          ProviderModelList,
          await service.models(await session(c.req.raw), c.req.valid('json').kind, true),
          200,
        ),
    )
    .post(
      '/providers',
      validator('json', (raw, c) => input(ProviderSettingsInput, permitted(c.req.raw, raw))),
      async (c) => {
        const input = c.req.valid('json')
        const result = await service.save(await session(c.req.raw), input)
        if (result.ok && input.kind === 'openrouter') refreshModels?.()
        return respond(c, ProviderResult, result, 200)
      },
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
