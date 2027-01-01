// The hint above the order list: what was ordered and is still missing, one entry
// per cause, with a request that can be bought again at the price shown.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { AttentionCause } from '@crawlfoundry/contracts/order-attention'
import {
  buyMarket,
  cancelAudit,
  dashboard,
  dashboardStates,
  ordersAttention,
  ordersPage,
  quoteMarket,
  startSiteCrawl,
} from '@crawlfoundry/core'
import type { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { work, type Principal } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { order, outage, pass, retry, row, run, supplier, today } from './market-dispatch-fixture.ts'

const viewOf = async (t: TestSystem, person: Principal) => {
  const { view } = await dashboard(t.app, person)
  assert.ok(view)
  return view
}
async function attention(
  t: TestSystem,
  person: Principal,
  config?: MarketSupplier,
  filter: { workspaceId?: TestSystem['fixture']['a'] } = {},
) {
  const { groups } = await ordersAttention(
    t.app,
    person,
    { view: await viewOf(t, person), ...filter },
    config,
  )
  return (cause: AttentionCause) => groups.find((group) => group.cause === cause)
}

await test('missing reports are grouped by cause, listed once and gone as soon as they arrive', async () => {
  await using t = await setup()
  const { a, owner, reader, other } = t.fixture
  const config = marketSupplier(t, a)
  const worker = await t.worker()
  try {
    const { send, bought } = supplier()
    const day = 86400000
    const expire = async (domains: string[]) => {
      for (const domain of domains) await order(t, config, domain)
      await pass(t, 2 * day)
      await run(worker, config, send).tick()
    }
    const none = await attention(t, owner, config)
    assert.equal(none('unsent'), undefined)

    // Two attempts for one report are one missing report. A later delivery settles it.
    await expire(['one.example', 'two.example', 'arrived.example'])
    await expire(['one.example'])
    const arrived = await order(t, config, 'arrived.example')
    await run(worker, config, send).processOrder(arrived)
    const down = await order(t, config, 'down.example')
    // The outage outlasts its three tries.
    for (let i = 0; i < 4; i++) {
      await run(worker, config, supplier(() => outage).send).processOrder(down)
      await retry(t)
    }
    await run(worker, config, send).processOrder(down)

    const found = await attention(t, owner, config)
    const unsent = found('unsent')
    // The one that arrived counts for the progress of the last hour.
    assert.partialDeepStrictEqual(unsent, {
      open: 2,
      running: 0,
      done: 1,
      charged: { cents: 0, usd: '0' },
    })
    assert.deepEqual(unsent?.reports.map((item) => [item.request.selection.domain, item.state]).sort(), [
      ['arrived.example', 'done'],
      ['one.example', 'open'],
      ['two.example', 'open'],
    ])
    assert.partialDeepStrictEqual(found('supplier'), { open: 1, charged: { cents: 0, usd: '0' } })

    // The list below keeps every order and names the stored reason.
    const list = await ordersPage(t.app, owner, { view: await viewOf(t, owner) })
    assert.equal(list.counts.failed, 5)
    const { states } = await dashboardStates(t.app, owner, {
      view: await viewOf(t, owner),
      workspaceId: a,
    })
    assert.equal(
      states.filter((s) => s.state === 'failed').reduce((n, s) => n + s.count, 0),
      4,
    )
    for (const { service, state, count } of states) {
      const shown = await ordersPage(t.app, owner, {
        view: await viewOf(t, owner),
        workspaceId: a,
        service,
        state,
      })
      assert.equal(shown.total, count)
      assert.ok(shown.rows.every((row) => row.operationId !== arrived))
    }
    const reasons = list.rows.flatMap((item) =>
      item.detail.channel === 'market' && item.status === 'failed' ? [item.detail.failure] : [],
    )
    assert.deepEqual(reasons.sort(), ['busy', 'expired', 'expired', 'expired', 'expired'])

    // The request buys exactly the missing report of today at the price shown.
    const again = async (domain: string) => {
      const item = (await attention(t, owner, config))('unsent')?.reports.find(
        (report) => report.request.selection.domain === domain && report.state === 'open',
      )
      assert.ok(item?.maximumCents)
      assert.equal(item.request.selection.to, today())
      const quote = await quoteMarket(t.app, owner, a, item.request, config)
      assert.equal(quote.matchesPreview, true)
      assert.equal(quote.maximumCents, item.maximumCents)
      const { id, maximumCents, priceVersion } = quote
      const externalUsd = quote.pricing?.externalUsd
      const consent = { id, maximumCents, priceVersion, externalUsd, confirmed: true as const }
      await buyMarket(t.app, owner, a, consent, config)
      return id
    }
    const count = bought.length
    const first = await again('one.example')
    const second = await again('two.example')
    assert.partialDeepStrictEqual((await attention(t, owner, config))('unsent'), {
      open: 0,
      running: 2,
      done: 1,
    })
    await run(worker, config, send).processOrder(first)
    assert.partialDeepStrictEqual((await attention(t, owner, config))('unsent'), {
      open: 0,
      running: 1,
      done: 2,
    })
    await run(worker, config, send).processOrder(second)
    assert.partialDeepStrictEqual(await row(t, second), { state: 'complete' })
    assert.equal((await attention(t, owner, config))('unsent'), undefined)
    assert.equal(bought.length, count + 2)

    // Without a supplier the cause stays visible, but nothing can be bought.
    assert.equal((await attention(t, owner))('supplier')?.reports[0]?.maximumCents, null)

    // A reader sees no purchases. Another organization sees and addresses nothing.
    assert.equal((await attention(t, reader, config))('supplier'), undefined)
    assert.equal((await attention(t, other, config))('supplier'), undefined)
    await assert.rejects(attention(t, other, config, { workspaceId: a }), { code: 'not_found' })
    assert.equal((await attention(t, owner, config, { workspaceId: a }))('supplier')?.open, 1)
    const view = await viewOf(t, other)
    await assert.rejects(ordersAttention(t.app, owner, { view }, config), { code: 'conflict' })
  } finally {
    await worker.close()
  }
})

await test('a failed crawl offers its own settings until a new crawl settles it', async () => {
  await using t = await setup()
  const { a, owner, editor, reader } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query(
      "UPDATE app.workspace SET offline=true,domain='garten.auditfixture' WHERE id=$1",
      [a],
    )
    await work.markSiteCrawl(worker, true)
    const start = async () =>
      (await startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 40, rendering: 'off' }))
        .operationId
    const settle = (id: string, status: string, reason: string | null) =>
      t.admin.query('UPDATE jobs.operation SET status=$2,reason=$3 WHERE id=$1', [id, status, reason])
    const first = await start()
    assert.equal((await attention(t, owner))('crawl'), undefined)
    await settle(first, 'failed', 'interrupted')
    const found = (await attention(t, editor))('crawl')
    assert.partialDeepStrictEqual(found, { open: 1, running: 0, charged: { cents: 0, usd: '0' } })
    assert.partialDeepStrictEqual(found?.crawls[0], {
      state: 'open',
      reason: 'interrupted',
      request: { pageLimit: 40, rendering: 'off' },
    })
    // A reader cannot start a crawl, so nothing asks for it.
    assert.equal((await attention(t, reader))('crawl'), undefined)

    const second = await start()
    assert.partialDeepStrictEqual((await attention(t, owner))('crawl'), { open: 0, running: 1 })
    await cancelAudit(t.app, editor, a, second, { confirmed: true })
    assert.equal((await attention(t, owner))('crawl'), undefined)
  } finally {
    await worker.close()
  }
})
