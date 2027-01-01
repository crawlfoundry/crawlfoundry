import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { startAudit } from '@crawlfoundry/core'
import { Timeline } from '@crawlfoundry/contracts/activity'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import { browserBudgetResponse } from '../../apps/server/src/budget-response.ts'
import { VisibilityState } from '@crawlfoundry/contracts/visibility'
import { LinkDataQuote, KeywordDataQuote } from '@crawlfoundry/contracts/data-suppliers'
import { LocalVolumeQuote } from '@crawlfoundry/contracts/local-volume'
import { KeywordOrders, KeywordOrder } from '@crawlfoundry/contracts/keyword-orders'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'
import { orderFixture, confirmation } from '../keyword-orders.ts'
import { standard } from '../setup.ts'

await test('tracking and position failures accept an optional supplier and reject private fields', () => {
  for (const kind of ['tracking', 'serp']) {
    const old = {
      id: randomUUID(),
      organizationId: randomUUID(),
      workspaceId: randomUUID(),
      kind,
      depth: 10,
      channel: 'selfhost',
      simulated: false,
      priceVersion: 1,
      state: 'blocked',
      failure: 'account',
      requested: 1,
      cached: 0,
      delivered: 0,
      maximumCents: 2,
      chargedCents: 0,
      createdAt: 1,
      finishedAt: 2,
      nextCheckAt: null,
      reducedUrls: false,
    }
    assert.ok(!('supplier' in KeywordOrder.parse(old)))
    for (const supplier of ['dataforseo', 'seranking']) {
      const row = { ...old, supplier }
      assert.equal(KeywordOrder.parse(row).supplier, supplier)
      assert.equal(KeywordOrder.safeParse({ ...row, accountId: randomUUID() }).success, false)
    }
    assert.equal(KeywordOrder.safeParse({ ...old, supplier: 'unknown' }).success, false)
  }
})

await test('only authorized, confirmed, current keyword quotes reserve a shared wallet and enqueue once', async () => {
  await using t = await orderFixture()
  const { site, db, user, offer, order, add } = t
  const { a, b, c, org } = site.fixture
  const ask = 'keywords/quotes',
    buy = 'keywords/orders'
  const targets = [...(await add(['Rosen', 'Tulpen'])), ...(await add(['rosen'], 'desktop'))]
  const request = { kind: 'metrics', depth: null, fresh: false, targets }
  // Whoever may edit buys within the own allowance, a reader never does.
  for (const name of ['reader', 'editor']) {
    const status = KeywordOrders.parse(await ok(await (await featureClient(site, name)).call(buy)))
    assert.equal(status.canOrder, name === 'editor')
    assert.deepEqual(status.orders, [])
  }
  await expectProblem(await (await featureClient(site, 'reader')).call(ask, request), 403)
  await expectProblem(await user.call(ask, request, c), 404)
  await expectProblem(await user.call(ask, request, b), 404)
  await expectProblem(await user.call(ask, { ...request, depth: 10 }), 400)
  await expectProblem(
    await user.call(ask, { ...request, targets: targets.map((v) => ({ ...v, version: 2 })) }),
    409,
  )
  const q = await offer(targets)
  assert.equal(q.maximumCents, 3)
  assert.deepEqual(q.breakdown, { request: '0.015', lookup: '0.0075' })
  assert.equal(q.items[0]?.unit, q.items[2]?.unit)
  assert.equal(q.externalUsd, null)
  assert.doesNotMatch(JSON.stringify(q), /eurPerUsd|accountId|Rosen|Tulpen/)
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, 0)
  const consent = confirmation(q)
  const key = randomUUID(),
    headers = { 'Idempotency-Key': key }
  await expectProblem(await user.call(buy, consent), 400)
  await expectProblem(await user.call(buy, { ...consent, confirmed: false }, a, headers), 400)
  await expectProblem(await user.call(buy, consent, b, headers), 409)
  await expectProblem(await user.call(buy, { ...consent, maximumCents: 2 }, a, headers), 409)
  await expectProblem(await user.call(buy, { ...consent, breakdown: q.breakdown }, a, headers), 400)
  const otherSession = await featureClient(site, 'owner')
  await expectProblem(await otherSession.call(buy, consent, a, headers), 409)
  const other = await offer(targets)
  const desktop = await offer(targets.slice(2))
  const phone = await offer(targets.slice(0, 1))
  const results = await Promise.all(
    Array.from({ length: 6 }, async () => {
      const r = await order(q, key)
      assert.equal(r.status, 202)
      return KeywordOrder.parse(await r.json())
    }),
  )
  assert.ok(
    results.every(
      (row) =>
        row.id === q.id && row.state === 'queued' && row.requested === 3 && row.chargedCents === null,
    ),
  )
  await expectProblem(await order(q), 409)
  await expectProblem(await order(other, key), 409)
  await expectProblem(await order(other), 409)
  await expectProblem(await order(desktop), 409)
  await expectProblem(await order(phone), 409)
  const pending = KeywordOrders.parse(await ok(await user.call(buy)))
  assert.deepEqual(pending.orders, [results[0]])
  const timeline = async () => Timeline.parse(await ok(await user.timeline({ category: 'keywords' })))
  const log = await timeline()
  assert.equal(log.total, 1)
  assert.ok(log.rows[0]?.kind === 'keywords' && log.rows[0].simulated)
  assert.equal(log.rows[0].id, results[0]?.id)
  assert.equal(log.rows[0].at, results[0]?.createdAt)
  assert.doesNotMatch(JSON.stringify(log), /Rosen|Tulpen|tags|plan|settled|price|quote|session|receipt/i)
  await db.query(
    "UPDATE app.organization SET disabled_modules=array_append(disabled_modules,'keywords') WHERE id=$1",
    [org],
  )
  assert.equal((await timeline()).total, 0)
  await db.query(
    "UPDATE app.organization SET disabled_modules=array_remove(disabled_modules,'keywords') WHERE id=$1",
    [org],
  )
  const queued = await db.query<{ data: unknown }>(
    "SELECT data FROM pgboss.job WHERE name='keyword-data-v1'",
  )
  assert.deepEqual(queued.rows, [{ data: { v: 1, id: q.id, workspaceId: a, organizationId: org } }])
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, 1)
  const balance = await db.query(
    'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
    [org],
  )
  assert.deepEqual(balance.rows, [{ balance: 1000, reserved: 3 }])

  // Stopping the order: only its workspace, not for a reader, idempotent, nothing charged.
  const stop = 'keywords/orders/' + q.id + '/cancel'
  await expectProblem(await (await featureClient(site, 'reader')).call(stop, {}), 403)
  await expectProblem(await user.call(stop, {}, b), 404)
  await expectProblem(await user.call('keywords/orders/' + randomUUID() + '/cancel', {}), 404)
  const stopped = Cancellation.parse(await ok(await user.call(stop, {})))
  assert.deepEqual(stopped, {
    kind: 'keywords',
    id: q.id,
    state: 'cancelled',
    cancelled: true,
    chargedCents: 0,
    releasedCents: 3,
    heldCents: 0,
  })
  assert.deepEqual(Cancellation.parse(await ok(await user.call(stop, {}))), stopped)
  assert.deepEqual(
    (await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [org])).rows,
    [{ balance: 1000, reserved: 0 }],
  )
})

