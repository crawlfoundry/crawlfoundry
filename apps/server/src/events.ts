import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { Signal } from '@crawlfoundry/contracts/access'
import { Fault, signal } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { checked } from './transport.ts'
import type { Services } from './services.ts'

export async function events(services: Services, options: { interval?: number; listen?: boolean } = {}) {
  // Leave room in the app pool for interactive requests. Only a broadcast
  // fans out to every session. Initial reads and heartbeats stay independent.
  const waiting: (() => void)[] = []
  let active = 0
  let change = 0
  async function check(actor: Principal, broadcast: boolean) {
    if (broadcast) {
      if (active === 8) await new Promise<void>((ready) => waiting.push(ready))
      else active++
    }
    try {
      const started = change
      return { started, event: checked(Signal, await signal(services.db, actor)) }
    } finally {
      if (broadcast) {
        const next = waiting.shift()
        if (next) next()
        else active--
      }
    }
  }
  type Batch = Map<string, ReturnType<typeof check>>
  const chats = new Set<() => void>()
  const listeners = new Set<(batch: Batch) => void>()
  const close =
    options.listen === false
      ? async () => {}
      : await services.db.listen((payload) => {
          for (const send of chats) send()
          if (payload === 'chat') return
          change++
          // Share the read only across tabs of this session for this single
          // notification. Never reuse it for a heartbeat or a later change.
          const batch: Batch = new Map()
          for (const send of listeners) send(batch)
        })
  return {
    close,
    subscribeChat(send: () => void) {
      chats.add(send)
      return () => chats.delete(send)
    },
    async stream(c: Context) {
      const actor = await services.actor(c.req.raw)
      if (actor.kind !== 'session') throw new Fault('forbidden')
      // Only a reader of the body ends a stream, and HEAD never has one.
      if (c.req.method === 'HEAD') return c.body(null, 200, { 'Content-Type': 'text/event-stream' })
      const key = JSON.stringify([actor.sessionId, actor.subject, actor.expectedAccess])
      c.header('X-Accel-Buffering', 'no')
      return streamSSE(c, async (stream) => {
        let busy = false,
          pending = false,
          closed = false
        let nextBatch: Batch | undefined
        let access: string | undefined,
          last: string | undefined,
          heartbeat = false
        let finish = () => {}
        const done = new Promise<void>((resolve) => {
          finish = resolve
        })
        const update = async (batch?: Batch) => {
          if (closed) return
          if (busy) {
            pending = true
            nextBatch = batch
            return
          }
          busy = true
          do {
            pending = false
            const read = batch?.get(key) ?? check(actor, !!batch)
            batch?.set(key, read)
            const { started, event } = await read.finally(() => batch?.delete(key))
            if (event.type === 'revision') {
              const fingerprint = JSON.stringify([
                event.orgAccess,
                event.versions.map((v) => [v.workspaceId, v.accessRevision]),
              ])
              if (access !== undefined && access !== fingerprint) throw new Error('Access changed')
              access = fingerprint
            }
            const data = JSON.stringify(event)
            // A read started after a queued notification already covers it.
            // A change during the read can revoke access. Never send that
            // snapshot, even if a fresh check is about to follow it.
            if (nextBatch && started === change && !heartbeat) pending = false
            if (!closed && !pending && (heartbeat || last !== data)) {
              last = data
              heartbeat = false
              await stream.writeSSE({ data })
            }
            batch = nextBatch
            nextBatch = undefined
          } while (pending && !closed)
          busy = false
        }
        const send = (batch?: Batch) => {
          update(batch)
            .catch(async () => {
              if (!closed)
                await stream
                  .writeSSE({ data: JSON.stringify(checked(Signal, { type: 'revoked' })) })
                  .catch(() => undefined)
              finish()
            })
            .catch(finish)
        }
        stream.onAbort(finish)
        const timer = setInterval(
          () => {
            heartbeat = true
            send()
          },
          options.interval ?? 25000 + Math.floor(Math.random() * 5000),
        )
        listeners.add(send)
        send()
        try {
          await done
        } finally {
          closed = true
          listeners.delete(send)
          clearInterval(timer)
        }
      })
    },
  }
}
