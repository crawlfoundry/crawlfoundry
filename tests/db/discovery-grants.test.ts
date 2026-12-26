import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { code, overview, world } from './keyword-discovery-fixture.ts'

const related = { kind: 'related', modes: ['related', 'suggestions'], limit: 10 }
const competitor = { kind: 'competitor', domain: 'other.example', limit: 30 }
const charges = `SELECT t.state,t.charged_cents,u.cost_cents,
    (SELECT count(*)::int FROM data.discovery_send s WHERE s.task_id=t.id) sends
  FROM data.discovery_task t LEFT JOIN app.provider_usage u ON u.id=t.id WHERE t.id=$1`

await test('Discovery quotes bind domain permissions, profile revision and operator hold even with stale caches', async () => {
  await using t = await setup()
  await using w = await world(t, { domainRows: 30 })
  const { a, owner } = t.fixture
  await w.start()
  const price = await w.discovery.price(owner, a, 1, { kind: 'competitor', limit: 30 })
  assert.ok(price.maximumCents > 0)
  for (const gapOnly of [false, true]) {
    const blocked = { ...competitor, limit: 31, gapOnly }
    assert.equal(await code(() => w.discovery.quote(owner, a, 1, blocked)), 'not_configured')
    assert.equal(
      await code(() => w.discovery.price(owner, a, 1, { kind: 'competitor', limit: 31, gapOnly })),
      'not_configured',
    )
  }
  const offer = await w.discovery.quote(owner, a, 1, competitor)
  assert.ok(!JSON.stringify(offer).includes('grantId'))
  const spendBefore = await w.discovery.budget(owner, a)
  await t.admin.query("UPDATE app.provider_setting SET version=version+1 WHERE kind='dataforseo'")
  assert.equal(await code(() => w.confirm(owner, a, 1, offer)), 'conflict')
  assert.deepEqual(await w.discovery.budget(owner, a), spendBefore)
  assert.deepEqual((await t.admin.query(charges, [offer.id])).rows, [
    { state: 'quoted', charged_cents: null, cost_cents: null, sends: 0 },
  ])
  assert.equal(await code(() => w.discovery.quote(owner, a, 1, related)), 'not_configured')
  assert.equal(w.supplier.length, 0)
})

await test('a grant replaced during the account check cannot send using cached credentials', async () => {
  await using t = await setup()
  await using w = await world(t, {
    accountCheck: async () => {
      await t.admin.query(
        "UPDATE app.provider_setting SET grant_id=gen_random_uuid() WHERE kind='dataforseo'",
      )
    },
  })
  const { a, owner } = t.fixture
  await w.start()
  const offer = await w.discovery.quote(owner, a, 1, related)
  const order = await w.confirm(owner, a, 1, offer)
  await w.drain()
  assert.equal(w.supplier.length, 1)
  assert.equal(w.posts(), 0)
  assert.deepEqual((await t.admin.query(charges, [order.id])).rows, [
    { state: 'failed', charged_cents: 0, cost_cents: 0, sends: 0 },
  ])
})

await test('removing the profile during delivery preserves the first answer and stops the second purchase', async () => {
  await using t = await setup()
  await using w = await world(t, {
    dataforseo: async (request) => {
      await t.admin.query("DELETE FROM app.provider_setting WHERE kind='dataforseo'")
      return overview(request, ['Bohnenkaffee mit Milch'])
    },
  })
  const { a, owner } = t.fixture
  await w.start()
  const order = await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, related))
  await w.drain()
  assert.equal(w.posts(), 1)
  assert.deepEqual((await t.admin.query(charges, [order.id])).rows, [
    { state: 'partial', charged_cents: 2, cost_cents: 2, sends: 1 },
  ])
  const results = await w.discovery.candidates(owner, a, 1, { pageSize: 200 })
  assert.ok(results.rows.some((row) => row.phrase === 'Bohnenkaffee mit Milch'))
})

await test('an open Discovery acceptance blocks only its own task, including rollback, takeover and the old SQL signature', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, b, owner } = t.fixture
  await w.start(a)
  await w.start(b)
  const first = await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, related))
  const other = await w.confirm(owner, b, 1, await w.discovery.quote(owner, b, 1, { kind: 'metrics' }))
  const lease = randomUUID()
  const claim = await w.worker.process((tx) => store.claim(tx, lease, first.id))
  assert.ok(claim && claim !== 'skipped')
  const plan = z
    .object({
      binding: z.record(z.string(), z.unknown()),
      requests: z.array(z.record(z.string(), z.unknown())),
      maximumUsd: z.array(z.string()),
    })
    .parse(claim.plan)
  const permit = (step: number, maximum = plan.maximumUsd[step]!, request = plan.requests[step]!) =>
    w.worker.process((tx) =>
      store.labsPermission(tx, first.id, lease, step, plan.binding, request, maximum, true),
    )
  assert.equal(
    await w.worker.process((tx) => store.intent(tx, first.id, lease, 0, 0, '0.01')),
    'revoked',
  )
  assert.equal(
    await w.worker.process((tx) =>
      store.labsPermission(tx, other.id, lease, 0, plan.binding, plan.requests[0]!, '0.01', true),
    ),
    'lost',
  )
  assert.equal(await permit(0, '0.001'), 'revoked')
  assert.equal(await permit(0, undefined, plan.requests[1]), 'revoked')
  await assert.rejects(
    w.worker.process(async (tx) => {
      assert.equal(
        await store.labsPermission(
          tx,
          first.id,
          lease,
          0,
          plan.binding,
          plan.requests[0]!,
          plan.maximumUsd[0]!,
          true,
        ),
        'ok',
      )
      throw new Error('forced rollback')
    }),
    /forced rollback/,
  )
  assert.deepEqual((await Promise.all([permit(0), permit(0)])).sort(), ['ok', 'sent'])
  assert.equal(await permit(1), 'sent')
  await w.expire(first.id)
  await w.drain()
  assert.equal(w.posts(), 1)
  assert.deepEqual((await t.admin.query(charges, [first.id])).rows, [
    { state: 'unresolved', charged_cents: 0, cost_cents: 2, sends: 1 },
  ])
  assert.deepEqual((await t.admin.query(charges, [other.id])).rows, [
    { state: 'completed', charged_cents: 2, cost_cents: 2, sends: 1 },
  ])
})
