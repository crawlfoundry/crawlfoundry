import { Hono, type Context } from 'hono'
import type { ApplyGlobalResponse } from 'hono/client'
import { validator } from 'hono/validator'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ChatAccepted,
  ChatChanged,
  ChatCreated,
  ChatCursor,
  ChatFigures,
  ChatPart,
  ChatHistory,
  ChatId,
  ChatList,
  ChatOffer,
  ChatQuestion,
  ChatQuote,
  ChatStop,
  ChatTurnId,
  ChatVote,
  NewChat,
} from '@crawlfoundry/contracts/chat'
import { chatFigures } from '@crawlfoundry/core/chat-figures'
import { chats } from '@crawlfoundry/core/chats'
import { chatStream, type SubscribeChat } from '../chat-stream.ts'
import { knowledge } from '../seo-knowledge.ts'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

const position = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number)
const cursor = z.strictObject({ turn: position, part: position, textLength: position }).pipe(ChatCursor)
const id = (c: Context) => input(ChatId, c.req.param('chat'))
const turn = (c: Context) => input(ChatTurnId, c.req.param('turn'))
const part = (c: Context) => input(position.pipe(ChatPart.shape.number), c.req.param('part'))

export function chatRoutes(
  { db, actor }: Services,
  subscribe: SubscribeChat,
  origin: string,
  localPlan = false,
) {
  const service = async (c: Context, query?: 'validated') =>
    chats(
      db,
      await sessionOnly(actor, query)(c.req.raw),
      input(WorkspaceId, c.req.param('workspaceId')),
      localPlan,
    )
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/chats')
      .get('/', async (c) => respond(c, ChatList, await (await service(c)).list(), 200))
      .post(
        '/',
        validator('json', (raw) => input(NewChat, raw)),
        async (c) => respond(c, ChatCreated, await (await service(c)).create(c.req.valid('json')), 200),
      )
      .get('/:chat', async (c) => respond(c, ChatHistory, await (await service(c)).read(id(c)), 200))
      .post(
        '/:chat/quote',
        validator('json', (raw) => input(ChatQuote, raw)),
        async (c) =>
          respond(c, ChatOffer, await (await service(c)).quote(id(c), c.req.valid('json').payWith), 200),
      )
      .post(
        '/:chat/turns',
        validator('json', (raw) => input(ChatQuestion, raw)),
        async (c) =>
          respond(c, ChatAccepted, await (await service(c)).ask(id(c), c.req.valid('json')), 200),
      )
      .post(
        '/:chat/turns/:turn/stop',
        validator('json', (raw) => input(ChatStop, raw)),
        async (c) =>
          respond(
            c,
            ChatChanged,
            await (await service(c)).stop(id(c), turn(c), c.req.valid('json').generation),
            200,
          ),
      )
      .post(
        '/:chat/turns/:turn/feedback',
        validator('json', (raw) => input(ChatVote, raw)),
        async (c) =>
          respond(
            c,
            ChatChanged,
            await (await service(c)).vote(id(c), turn(c), c.req.valid('json')),
            200,
          ),
      )
      // What a display draws. The query comes from the stored answer, never from the browser.
      .get('/:chat/turns/:turn/parts/:part/figures', async (c) =>
        respond(
          c,
          ChatFigures,
          await chatFigures(
            { db, knowledge, origin },
            await sessionOnly(actor)(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            { chat: id(c), turn: turn(c), number: part(c) },
          ),
          200,
        ),
      )
      .post(
        '/:chat/delete',
        validator('json', (raw) => input(z.strictObject({ emptyOnly: z.boolean().optional() }), raw)),
        async (c) =>
          respond(
            c,
            ChatChanged,
            await (await service(c)).remove(id(c), c.req.valid('json').emptyOnly),
            200,
          ),
      )
      .get(
        '/:chat/stream',
        validator('query', (raw) => input(cursor, raw)),
        async (c) => {
          const current = await service(c, 'validated')
          const target = id(c)
          await current.read(target, c.req.valid('query'))
          return chatStream(c, subscribe, c.req.valid('query'), (at) => current.read(target, at))
        },
      )
  )
}

export type ChatApi = ApplyGlobalResponse<
  ReturnType<typeof chatRoutes>,
  {
    [K in FailureStatus]: { json: Problem }
  }
>
