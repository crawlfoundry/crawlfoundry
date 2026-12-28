import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { visibilityApp, visibilityRuns, type Database } from '@crawlfoundry/database'
import {
  dispatchJsonGet,
  dispatchJsonPost,
} from '../../packages/core/src/providers/visibility-normalize.ts'
import { createVisibilityRegistry } from '../../packages/core/src/providers/visibility.ts'
import { visibilityBatches } from '../../packages/core/src/visibility-batches.ts'

const refused = { ok: false, issue: 'access', confirmedUnbilled: true }

await test('a failed ticket claim still waits for every answer already in flight', async () => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  let claims = 0
  let started = 0
  const db = {
    entry: (work: unknown) => {
      if (
        work === visibilityApp.expire ||
        work === visibilityRuns.settleBatch ||
        work === visibilityRuns.nextReceipt
      )
        return Promise.resolve(null)
      // Two nextBatch/takeAsk pairs, then a failure finding the next batch.
      if (++claims > 4) return Promise.reject(new Error('claim failed'))
      return Promise.resolve({ id: 'run' })
    },
  } as Database
  const batches = visibilityBatches(db, createVisibilityRegistry(), () =>
    ++started === 1 ? first.promise : second.promise,
  )
  await batches.tick(new AbortController().signal)
  let idle = false
  const drained = batches.idle().then(() => {
    idle = true
  })
  await setImmediate()
  assert.equal(claims, 5)
  assert.equal(started, 2)
  assert.equal(idle, false)
  first.resolve()
  await setImmediate()
  assert.equal(idle, false)
  second.resolve()
  await drained
  assert.equal(idle, true)
})

await test('a real loopback POST consumes a one-shot intent exactly once before writing', async () => {
  const events: string[] = []
  await using server = createServer((req, res) => {
    events.push(req.method ?? '')
    req.resume()
    res.end('{"accepted":true}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const socket = server.address()
  assert.ok(socket && typeof socket === 'object')
  const args = { url: 'http://127.0.0.1:' + socket.port, allowLoopback: true, headers: {}, body: {} }
  const authorize = () => Promise.resolve(events.push('intent') === 1)
  assert.deepEqual(await dispatchJsonPost({ ...args, authorize }), {
    ok: true,
    json: { accepted: true },
  })
  assert.deepEqual(await dispatchJsonPost({ ...args, authorize }), refused)
  assert.deepEqual(
    await dispatchJsonPost({ ...args, authorize: () => Promise.reject(new Error('revoked')) }),
    refused,
  )
  assert.deepEqual(events, ['intent', 'POST', 'intent'])
})

await test('JSON transports stop before sending on denial and never repeat an intent', async () => {
  const events: string[] = []
  const args = {
    url: 'https://openrouter.ai/api/v1/responses',
    headers: {},
    body: {},
    send: () => {
      events.push('send')
      return Promise.resolve('{}')
    },
    authorize: () => Promise.resolve(events.push('intent') < 4),
  }
  assert.deepEqual(await dispatchJsonPost(args), { ok: true, json: {} })
  assert.deepEqual(await dispatchJsonGet(args), { ok: true, json: {} })
  assert.deepEqual(await dispatchJsonPost(args), refused)
  assert.deepEqual(await dispatchJsonGet(args), { ok: false })
  assert.deepEqual(events, ['intent', 'send', 'intent', 'send', 'intent', 'intent'])
})
