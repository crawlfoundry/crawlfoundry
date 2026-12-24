// The market service stops while an order is on its way, still being checked or absent.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { importKeywords, keywordOrderService, policy } from '@crawlfoundry/core'
import { cloudKeywordSource, keywordSource } from '@crawlfoundry/core/dataforseo'
import { MarketSupplier, simulatedMarket } from '@crawlfoundry/core/market-supplier'
import type { ProviderRequest, Transport } from '@crawlfoundry/core/providers'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { openDatabase, type Database, type Tx } from '@crawlfoundry/database'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { closeWorker, runCloudWorker, runSupplierWorker } from '@crawlfoundry/worker/run'
import { cloudFixture } from '../cloud-metrics.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { confirmation } from '../keyword-orders.ts'
import { metrics } from '../keyword-supplier.ts'
import { liveSupplier } from '../live-supplier.ts'
import { setup, type TestSystem } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { order, orderKeyword, retry, supplier } from './market-dispatch-fixture.ts'

type Kind = 'keyword' | 'market'
function profile(s: TestSystem) {
  const base = marketSupplier(s, s.fixture.a)
  assert.ok(base.dataforseo)
  // The pace of the account checks is kept per login.
  const login = randomUUID() + '@example.org'
  return { ...base, dataforseo: { ...base.dataforseo, login, keywords: true } }
}

const orders = async (s: TestSystem, kind: Kind) =>
  (
    await s.admin.query<{ id: string; state: string; sent: boolean; settled: boolean }>(
      `SELECT id,state,sent_at IS NOT NULL AS sent,lease_until,settled_at IS NOT NULL AS settled
         FROM jobs.${kind}_order WHERE accepted_at IS NOT NULL`,
    )
  ).rows

// Records what is stored at the moment the service closes its database.
function watchClose(t: TestContext, s: TestSystem, db: Database, kind: Kind) {
  const close = db.close.bind(db)
  const stored: Awaited<ReturnType<typeof orders>>[] = []
  t.mock.method(db, 'close', async () => {
    stored.push(await orders(s, kind))
    await close()
  })
  return stored
}

for (const kind of ['keyword', 'market'] as const) {
  await test(`a ${kind} purchase that left is stored before the database closes`, async (t) => {
    await using s = await setup()
    const config = profile(s)
    if (kind === 'keyword') await orderKeyword(s, config, 'rosen')
    else await order(s, config, 'shop.example')
    await retry(s)
    const [bought] = await orders(s, kind)
    assert.ok(bought)
    const db = await s.worker()
    const stored = watchClose(t, s, db, kind)
    const shutdown = new AbortController()
    const closing = Promise.withResolvers<void>()
    const { send } = supplier()
    const { purchases } = liveSupplier(t, async (request: ProviderRequest) => {
      if (request.method === 'GET') return { after: 1000, body: priceReply() }
      shutdown.abort()
      closing.resolve(closeWorker(db, []))
      // Hold the answer in real time. A service that does not wait closes here.
      await Promise.race([closing.promise, delay(200)])
      const body = kind === 'keyword' ? metrics(request, { cost: 0.01212 }) : await send(request)
      return { after: 12000, body }
    })
    if (kind === 'market') await marketProcessor(db, shutdown.signal, { config }).processOrder(bought.id)
    else {
      const { organizationId, workspaceId } = config
      const job = KeywordDelivery.parse({ id: bought.id, organizationId, workspaceId, v: 1 })
      await processKeywordOrder(db, job, keywordSource(config), shutdown.signal)
    }
    await closing.promise
    assert.equal(stored.length, 1)
    assert.partialDeepStrictEqual(stored[0], [
      { state: kind === 'keyword' ? 'completed' : 'complete', sent: true, settled: true },
    ])
    assert.equal(purchases().length, 1)
  })

  await test(`a ${kind} order that is still being checked is free again and not bought`, async (t) => {
    await using s = await setup()
    const config = profile(s)
    if (kind === 'keyword') await orderKeyword(s, config, 'rosen')
    else await order(s, config, 'shop.example')
    await retry(s)
    const started = Promise.withResolvers<() => Promise<void>>()
    const closing = Promise.withResolvers<void>()
    const { purchases } = liveSupplier(t, async (request: ProviderRequest) => {
      assert.equal(request.method, 'GET')
      const stop = await started.promise
      closing.resolve(stop())
      // The check answers only after the service is gone, so it cannot have delayed the stop.
      await closing.promise
      return { after: 1000, body: priceReply() }
    })
    started.resolve(await runSupplierWorker(await s.worker(), config))
    await closing.promise
    assert.partialDeepStrictEqual(await orders(s, kind), [
      { state: 'queued', sent: false, lease_until: null, settled: false },
    ])
    assert.equal(purchases().length, 0)
  })
}

