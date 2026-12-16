import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { Signal } from '@crawlfoundry/contracts/access'
import { Fault, signal } from '@crawlfoundry/core'
import { checked } from './transport.ts'
import type { Services } from './services.ts'

export async function events(services: Services, options: { interval?: number; listen?: boolean } = {}) {
  type Batch = Map<string, ReturnType<typeof signal>>
  const listeners = new Set<(batch: Batch) => void>()
  const close =
    options.listen === false
      ? async () => {}
      : await services.db.listen(() => {
          // Share the read only across tabs of this session for this single
          // notification. Never reuse it for a heartbeat or a later change.
          const batch: Batch = new Map()
          for (const send of listeners) send(batch)
        })
  return {
    close,
    async stream(c: Context) {
      const actor = await services.actor(c.req.raw)
      if (actor.kind !== 'session') throw new Fault('forbidden')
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
            const read = batch?.get(key) ?? signal(services.db, actor)
            batch?.set(key, read)
            const event = checked(Signal, await read.finally(() => batch?.delete(key)))
            if (event.type === 'revision') {
              const fingerprint = JSON.stringify([
                event.orgAccess,
                event.versions.map((v) => [v.workspaceId, v.accessRevision]),
              ])
              if (access !== undefined && access !== fingerprint) throw new Error('Access changed')
              access = fingerprint
            }
            const data = JSON.stringify(event)
            if (!closed && (heartbeat || last !== data)) {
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