await test('a running crawl does not hold back a keyword purchase', async () => {
  await using t = await orderFixture()
  const { owner, a } = t.site.fixture
  // Every real website has one place for a running job.
  await t.db.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     VALUES(gen_random_uuid(),'workspace',$1,'jobs','parallel',1)`,
    [a],
  )
  const { operationId } = await startAudit(t.site.db, owner, a, randomUUID(), standard)
  const q = await t.offer(await t.add(['Rosen']))
  const response = await t.order(q)
  assert.equal(response.status, 202)
  const crawl = await t.db.query('SELECT status FROM jobs.operation WHERE id=$1', [operationId])
  assert.deepEqual(crawl.rows, [{ status: 'queued' }])
})

await test('concurrent quotes deduplicate a metric across devices without blocking device-specific ranks', async () => {
  await using t = await orderFixture()
  const { add, offer, order } = t
  const mobile = await add(['Pflanzen'])
  const desktop = await add(['Pflanzen'], 'desktop')
  const requests = await Promise.all([offer(mobile), offer(desktop)])
  const reserved = await Promise.all(requests.map((q) => order(q)))
  assert.deepEqual(reserved.map((r) => r.status).sort(), [202, 409])
  await expectProblem(
    await t.user.call('keywords/quotes', { kind: 'tracking', depth: 10, fresh: false, targets: mobile }),
    400,
  )
  const rank = await offer(mobile, { kind: 'tracking', depth: 10, fresh: true })
  const serp = await offer(desktop, { kind: 'serp', depth: 100 })
  assert.equal((await order(rank)).status, 202)
  assert.equal((await order(serp)).status, 202)
  await expectProblem(await order(await offer(mobile, { kind: 'serp', depth: 100 })), 409)
})

await test('open tabs keep their strict preview fields until they opt in', () => {
  const limit = {
    scope: 'customer',
    period: 'monthly',
    canRaise: false,
    remainingCents: null,
    raise: null,
  }
  const keyword = {
    blocked: 'limit',
    limit,
    first: { blocked: 'limit', limit, quotes: [{ limit: null }] },
  }
  assert.deepEqual(browserBudgetResponse(KeywordDataQuote, keyword), {
    blocked: 'limit',
    first: { quotes: [{}] },
  })
  assert.equal(browserBudgetResponse(KeywordDataQuote, keyword, '1'), keyword)
  const local = { offer: { limit, short: 'limit' } }
  assert.deepEqual(browserBudgetResponse(LocalVolumeQuote, local), { offer: { short: 'limit' } })
  assert.equal(browserBudgetResponse(LocalVolumeQuote, local, '1'), local)
  assert.deepEqual(browserBudgetResponse(LinkDataQuote, { limit: 100, purchase: { limit } }), {
    limit: 100,
  })
  const quote = { blocked: 'limit', limit, affordable: false, limitRemainingCents: null }
  assert.deepEqual(browserBudgetResponse(VisibilityState, { explorationQuote: quote }), {
    explorationQuote: { affordable: false, limitRemainingCents: null },
  })
})
