import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { ChatUpdate, chatCursor, type ChatCursor, type ChatHistory } from '@crawlfoundry/contracts/chat'
import { chatFailure } from '@crawlfoundry/core/chats'
import { checked } from './transport.ts'

export type SubscribeChat = (notify: () => void) => () => void

export function chatStream(
  c: Context,
  subscribe: SubscribeChat,
  initial: ChatCursor,
  read: (cursor: ChatCursor) => Promise<ChatHistory>,
) {
  c.header('X-Accel-Buffering', 'no')
  c.header('Cache-Control', 'private, no-store, no-transform')
  // Only a reader of the body ends a stream, and HEAD never has one.
  if (c.req.method === 'HEAD') return c.body(null, 200, { 'Content-Type': 'text/event-stream' })
  return streamSSE(c, async (stream) => {
    let cursor = initial
    let previous: string | undefined
    let pending = false
    let busy = false
    let closed = false
    let heartbeat = false
    const { promise, resolve } = Promise.withResolvers<void>()
    const finish = () => {
      closed = true
      resolve()
    }
    const write = (event: ChatUpdate) =>
      stream.writeSSE({ data: JSON.stringify(checked(ChatUpdate, event)) })
    const update = async () => {
      pending = true
      if (busy || closed) return
      busy = true
      try {
        while (pending && !closed) {
          pending = false
          const history = await read(cursor)
          // A notification during this snapshot could have removed access.
          if (pending || closed) continue
          const state = JSON.stringify([history.chat.lastAt, history.turns])
          if (history.parts.length || state !== previous) {
            cursor = chatCursor(history, cursor)
            previous = state
            await write({ type: 'change', history, cursor })
          } else if (heartbeat) await write({ type: 'heartbeat' })
          heartbeat = false
        }
      } catch (error) {
        if (!closed) await write({ type: 'revoked', reason: chatFailure(error) ?? 'unavailable' })
        finish()
      } finally {
        busy = false
      }
    }
    const send = () => {
      update().catch(finish)
    }
    const unsubscribe = subscribe(send)
    // Poll as a fallback if LISTEN is unavailable. No event for an unchanged snapshot.
    const poll = setInterval(send, 2000)
    const timer = setInterval(() => {
      heartbeat = true
      send()
    }, 15000)
    stream.onAbort(finish)
    send()
    try {
      await promise
    } finally {
      clearInterval(timer)
      clearInterval(poll)
      unsubscribe()
    }
  })
}
