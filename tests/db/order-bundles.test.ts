// Everything one click orders is one entry of the order list (order_bundles.sql).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { OrderBundle } from '@crawlfoundry/contracts/market-orders'
import type { OrderQuery } from '@crawlfoundry/contracts/orders'
import { dashboard, ordersAttention, ordersPage } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { order, outage, retry, run, supplier } from './market-dispatch-fixture.ts'

await test('one click with fifty failed reports is one entry, and a retry fills it up', async () => {
  await using t = await setup()
  const { owner, reader } = t.fixture
  const config = { ...marketSupplier(t, t.fixture.a), dailyBudgetCents: 5000 }
  const list = async (query: Partial<OrderQuery> = {}, person: Principal = owner) => {
    const { view } = await dashboard(t.app, person)
    assert.ok(view)
    return ordersPage(t.app, person, { view, ...query })
  }
  const worker = await t.worker()
  try {
    const { send, bought } = supplier()
    const bundle: OrderBundle = { id: randomUUID(), kind: 'competitors' }
    const domains = Array.from({ length: 50 }, (_, i) => 'shop' + i + '.example')
    for (const domain of domains) await order(t, config, domain, bundle)
    const single = await order(t, config, 'single.example')
    const alone = await order(t, config, 'alone.example', { id: randomUUID(), kind: 'domain' })
    assert.deepEqual((await list()).counts, { queued: 3 })

    // Two arrive, then the supplier goes down for good.
    const { processOrder } = run(worker, config, send)
    const { rows: first } = await t.admin.query<{ id: string }>(
      'SELECT id FROM jobs.market_order WHERE bundle_id=$1 ORDER BY accepted_at,id LIMIT 2',
      [bundle.id],
    )
    for (const { id } of [...first, { id: single }, { id: alone }]) await processOrder(id)
    assert.deepEqual((await list()).counts, { running: 1, completed: 2 })
    const down = run(worker, config, supplier(() => outage).send)
    for (let i = 0; i < 12; i++) {
      await down.tick()
      await retry(t)
    }
    const page = await list()
    assert.deepEqual(page.counts, { partial: 1, completed: 2 })
    assert.equal(page.total, 3)
    const [entry] = page.rows
    assert.ok(entry?.kind === 'bundle')
    assert.equal(entry.operationId, bundle.id)
    assert.partialDeepStrictEqual(entry.detail, {
      name: 'competitors',
      domain: null,
      ordered: 50,
      delivered: 2,
      actualUsd: '0.02424',
    })
    assert.equal(entry.detail.parts.length, 50)

    // A filter that fits one part keeps the whole click. A receipt stays one order.
    const found = await list({ term: 'shop7.example' })
    assert.equal(found.total, 1)
    assert.ok(found.rows[0]?.kind === 'bundle' && found.rows[0].detail.ordered === 50)
    assert.equal((await list({ status: 'partial' })).rows.length, 1)
    assert.equal(
      (await list({ receipt: first[0]?.id as OrderQuery['receipt'] })).rows[0]?.kind,
      'domainSnapshot',
    )
    assert.equal((await list({}, reader)).total, 0)

    // What is missing names its click. Ordered again it joins it instead of a new row.
    const { view } = await dashboard(t.app, owner)
    assert.ok(view)
    const { groups } = await ordersAttention(t.app, owner, { view }, config)
    const missing = groups.flatMap((group) => group.reports).filter((item) => item.state === 'open')
    assert.equal(missing.length, 48)
    assert.ok(missing.every((item) => item.bundle?.id === bundle.id))
    for (const item of missing) await order(t, config, item.request.selection.domain, item.bundle)
    assert.partialDeepStrictEqual((await list()).counts, { running: 1, completed: 2 })
    for (let i = 0; i < 12; i++) {
      await retry(t)
      await run(worker, config, send).tick()
    }
    const done = (await list()).rows.find((row) => row.kind === 'bundle')
    assert.partialDeepStrictEqual(done, {
      status: 'completed',
      detail: { ordered: 50, delivered: 50, actualUsd: '0.606' },
    })
    assert.equal(new Set(bought).size, bought.length)
    assert.equal(bought.length, 52)
  } finally {
    await worker.close()
  }
})
