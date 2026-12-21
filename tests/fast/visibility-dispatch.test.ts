import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import {
  dispatchJsonGet,
  dispatchJsonPost,
} from '../../packages/core/src/providers/visibility-normalize.ts'

const refused = { ok: false, issue: 'access', confirmedUnbilled: true }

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
