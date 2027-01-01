import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { keywordDiscoveryService } from '@crawlfoundry/core'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import { linkedSale } from './connect-linked-fixture.ts'
import { value } from './connect-link-fixture.ts'

await test('question sources need a live share and never reserve or buy', async (context) => {
  await using stack = new AsyncDisposableStack()
  let reads = 0
  const products = ['keywordMetrics', 'organic', 'keywordDiscovery', 'visibility'] as const
  const t = await linkedSale(stack, [...products], ({ method, url }) => {
    assert.equal(method, 'GET')
    assert.ok(url.endsWith('/llm_mentions/locations_and_languages'))
    reads++
    const languages = [{ language_code: 'de', platforms: ['google'] }]
    const result = [{ location_code: 2276, languages }]
    return Promise.resolve(
      JSON.stringify({
        status_code: 20000,
        cost: 0,
        tasks_error: 0,
        tasks_count: 1,
        tasks: [{ status_code: 20000, cost: 0, result }],
      }),
    )
  })
  const { owner, a } = t.own.fixture
  let replacement: string | undefined
  const service = keywordDiscoveryService(t.own.app, {
    profile: () => {
      const profile = t.hub.profile()
      const account = profile.dataforseo
      if (!account) return profile
      return { ...profile, dataforseo: { ...account, grantId: replacement ?? account.grantId } }
    },
    autocomplete: () => undefined,
    meter: installationMeter(t.own.app),
  })
  const read = () => service.questionSources(owner, a, owner)
  const before = await t.wallet()
  const empty = { googleQuestions: false, aiMarkets: [] }
  assert.deepEqual(await service.questionSources(owner, a), { ...empty, googleQuestions: true })
  assert.equal(reads, 0)
  assert.deepEqual(await read(), {
    googleQuestions: true,
    aiMarkets: [{ market: 'DE', language: 'de', platforms: ['google'] }],
  })
  const original = t.wire.line
  const preview = () => service.preview(owner, a, 1, { kind: 'related', modes: ['questions'] })
  t.wire.line = () => Promise.resolve(Response.json({}, { status: 503 }))
  await assert.rejects(preview(), { code: 'unavailable' })
  t.wire.line = () => Promise.reject(new DOMException('timeout', 'TimeoutError'))
  await assert.rejects(preview(), { code: 'unavailable' })
  const clock = Date.now
  let elapsed = 0
  context.mock.method(Date, 'now', () => clock() + elapsed)
  t.wire.line = async (action, forward) => {
    const reply = await original(action, forward)
    elapsed = 15_001
    return reply
  }
  try {
    await assert.rejects(preview(), { code: 'unavailable' })
  } finally {
    context.mock.restoreAll()
  }
  t.wire.line = async (action, forward) => {
    const reply = await original(action, forward)
    replacement = randomUUID()
    return reply
  }
  assert.deepEqual(await read(), empty)
  t.wire.line = original
  replacement = undefined
  const { rows } = await t.own.admin.query<{ monthly_limit: number }>(
    'SELECT monthly_limit::int FROM billing.connect_share WHERE grant_id=$1',
    [t.link],
  )
  const limit = async (cents: number) =>
    t.own.admin.query('UPDATE billing.connect_share SET monthly_limit=$2 WHERE grant_id=$1', [
      t.link,
      cents,
    ])
  await limit(0)
  assert.deepEqual(await read(), empty)
  await limit(rows[0]!.monthly_limit)
  assert.equal((await read()).googleQuestions, true)
  await t.revoke()
  assert.deepEqual(await read(), { ...empty, aiUnavailable: 'unavailable' })
  assert.equal(reads, 1)
  assert.equal(await t.held(), 0)
  assert.deepEqual(await t.wallet(), before)
  assert.equal(await value(t.cloud.admin, 'count(*)::int FROM billing.connect_sale'), 0)
})
