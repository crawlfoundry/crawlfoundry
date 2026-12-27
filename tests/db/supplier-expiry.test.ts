import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { buyMarket, importKeywords, keywordOrderService, quoteMarket } from '@crawlfoundry/core'
import { supplierScope, type MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { providerHub, providerKey, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { keywordWork, marketOrders } from '@crawlfoundry/database'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { runInstallationSupplier, runSupplierWorker } from '@crawlfoundry/worker/run'
import { confirmation } from '../keyword-orders.ts'
import { setup, type TestSystem } from '../setup.ts'
import { market, marketSupplier } from './market-channel-fixture.ts'
import { keywords } from './rankings-fixture.ts'

async function marketOrder(t: TestSystem, config: MarketSupplier, domain: string) {
  const { a, owner } = t.fixture
  const day = new Date().toISOString().slice(0, 10)
  const selection = MarketSelection.parse({
    domain,
    kind: 'domainSnapshot',
    from: day,
    to: day,
    page: 1,
    market,
  })
  const q = await quoteMarket(t.app, owner, a, { selection, refresh: true }, config)
  const order = await buyMarket(
    t.app,
    owner,
    a,
    {
      id: q.id,
      confirmed: true,
      maximumCents: q.maximumCents,
      priceVersion: q.priceVersion,
      externalUsd: q.pricing?.externalUsd,
    },
    config,
  )
  assert.equal(order.state, 'queued')
  return q.id
}

await test('starting without the removed account closes only expired orders, even after losing both queue entries', async () => {
  await using t = await setup()
  const { owner, org, a, customerA } = t.fixture
  const db = t.admin
  await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const hub = providerHub(t.app, key)
  const service = providerSettingsService(t.app, key, hub, modelProbe)
  const saved = await service.save(owner, {
    kind: 'dataforseo',
    version: 0,
    secret: randomUUID(),
    settings: {
      login: 'test@studio.example',
      eurPerUsd: '1',
      keywords: true,
      domainRows: 100,
      linkRows: null,
      aiSearch: false,
      dailyLimitCents: 500,
      monthlyLimitCents: 1000,
    },
  })
  assert.ok(saved.ok)
  await hub.refresh()
  const scope = { org, site: a, customer: customerA }
  const config = hub.supplier(scope)
  const rates = hub.rates(scope)
  assert.ok(config && rates)
  const orders = keywordOrderService(t.app, rates)
  const { ids } = await importKeywords(
    t.app,
    owner,
    a,
    keywords(['rosen', 'tulpen', 'nelken'].map((phrase) => ({ phrase, topic: null }))),
  )
  const list = []
  for (const id of ids) {
    const q = await orders.quote(owner, a, {
      kind: 'metrics',
      depth: null,
      targets: [{ id, version: 0 }],
      fresh: true,
    })
    await orders.admit(owner, a, randomUUID(), confirmation(q))
    list.push({ v: 1 as const, id: q.id, workspaceId: a, organizationId: org })
  }
  const [lost, expired, fresh] = list
  assert.ok(lost && expired && fresh && ids[0])
  const sentMarket = await marketOrder(t, config, 'sent.example')
  const expiredMarket = await marketOrder(t, config, 'expired.example')
  const freshMarket = await marketOrder(t, config, 'fresh.example')
  // Only persist the real dispatch markers. There is no supplier transport.
  const worker = await t.worker()
  try {
    const claim = await keywordWork.claim(worker, lost, rates)
    assert.ok(
      claim &&
        (await keywordWork.dispatch(worker, lost, claim.generation, rates, [
          { id: ids[0], tag: 'a'.repeat(64) },
        ])),
    )
    const other = await marketOrders.claim(worker, sentMarket, supplierScope(config))
    assert.ok(other && (await marketOrders.authorizeDispatch(worker, sentMarket, other.generation)))
  } finally {
    await worker.close()
  }
  const admitted = [lost.id, expired.id, fresh.id, sentMarket, expiredMarket, freshMarket]
  const held = async () =>
    (
      await db.query<{ order_id: string }>(`
    SELECT order_id FROM billing.keyword_hold WHERE NOT settled
    UNION SELECT order_id FROM billing.market_hold WHERE NOT settled ORDER BY order_id`)
    ).rows.map((r) => r.order_id)
  assert.deepEqual(await held(), [...admitted].sort())
  await db.query('DELETE FROM pgboss.job WHERE id=ANY($1::uuid[])', [admitted])
  for (const table of ['keyword_order', 'market_order']) {
    await db.query(
      `UPDATE jobs.${table} SET sent_at=sent_at-86400001,lease_until=NULL,next_check_at=1 WHERE sent_at IS NOT NULL`,
    )
    await db.query(
      `UPDATE jobs.${table} SET created_at=1,expires_at=2,next_check_at=1 WHERE id=ANY($1::uuid[])`,
      [[expired.id, expiredMarket]],
    )
  }
  assert.ok((await service.remove(owner, { kind: 'dataforseo', version: 1, confirmed: true })).ok)
  const states = async () =>
    (
      await db.query<{
        id: string
        state: string
        charged: number | null
        dispatched: boolean
        settled: boolean
      }>(`
    SELECT id,state,charged,sent_at IS NOT NULL AS dispatched,settled_at IS NOT NULL AS settled FROM jobs.keyword_order
    UNION ALL SELECT id,state,charged,sent_at IS NOT NULL,settled_at IS NOT NULL FROM jobs.market_order ORDER BY id`)
    ).rows
  const empty = await t.worker()
  const current = providerHub(empty, { providerKey: providerKey(key) })
  await current.refresh()
  assert.equal(current.marketScope(), undefined)
  const settle = async (stop: () => Promise<void>, count: number) => {
    try {
      const timeout = Date.now() + 5000
      while ((await states()).filter((row) => row.settled).length < count && Date.now() < timeout)
        await delay(50)
    } finally {
      await stop()
    }
  }
  await settle(await runInstallationSupplier(empty, current), 4)
  const rows = await states()
  assert.equal(rows.length, admitted.length)
  assert.deepEqual(await held(), [fresh.id, freshMarket].sort())
  for (const id of [expired.id, expiredMarket])
    assert.deepEqual(
      rows.find((r) => r.id === id),
      {
        id,
        state: id === expired.id ? 'blocked' : 'failed',
        charged: 0,
        dispatched: false,
        settled: true,
      },
    )
  for (const id of [lost.id, sentMarket])
    assert.deepEqual(
      rows.find((r) => r.id === id),
      { id, state: 'unresolved', charged: 0, dispatched: true, settled: true },
    )
  for (const id of [fresh.id, freshMarket])
    assert.deepEqual(
      rows.find((r) => r.id === id),
      { id, state: 'queued', charged: null, dispatched: false, settled: false },
    )
  // A file profile can serve market data only. It also has to close an expired
  // keyword hold, without claiming the removed account's open market order.
  await db.query('UPDATE jobs.keyword_order SET created_at=1,expires_at=2,next_check_at=1 WHERE id=$1', [
    fresh.id,
  ])
  await settle(
    await runSupplierWorker(await t.worker(), {
      ...marketSupplier(t, a),
      origin: 'https://supplier.example',
      bearer: randomUUID(),
      dataforseo: undefined,
      simulated: true,
    }),
    5,
  )
  assert.deepEqual(await held(), [freshMarket])
  const next = await states()
  assert.deepEqual(
    next.find((r) => r.id === fresh.id),
    { id: fresh.id, state: 'blocked', charged: 0, dispatched: false, settled: true },
  )
  assert.deepEqual(
    next.filter((r) => r.id !== fresh.id),
    rows.filter((r) => r.id !== fresh.id),
  )
  assert.deepEqual(
    (await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [org])).rows,
    [{ balance: 0, reserved: 0 }],
  )
})

await test('market cleanup still reaches expired orders behind a full page of other live profiles', async () => {
  await using t = await setup()
  const { a } = t.fixture
  const other = marketSupplier(t, a)
  const own = marketSupplier(t, a)
  const foreign = []
  for (let i = 0; i < 17; i++) foreign.push(await marketOrder(t, other, 'other' + i + '.example'))
  const active = await marketOrder(t, own, 'active.example')
  const expired = await marketOrder(t, other, 'expired.example')
  await t.admin.query('UPDATE jobs.market_order SET next_check_at=1 WHERE id=ANY($1::uuid[])', [foreign])
  await t.admin.query('UPDATE jobs.market_order SET created_at=1,expires_at=2 WHERE id=$1', [expired])
  const open = async () =>
    (
      await t.admin.query<Record<string, unknown>>(
        'SELECT id,state,generation,next_check_at,sent_at FROM jobs.market_order WHERE settled_at IS NULL AND id<>$1 ORDER BY id',
        [expired],
      )
    ).rows
  const before = await open()
  assert.equal(before.length, 18)
  const worker = await t.worker()
  try {
    await assert.rejects(t.admin.query('SELECT id FROM jobs.market_due(NULL)'), { code: '42501' })
    const due = await marketOrders.due(worker, supplierScope(own))
    assert.deepEqual(due.map((job) => job.id).sort(), [active, expired].sort())
    const { tick } = marketProcessor(worker, new AbortController().signal, {
      scope: () => undefined,
      resolve: () => assert.fail('an absent account cannot dispatch'),
    })
    await tick()
    await tick()
    assert.deepEqual(await open(), before)
    assert.deepEqual(
      (await t.admin.query('SELECT state,charged FROM jobs.market_order WHERE id=$1', [expired])).rows,
      [{ state: 'failed', charged: 0 }],
    )
    assert.deepEqual(await marketOrders.due(worker, supplierScope(own)), [{ id: active }])
    assert.equal((await marketOrders.due(worker, supplierScope(other))).length, 16)
    // An entire expiry batch must not displace active work or an active lease.
    await t.admin.query(
      'UPDATE jobs.market_order SET created_at=1,expires_at=2 WHERE id=ANY($1::uuid[])',
      [foreign],
    )
    await t.admin.query('UPDATE jobs.market_order SET lease_until=$1 WHERE id=$2', [
      Date.now() + 60000,
      foreign[0],
    ])
    const both = await marketOrders.due(worker, supplierScope(own))
    assert.deepEqual(both.map((j) => j.id).sort(), [...foreign.slice(1), active].sort())
    await tick()
    assert.deepEqual(await marketOrders.due(worker, undefined), [])
    await t.admin.query('UPDATE jobs.market_order SET lease_until=NULL WHERE id=$1', [foreign[0]])
    assert.deepEqual(await marketOrders.due(worker, undefined), [{ id: foreign[0] }])
    await tick()
    assert.deepEqual(
      await open(),
      before.filter((row) => row.id === active),
    )
  } finally {
    await worker.close()
  }
})
