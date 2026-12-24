// A paid Live answer cannot be fetched again, so only its request may take 35 seconds.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { accountPace, dataAccount } from '../../packages/core/src/providers/dataforseo-client.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { liveSupplier } from '../live-supplier.ts'

const root = 'https://api.dataforseo.com/v3/'
const live = root + 'dataforseo_labs/google/keyword_overview/live'
const permit = () => Promise.resolve(true)

// Every account has its own login, the pace of the checks is kept per login.
function supplier(t: TestContext, seconds: { check?: number; answer?: number }) {
  t.mock.method(accountPace, 'sleep', () => Promise.resolve())
  const network = liveSupplier(t, ({ method }) =>
    method === 'GET'
      ? { after: (seconds.check ?? 1) * 1000, body: priceReply() }
      : { after: (seconds.answer ?? 1) * 1000, body: 'paid answer' },
  )
  const account = dataAccount(
    productionSupplier.parse({
      provider: 'dataforseo',
      organizationId: randomUUID(),
      workspaceId: randomUUID(),
      customerId: randomUUID(),
      grantId: randomUUID(),
      keepCopy: true,
      validUntil: Date.now() + 3600000,
      priceVersion: 1,
      dailyBudgetCents: 500,
      eurPerUsd: '0.95',
      login: randomUUID() + '@example.org',
      password: 'simulation-only',
      keywords: true,
    }),
  )
  return { ...network, account }
}
async function buy(account: ReturnType<typeof supplier>['account']) {
  const submit = await account.prepare('metrics', '0.01212', permit)
  assert.ok(typeof submit === 'function')
  return submit({ method: 'POST', url: live, body: '[{}]' })
}

await test('a Live answer after 12 seconds arrives with a single purchase', async (t) => {
  const { account, purchases } = supplier(t, { answer: 12 })
  assert.equal(await buy(account), 'paid answer')
  assert.deepEqual(purchases(), ['POST ' + live])
})

await test('a Live answer after 36 seconds is given up and not requested again', async (t) => {
  const { account, purchases } = supplier(t, { answer: 36 })
  await assert.rejects(buy(account), { issue: 'unavailable' })
  assert.equal(purchases().length, 1)
})

await test('the free check, posted tasks and receipts keep ten seconds', async (t) => {
  await t.test('check', async (t) => {
    const { account, purchases } = supplier(t, { check: 12 })
    assert.equal(await account.prepare('metrics', '0.01212', permit), 'busy')
    assert.equal(purchases().length, 0)
  })
  await t.test('posted task', async (t) => {
    const { account } = supplier(t, { answer: 12 })
    const submit = await account.prepare('tracking', '0.0006', permit)
    assert.ok(typeof submit === 'function')
    const request = {
      method: 'POST' as const,
      url: root + 'serp/google/organic/task_post',
      body: '[{}]',
    }
    await assert.rejects(submit(request), { issue: 'unavailable' })
  })
  await t.test('receipt', async (t) => {
    const { account } = supplier(t, { answer: 12 })
    const read = account.review('metrics', permit)
    const request = { method: 'POST' as const, url: root + 'dataforseo_labs/id_list', body: '[{}]' }
    await assert.rejects(read(request), { issue: 'unavailable' })
  })
})