await test('a restart during the check does not close an order paid from the balance', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await cloudFixture(resources)
  const { app, owner, a, rates, secret, origin, epoch, cash, urls } = cloud
  await cloud.issue('wallet')
  await cloud.issue('app')
  const service = keywordOrderService(app, rates)
  const {
    ids: [id],
  } = await importKeywords(service.db, owner, a, {
    market: 'DE',
    language: 'de',
    device: 'mobile',
    engine: 'google',
    location: null,
    source: 'manual',
    list: null,
    maximumCents: 0,
    tracked: true,
    entries: [{ phrase: 'blumen', topic: null }],
  })
  assert.ok(id)
  const targets = [{ id, version: 0 }]
  const quote = await service.quote(owner, a, { kind: 'metrics', depth: null, targets, fresh: false })
  await service.admit(owner, a, randomUUID(), confirmation(quote))
  const started = Promise.withResolvers<() => Promise<void>>()
  const closing = Promise.withResolvers<void>()
  const send: Transport = async ({ url }) => {
    assert.match(url, /\/user_data$/)
    const stop = await started.promise
    closing.resolve(stop())
    await closing.promise
    return priceReply()
  }
  // The service closes its own connection, the fixture closes the others.
  const db = await openDatabase({
    url: urls.worker,
    role: 'worker',
    epoch,
    policy,
    serviceMode: 'cloud',
  })
  started.resolve(await runCloudWorker(db, cloudKeywordSource(secret, origin, epoch, send)))
  await closing.promise
  const { rows } = await cash.query(
    'SELECT state,failure,sent_at,settled_at,lease_until FROM jobs.keyword_order WHERE id=$1',
    [quote.id],
  )
  assert.deepEqual(rows, [
    { state: 'queued', failure: null, sent_at: null, settled_at: null, lease_until: null },
  ])
})

await test('a gateway order recorded as sent by its claim still leaves when the service stops', async (t) => {
  await using s = await setup()
  const { a, org, customerA } = s.fixture
  const config = MarketSupplier.parse({
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    priceVersion: 1,
    origin: 'https://supplier.example',
    bearer: 'simulated-only-'.repeat(4),
    simulated: true,
    validUntil: Date.now() + 3600000,
    dailyBudgetCents: 1000,
    domainSnapshot: { maximumCents: 7, rows: 100 },
  })
  await s.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [org])
  const id = await order(s, config, 'shop.example')
  await retry(s)
  const db = await s.worker()
  const stored = watchClose(t, s, db, 'market')
  const shutdown = new AbortController()
  const closing = Promise.withResolvers<void>()
  let stopping = false
  // Stops the service right after the transaction that claimed the order.
  const transaction = db.process.bind(db)
  const claimed = async <T>(run: (tx: Tx) => Promise<T>) => {
    const result = await transaction(run)
    if (!stopping && (await orders(s, 'market'))[0]?.sent) {
      stopping = true
      shutdown.abort()
      closing.resolve(closeWorker(db, []))
      await Promise.race([closing.promise, delay(200)])
    }
    return result
  }
  t.mock.method(db, 'process', claimed)
  const answer = simulatedMarket(config)
  const methods: (string | undefined)[] = []
  const send: Transport = (request) => {
    assert.ok(stopping)
    methods.push(request.method)
    return answer(request)
  }
  await marketProcessor(db, shutdown.signal, { config, send }).processOrder(id)
  await closing.promise
  assert.deepEqual(methods, ['POST'])
  assert.equal(stored.length, 1)
  assert.partialDeepStrictEqual(stored[0], [{ state: 'complete', sent: true, settled: true }])
})

await test('without a purchase the stop ends other work after its own patience', async (t) => {
  await using s = await setup()
  const db = await s.worker()
  const close = t.mock.method(db, 'close')
  const never = new Promise<void>(() => undefined)
  await closeWorker(db, [never], 50)
  assert.equal(close.mock.callCount(), 1)
})
