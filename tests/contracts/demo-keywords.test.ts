import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { Detail, MutationResult } from '@crawlfoundry/contracts/keywords'
import { KeywordOrder, KeywordOrders, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { campaignBudget, RankCampaign, RankHistory } from '@crawlfoundry/contracts/rank-campaigns'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { confirmation } from '../keyword-orders.ts'

await test('the disposable demo requires a separate opt-in for simulated keyword requests', async () => {
  await using demo = await local({ worker: false })
  const { call } = await featureClient(demo, 'owner')
  const status = KeywordOrders.parse(await ok(await call('keywords/orders')))
  assert.equal(status.enabled, false)
  assert.equal(status.simulated, false)
  assert.throws(() => local({ simulateKeywords: true, providers: { external: true } }))
  assert.throws(() => local({ simulateKeywords: true, worker: false }))
})

await test('the demo server timer and forked sample worker finish a confirmed ranking without manual ticks', async () => {
  await using demo = await local({ simulateKeywords: true })
  const { a, org, foreignOrg } = demo.fixture
  const { call } = await featureClient(demo, 'owner')
  const orders = 'keywords/orders'
  const campaigns = 'keywords/campaigns'
  const status = KeywordOrders.parse(await ok(await call(orders)))
  assert.equal(status.enabled, true)
  assert.equal(status.simulated, true)
  const phrases = ['C++ 100%', 'Roses', 'Tulips', 'Poppies', 'Buttercups', 'Lilies']
  const { ids } = MutationResult.parse(
    await ok(
      await call('keywords/import', {
        market: 'US',
        language: 'en',
        device: 'desktop',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        maximumCents: 0,
        tracked: true,
        entries: phrases.map((phrase) => ({ phrase, topic: null })),
      }),
    ),
  )
  const targets = (version: number) => ids.map((id) => ({ id, version }))
  const quote = async (version: number, kind: KeywordQuote['kind']) =>
    KeywordQuote.parse(
      await ok(
        await call('keywords/quotes', {
          kind,
          targets: targets(version),
          depth: kind === 'metrics' ? null : 10,
          fresh: kind === 'tracking',
        }),
      ),
    )
  // Only HTTP reads while the timer, queue and worker perform the actual transitions.
  async function finished(kind: KeywordOrder['kind']) {
    const deadline = Date.now() + 60000
    do {
      await delay(500)
      const response = await call(orders)
      if (response.status === 409) continue // the worker advanced the workspace revision mid-read
      const { orders: history } = KeywordOrders.parse(await ok(response))
      const entry = history.find((item) => item.kind === kind)
      if (entry?.finishedAt) {
        assert.equal(entry.state, 'completed')
        assert.equal(entry.simulated, true)
        assert.equal(entry.delivered, phrases.length)
        return entry
      }
    } while (Date.now() < deadline)
    assert.fail('Timed out waiting for the simulated ' + kind + ' order')
  }
  const metric = await quote(0, 'metrics')
  assert.equal(metric.simulated, true)
  assert.deepEqual(KeywordOrders.parse(await ok(await call(orders))).orders, [])
  const accepted = await call(orders, confirmation(metric), a, { 'Idempotency-Key': randomUUID() })
  assert.equal(accepted.status, 202)
  assert.equal(KeywordOrder.parse(await accepted.json()).id, metric.id)
  assert.equal((await finished('metrics')).chargedCents, metric.maximumCents)
  assert.equal((await quote(1, 'metrics')).maximumCents, 0)
  const rank = await quote(1, 'tracking')
  assert.equal(rank.simulated, true)
  const offer = confirmation(rank)
  const command = {
    action: 'schedule',
    title: 'Demo',
    firstAt: null,
    cadence: 'daily',
    confirmed: true,
    targets: targets(1),
    offer,
    ...campaignBudget(offer, 1),
  }
  await expectProblem(await call(campaigns, { ...command, confirmed: false }), 400)
  const plan = RankCampaign.parse(await ok(await call(campaigns, command)))
  assert.equal(plan.simulated, true)
  assert.equal(RankCampaign.parse(await ok(await call(campaigns, command))).id, plan.id)
  const done = await finished('tracking')
  assert.equal(done.chargedCents, rank.maximumCents)
  const history = RankHistory.parse(await ok(await call(campaigns + '/' + plan.id + '/runs')))
  assert.deepEqual(history.runs, [{ scheduledAt: plan.firstAt, order: done }])
  assert.deepEqual(history.phrases, phrases)
  const detail = Detail.parse(await ok(await call('keywords/' + ids[0])))
  assert.equal(detail.entry.metrics?.value.volume, 40)
  assert.equal(detail.entry.position?.organic, 3)
  assert.equal(detail.results?.value.results.length, 10)
  assert.equal((await quote(2, 'serp')).maximumCents, 0)
  const db = new Client({ connectionString: demo.urls.migrate })
  await db.connect()
  try {
    const wallet = await db.query(
      'SELECT balance,reserved,price FROM billing.wallet WHERE organization_id IN ($1,$2) ORDER BY organization_id=$1 DESC',
      [org, foreignOrg],
    )
    assert.deepEqual(wallet.rows, [
      { balance: 1000 - metric.maximumCents - rank.maximumCents, reserved: 0, price: 0 },
      { balance: 0, reserved: 0, price: 0 },
    ])
    assert.equal(
      (await db.query("SELECT FROM billing.keyword_journal WHERE entry='reserve'")).rowCount,
      2,
    )
    assert.equal(
      (await db.query("SELECT FROM billing.keyword_journal WHERE entry='capture'")).rowCount,
      2,
    )
  } finally {
    await db.end()
  }
})
