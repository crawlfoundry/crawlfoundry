import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  creditCents,
  exportReceipt,
  rankingPreview,
  rankingProbe,
} from '../../packages/core/src/ranking-sale.ts'
import { settlement } from '../../packages/core/src/connect-relay/purchase.ts'

const key = randomUUID()
const price = { basis: 'row', credits: 10, eurPer1000Units: '1' } as const
const input = { ...price, account: 'operator', apiKey: key }
const options = { home: '.', confirm: true, channel: 'connect' }
const allow = () => ({ ready: true })

await test('a refused installation or missing Cloud secret stops even the balance lookup', async () => {
  const epoch = randomUUID()
  const text = JSON.stringify({ ...input, maximumCents: 1, validUntil: Date.now() + 60000 })
  let requests = 0
  const send = () => {
    requests++
    return Promise.resolve('[]')
  }
  const deny: Parameters<typeof rankingProbe>[3] = (command) => {
    assert.deepEqual(Object.keys(command).sort(), [
      'accountHash',
      'action',
      'channel',
      'epoch',
      'keyHash',
    ])
    assert.equal(command.action, 'check-ranking-probe')
    assert.equal(command.channel, 'connect')
    assert.equal(command.epoch, epoch)
    assert.ok(!JSON.stringify(command).includes(key))
    return { ready: false }
  }
  const seal = () => assert.fail('Missing signing key')
  await assert.rejects(rankingPreview(epoch, 'connect', text, deny, send), /close sales/)
  await assert.rejects(rankingProbe(epoch, options, text, deny, seal, send), /close sales/)
  await assert.rejects(
    rankingProbe(epoch, options, text, () => ({}), seal, send),
    /close sales/,
  )
  await assert.rejects(
    rankingProbe(epoch, { ...options, channel: 'cloud' }, text, allow, seal, send),
    /Missing signing key/,
  )
  assert.equal(requests, 0)
})

await test('no key, price, valid confirmation or successful paid export means no probe', async () => {
  let sent = 0
  const send = ({ method }: { method?: string }) => {
    if (method === 'GET')
      return Promise.resolve(
        JSON.stringify({ subscription_info: { status: 'active', units_left: 500 } }),
      )
    sent++
    return Promise.resolve('[]')
  }
  const probe = (fields: object) =>
    rankingProbe(
      randomUUID(),
      options,
      JSON.stringify(fields),
      allow,
      () => assert.fail('No installation secret'),
      send,
    )
  const agreed = { ...input, maximumCents: 1, validUntil: Date.now() + 60000 }
  await assert.rejects(probe({ ...agreed, apiKey: undefined }))
  await assert.rejects(probe({ ...agreed, eurPer1000Units: undefined }))
  await assert.rejects(probe({ ...agreed, eurPer1000Units: '0' }))
  await assert.rejects(probe({ ...agreed, validUntil: 1 }))
  await assert.rejects(probe({ ...agreed, maximumCents: 2 }))
  assert.equal(sent, 0)
  const preview = await rankingPreview(
    randomUUID(),
    'connect',
    JSON.stringify(input),
    allow,
    (request) => {
      assert.equal(request.method, 'GET')
      return Promise.resolve(
        JSON.stringify({ subscription_info: { status: 'active', units_left: 500 } }),
      )
    },
  )
  assert.equal(preview.maximumCents, 1)
  assert.ok(!JSON.stringify(preview).includes(key))
  await assert.rejects(probe(agreed))
  assert.equal(sent, 1)
  await assert.rejects(
    rankingProbe(
      randomUUID(),
      options,
      JSON.stringify(agreed),
      allow,
      () => assert.fail('Unexpected key'),
      async ({ method }) =>
        method === 'GET'
          ? send({ method })
          : JSON.stringify([{ keyword: 'berlin', is_data_found: false, volume: 0 }]),
    ),
  )
})

await test('only requested rows count, an export bills once and unproven consumption stays open', () => {
  const request = { source: 'de', keywords: ['holz', 'garten'] }
  const row = { keyword: 'holz', volume: 240, is_data_found: true, private: key }
  const partial = exportReceipt(request, JSON.stringify([row]), price)
  assert.equal(partial?.credits, 10)
  assert.ok(!partial?.answer.includes(key))
  const all = JSON.stringify([row, { keyword: 'garten', is_data_found: false }])
  assert.equal(exportReceipt(request, all, price)?.credits, 20)
  assert.equal(exportReceipt(request, all, { ...price, basis: 'export' })?.credits, 10)
  assert.equal(exportReceipt(request, JSON.stringify([row, row]), price), null)
  assert.equal(exportReceipt(request, JSON.stringify([{ ...row, keyword: 'foreign' }]), price), null)
  assert.equal(exportReceipt(request, '[]', price), null)
  assert.equal(exportReceipt(request, 'unreadable', price), null)
  assert.equal(creditCents('cloud', 100, '1'), 15)
  assert.equal(creditCents('connect', 100, '1'), 14)
  assert.equal(creditCents('cloud', 20, '1'), 3)
})

await test('credits count only for collected answers, whoever ends the order', () => {
  const part = (state: string, served: boolean, usedCredits: number | null) => ({
    ...{ n: 1, state, served, usedCredits, maximumCredits: 1000, costUsd: '0', maximumUsd: '0' },
  })
  const ended = (parts: object[], expired: boolean) => {
    const offer = { supplier: 'seranking', ranking: { ...price, priceVersion: 1, validUntil: 1 } }
    const sale = { offer, maximumCents: 280, parts }
    const { state, chargedCents, supplierCents } = settlement(sale as never, expired)
    return [state, chargedCents, supplierCents]
  }
  for (const expired of [false, true]) {
    assert.deepEqual(ended([part('answered', false, 1000)], expired), ['failed', 0, 100])
    assert.deepEqual(ended([part('answered', true, 1000)], expired), ['completed', 140, 100])
  }
  const mixed = [part('answered', true, 1000), part('lost', false, null)]
  assert.deepEqual(ended(mixed, false), ['completed', 140, 200])
})
