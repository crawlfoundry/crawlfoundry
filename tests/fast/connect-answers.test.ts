// What an AI answer through Connect does with every reply of the relay. No network, no purchases.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { RefusalReason } from '@crawlfoundry/contracts/connect-link'
import { answerRounding, type VisibilityOffer } from '@crawlfoundry/contracts/visibility'
import type { Client } from '../../packages/core/src/connect-relay/account.ts'
import { answerAccount } from '../../packages/core/src/connect-relay/answers.ts'
import { chatUrl, RelayUnavailable } from '../../packages/core/src/connect-relay/client.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import { apiRoot } from '../../packages/core/src/providers/dataforseo-products.ts'
import { asJson } from '../../packages/core/src/providers/provider-http.ts'
import { createVisibilityRegistry } from '../../packages/core/src/providers/visibility-providers.ts'
import { directPayer } from '../../apps/web/src/visibility-payer.ts'

type Reply = Awaited<ReturnType<Client['part']>>
type Opened = Awaited<ReturnType<Client['open']>>
const place = { operation: randomUUID(), part: 3, usd: '0.5', maximumCents: 100, priceVersion: 2 }
const question = { method: 'POST', url: chatUrl, ...asJson({ model: 'x' }) } as const

function relay(parts: (Reply | Error)[], opened: Opened | Error = { state: 'open' }) {
  const calls: string[] = []
  const client: Pick<Client, 'open' | 'part'> = {
    open: () => {
      calls.push('open')
      return opened instanceof Error ? Promise.reject(opened) : Promise.resolve(opened)
    },
    part: ({ action, part }) => {
      calls.push(action + ' ' + String(part))
      const next = parts.shift()
      assert.ok(next, 'one call too many')
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
    },
  }
  return { calls, account: (clock?: () => number) => answerAccount('', client, clock) }
}
const answered = (answer: string) => ({ state: 'answered' as const, answer, costUsd: '0.0041' })
const refused = (reason: RefusalReason) => ({ state: 'refused' as const, reason })

await test('an answer is sent once and fetched until it is there', async () => {
  const { calls, account } = relay([
    { state: 'pending' },
    { state: 'pending' },
    answered('{"ok":1}'),
    answered('{"ok":2}'),
  ])
  const own = account()
  assert.equal(await own.buy('openrouter', place).send(question), '{"ok":1}')
  await own.buy('openrouter', { ...place, part: 4 }).send(question)
  assert.deepEqual(calls, ['open', 'send 3', 'fetch 3', 'fetch 3', 'send 4'], 'the order opens once')
})

await test('only a certain refusal counts as not bought', async () => {
  for (const [reason, receipt] of [
    ['balance', { limit: 'balance' }],
    ['limit', { limit: 'limit' }],
    ['blocked', { limit: 'blocked' }],
    ['link', { httpStatus: 403 }],
    ['changed', { httpStatus: 400 }],
    ['price', { httpStatus: 429 }],
  ] as const) {
    const line = relay([refused(reason)])
      .account()
      .buy('openrouter', place)
    await assert.rejects(line.send(question))
    assert.deepEqual(line.nothing()?.receipt, receipt, reason)
    const first = relay([], refused(reason))
    const closed = first.account().buy('openrouter', place)
    await assert.rejects(closed.send(question))
    assert.deepEqual(closed.nothing()?.receipt, receipt, reason)
    assert.deepEqual(first.calls, ['open'], 'nothing is sent without an order')
  }
  const failed = relay([{ state: 'failed' }])
    .account()
    .buy('openrouter', place)
  await assert.rejects(failed.send(question))
  assert.ok(failed.nothing())

  const silent = relay([], new RelayUnavailable('no reply')).account().buy('openrouter', place)
  await assert.rejects(silent.send(question))
  assert.ok(silent.nothing(), 'an order that never opened')
  const lost = relay([new RelayUnavailable('no reply')])
    .account()
    .buy('openrouter', place)
  await assert.rejects(lost.send(question))
  assert.equal(lost.nothing(), undefined, 'the request may have been carried out')
  let now = 0
  const slow = relay([{ state: 'pending' }])
    .account(() => (now += 60_000))
    .buy('openrouter', place)
  await assert.rejects(slow.send(question))
  assert.equal(slow.nothing(), undefined, 'still on its way')
})

await test('a missing answer is only read again', async () => {
  const look = (reply: Reply) => {
    const { calls, account } = relay([reply])
    return { calls, line: account().look(place) }
  }
  const found = look(answered('{}'))
  assert.equal(await found.line.send(question), '{}')
  assert.deepEqual(found.calls, ['fetch 3'])
  const unknown = look(refused('unknown'))
  await assert.rejects(unknown.line.send(question))
  assert.ok(unknown.line.nothing())
  const busy = look(refused('busy'))
  await assert.rejects(busy.line.send(question))
  assert.equal(busy.line.nothing(), undefined, 'a refusal to read says nothing about the purchase')
  // Another lookup at the supplier has no counterpart.
  const other = look(refused('unknown'))
  await assert.rejects(other.line.send({ method: 'GET', url: apiRoot + 'serp/id_list' }))
  assert.deepEqual(other.calls, [])
})

await test('the offers name who pays, and only two suppliers can cost one more cent', () => {
  const binding = {
    grantId: randomUUID(),
    version: 2,
    priceVersion: 2,
    validUntil: Date.now() + 86_400_000,
  }
  const key = exportKey(identity().privateKey)
  const secret = JSON.stringify({
    link: randomUUID(),
    installation: randomUUID(),
    epoch: randomUUID(),
    priceVersion: 2,
    key,
  })
  const offers = (google: boolean, models: boolean, own = {}) => {
    const registry = createVisibilityRegistry()
    registry.configure({ ...own, connect: { binding, eurPerUsd: '1.8', google, models, secret } })
    return registry.offersForScope()
  }
  const payer = (lines: VisibilityOffer[]) => directPayer(lines)
  const all = offers(true, true)
  assert.ok(all.length >= 5 && all.every((o) => o.via === 'connect' && o.payer === 'operator'))
  assert.equal(payer(all), 'cnFromFoundry')
  assert.equal(answerRounding(all), 1)
  const google = offers(true, false)
  assert.deepEqual(google.map((o) => o.provider).sort(), ['google_ai_mode', 'google_ai_overview'])
  assert.equal(answerRounding(google), 0)
  const mixed = offers(true, false, { openai: { apiKey: 'simulated-0123456789', eurPerUsd: '1' } })
  assert.equal(mixed.find((o) => o.provider === 'openai')?.via, undefined)
  assert.equal(payer(mixed), 'cnFromBoth')
  assert.equal(payer(mixed.filter((o) => o.provider === 'openai')), 'visOperatorPays')
})
