import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Fault } from '@crawlfoundry/core'
import type { Database, Principal } from '@crawlfoundry/database'
import { bearer, readerGuard } from '../../apps/server/src/auth.ts'

const key = (digest: string): Principal => ({
  kind: 'mcp',
  digest,
  client: 'desk-agent',
  resource: 'http://127.0.0.1:3100/mcp',
})
const db = {} as Database

await test('a durable key keeps working across simulated hours within its request budget', async () => {
  let clock = 0
  const touched: string[] = []
  const guard = readerGuard(db, {
    limit: 3,
    window: 60000,
    now: () => clock,
    touch: (_db, actor) => {
      if (actor.kind !== 'session') touched.push(actor.digest)
      return Promise.resolve()
    },
  })
  for (let i = 0; i < 3; i++) await guard(key('a'))
  await assert.rejects(
    guard(key('a')),
    (error) => error instanceof Fault && error.code === 'limit_reached',
  )
  // Another key has its own budget.
  await guard(key('b'))
  // Two hours later the same key is accepted again and its use is recorded.
  clock = 2 * 3600000 + 1
  await guard(key('a'))
  assert.deepEqual(touched, ['a', 'b', 'a'])
})

await test('an unknown key is left to the route and never occupies the budget table', async () => {
  let calls = 0
  const guard = readerGuard(db, {
    limit: 1,
    touch: () => {
      calls++
      return Promise.reject(new Fault('unauthorized'))
    },
  })
  // With a budget of one, a tracked key would be refused on the second call.
  for (let i = 0; i < 3; i++) assert.equal((await guard(key('x'))).kind, 'mcp')
  assert.equal(calls, 3)
})

await test('only well-formed keys reach the database', () => {
  const request = (authorization: string) =>
    new Request('http://127.0.0.1:3100/mcp', {
      headers: { authorization, 'x-crawl-client': 'desk-agent' },
    })
  const token = 'cfk_' + 'a'.repeat(64)
  const actor = bearer(request('Bearer ' + token), 'mcp', 'http://127.0.0.1:3100')
  assert.ok(actor.kind === 'mcp' && actor.digest.length === 64 && !actor.digest.includes(token))
  for (const bad of ['Bearer cfk_' + 'a'.repeat(63), 'Bearer xyz_' + 'a'.repeat(64), 'Basic ' + token])
    assert.throws(() => bearer(request(bad), 'mcp', 'http://127.0.0.1:3100'), Fault)
})
