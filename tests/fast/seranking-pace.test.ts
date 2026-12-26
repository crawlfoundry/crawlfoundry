import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ProviderResponse,
  type ProviderRequest,
} from '../../packages/core/src/providers/provider-http.ts'
import {
  seRankingBalance,
  seRankingGet,
  seRankingPace,
} from '../../packages/core/src/providers/seranking.ts'

const balance = JSON.stringify({ subscription_info: { status: 'active', units_left: 5 } })
// A clock that jumps. status: what the supplier answers to the next requests.
function supplier(...status: number[]) {
  let at = 0
  const sent: { at: number; key: string | undefined }[] = []
  const pace = seRankingPace({
    now: () => at,
    wait: async (ms) => {
      const until = at + ms
      await Promise.resolve()
      at = Math.max(at, until)
    },
  })
  const send = pace(() => (request: ProviderRequest) => {
    sent.push({ at, key: request.headers?.authorization })
    const code = status.shift()
    return code ? Promise.reject(new ProviderResponse(code)) : Promise.resolve(balance)
  })
  return { sent, send }
}
const paid = (send: ReturnType<typeof supplier>['send'], key: string) =>
  seRankingGet(send, key, 'domain/competitors', new URLSearchParams())

await test('requests of one key start 1.1 seconds apart, whoever sends them', async () => {
  const { sent, send } = supplier()
  await Promise.all([
    seRankingBalance(send, 'one'),
    paid(send, 'one'),
    seRankingBalance(send, 'one'),
    paid(send, 'one'),
  ])
  assert.deepEqual(
    sent.map(({ at }) => at),
    [0, 1100, 2200, 3300],
  )
  // Another key does not wait for the first one.
  await seRankingBalance(send, 'two')
  assert.deepEqual(sent.at(-1), { at: 3300, key: 'Token two' })
})

await test('only the free balance is asked again after 429, twice at most', async () => {
  const once = supplier(429)
  assert.deepEqual(await seRankingBalance(once.send, 'one'), { active: true, left: 5 })
  assert.deepEqual(
    once.sent.map(({ at }) => at),
    [0, 2000],
  )
  const busy = supplier(429, 429, 429, 429)
  await assert.rejects(seRankingBalance(busy.send, 'one'), { status: 429 })
  assert.equal(busy.sent.length, 3)
  const down = supplier(503)
  await assert.rejects(seRankingBalance(down.send, 'one'), { status: 503 })
  assert.equal(down.sent.length, 1)
  const order = supplier(429)
  assert.deepEqual(await paid(order.send, 'one'), { state: 'refused', status: 429 })
  assert.equal(order.sent.length, 1)
})
