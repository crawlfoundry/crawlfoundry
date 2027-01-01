import { hc } from 'hono/client'
import type { z } from 'zod'
import type { Site } from '@crawlfoundry/contracts/access'
import {
  ChatList,
  ChatCreated,
  ChatChanged,
  ChatHistory,
  ChatAccepted,
  ChatFigures,
  ChatOffer,
  ChatQuestion,
  ChatUpdate,
  NewChat,
  type ChatCursor,
  type ChatId,
  type ChatTurnId,
  type ChatVote,
} from '@crawlfoundry/contracts/chat'
import type { ChatApi } from '@crawlfoundry/server/chats'
import { read, RequestError } from './api-response.ts'

// Hono writes a single JSON data line per event. Advance only after a complete frame.
async function receive(response: Response, notify: (data: ChatUpdate) => void, signal: AbortSignal) {
  if (!response.ok) {
    await read(Promise.resolve(response), ChatHistory)
    return
  }
  if (!response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream'))
    throw new RequestError('proxy')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += value
      for (;;) {
        const boundary = /\r?\n\r?\n/.exec(buffer)
        if (!boundary) break
        const frame = buffer.slice(0, boundary.index)
        buffer = buffer.slice(boundary.index + boundary[0].length)
        if (!frame.startsWith('data:')) continue
        const event = ChatUpdate.parse(JSON.parse(frame.slice(5)))
        notify(event)
        if (event.type === 'revoked') return
      }
    }
    if (!signal.aborted) throw new RequestError('network')
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export function chatApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<ChatApi>('/', { headers }).api.v1.workspaces[':workspaceId'].chats
  const chat = route[':chat']
  const turn = chat.turns[':turn']
  const param = { workspaceId }
  const at = (chat: ChatId) => ({ workspaceId, chat })
  return {
    list: () => read(route.$get({ param }), ChatList),
    create: (input: z.input<typeof NewChat>) =>
      read(route.$post({ param, json: NewChat.parse(input) }), ChatCreated),
    read: (id: ChatId, signal?: AbortSignal) =>
      read(chat.$get({ param: at(id) }, { init: { signal: signal ?? null } }), ChatHistory),
    quote: (id: ChatId, payWith?: 'wallet') =>
      read(chat.quote.$post({ param: at(id), json: payWith ? { payWith } : {} }), ChatOffer),
    ask: (id: ChatId, question: z.infer<typeof ChatQuestion>) =>
      read(chat.turns.$post({ param: at(id), json: ChatQuestion.parse(question) }), ChatAccepted),
    stop: (id: ChatId, target: ChatTurnId, generation: number) =>
      read(turn.stop.$post({ param: { ...at(id), turn: target }, json: { generation } }), ChatChanged),
    remove: (id: ChatId, emptyOnly = false) =>
      read(chat.delete.$post({ param: at(id), json: emptyOnly ? { emptyOnly } : {} }), ChatChanged),
    vote: (id: ChatId, target: ChatTurnId, json: z.infer<typeof ChatVote>) =>
      read(turn.feedback.$post({ param: { ...at(id), turn: target }, json }), ChatChanged),
    figures: (id: ChatId, target: ChatTurnId, part: number, signal: AbortSignal) =>
      read(
        turn.parts[':part'].figures.$get(
          { param: { ...at(id), turn: target, part: String(part) } },
          { init: { signal } },
        ),
        ChatFigures,
      ),
    stream: async (
      id: ChatId,
      cursor: ChatCursor,
      notify: (event: ChatUpdate) => void,
      signal: AbortSignal,
    ) => {
      let position = cursor
      const deliver = (event: ChatUpdate) => {
        notify(event)
        if (event.type === 'change') position = event.cursor
      }
      // Only reopen the read. A question is never replayed on a dropped connection.
      for (let attempt = 0; !signal.aborted; attempt++) {
        const query = {
          turn: String(position.turn),
          part: String(position.part),
          textLength: String(position.textLength),
        }
        try {
          const response = await chat.stream.$get({ param: at(id), query }, { init: { signal } })
          await receive(response, deliver, signal)
          return
        } catch (error) {
          if (signal.aborted) return
          if (error instanceof RequestError && error.code !== 'network') throw error
          if (attempt === 3) throw new RequestError('network')
          await new Promise<void>((resolve) => window.setTimeout(resolve, 250 * 2 ** attempt))
        }
      }
    },
  }
}
