import { Hono, type Context } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import {
  ChatgptDisconnect,
  ChatgptModels,
  ChatgptStart,
  ChatgptStatus,
} from '@crawlfoundry/contracts/chat'
import { AiChanged, AiSelection, GeminiLink, PersonalAi } from '@crawlfoundry/contracts/ai-payer'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { personalAi } from '@crawlfoundry/core/ai-payer'
import { Fault, addresses } from '@crawlfoundry/core'
import type { chatgptLink } from '@crawlfoundry/core/chatgpt-link'
import type { Services } from '../services.ts'
import { input, respond, respondAppRedirect, sessionOnly } from '../transport.ts'

export function chatgptRoutes(
  { actor }: Services,
  origin: string,
  link: ReturnType<typeof chatgptLink>,
  callbackActor: (headers: Headers) => Promise<Parameters<typeof link.finish>[0]>,
  ai: ReturnType<typeof personalAi>,
  options: () => { ownKey: boolean; connect: boolean },
) {
  function check(c: Context) {
    if (new URL(c.req.url).origin !== origin || c.req.header('Authorization'))
      throw new Fault('forbidden')
  }
  function session(c: Context) {
    check(c)
    return sessionOnly(actor)(c.req.raw)
  }
  const empty = validator('json', (raw) => input(z.strictObject({}), raw))
  return new Hono()
    .get('/api/v1/workspaces/:workspaceId/ai-payer', async (c) =>
      respond(
        c,
        PersonalAi,
        await ai.view(await session(c), input(WorkspaceId, c.req.param('workspaceId')), options()),
        200,
      ),
    )
    .post(
      '/api/v1/account/ai-payer',
      validator('json', (raw) => input(AiSelection, raw)),
      async (c) =>
        respond(c, AiChanged, await ai.choose(await session(c), c.req.valid('json').way), 200),
    )
    .post(
      '/api/v1/account/gemini/connect',
      validator('json', (raw) => input(GeminiLink, raw)),
      async (c) => respond(c, AiChanged, await ai.link(await session(c), c.req.valid('json')), 200),
    )
    .post('/api/v1/account/gemini/disconnect', empty, async (c) =>
      respond(c, AiChanged, await ai.unlink(await session(c)), 200),
    )
    .get('/api/v1/account/chatgpt', async (c) =>
      respond(c, ChatgptStatus, await link.status(await session(c)), 200),
    )
    .post('/api/v1/account/chatgpt/connect', empty, async (c) =>
      respond(c, ChatgptStart, await link.start(await session(c)), 200),
    )
    .get('/api/v1/account/chatgpt/models', async (c) =>
      respond(c, ChatgptModels, await link.models(await session(c)), 200),
    )
    .post('/api/v1/account/chatgpt/disconnect', empty, async (c) =>
      respond(c, ChatgptDisconnect, await link.disconnect(await session(c)), 200),
    )
    .get('/auth/callback', async (c) => {
      c.header('Cache-Control', 'no-store')
      c.header('Referrer-Policy', 'no-referrer')
      check(c)
      if (c.req.method !== 'GET' || !new URL(c.req.url).searchParams.has('state'))
        throw new Fault('invalid_request')
      const person = await callbackActor(c.req.raw.headers)
      const result = await link.finish(person, new URL(c.req.url).searchParams)
      return respondAppRedirect(c, origin, addresses.appPaths.chatgptReturn(result))
    })
}
