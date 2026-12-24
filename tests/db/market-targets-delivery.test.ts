// What the worker does with an order for one folder: every kind of list is stored with its
// target, money moves once and an unclear answer is never bought again. All simulated.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import type { Transport } from '@crawlfoundry/core/providers'
import { setup, type TestSystem } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { member, retry, row, run } from './market-dispatch-fixture.ts'
import { folder, isLinks } from './market-targets-fixture.ts'
import { buy, domain, offer, shop, targetSupplier } from './market-targets-order.ts'

const types = ['targetKeywords', 'targetPages', 'targetReferrers', 'targetLinks'] as const
const money = async (t: TestSystem) =>
  (
    await t.admin.query<{ reserved: number; consumed: number }>(
      `SELECT reserved::int,consumed::int FROM billing.counter WHERE "window"='monthly' ORDER BY budget`,
    )
  ).rows
const accepted = async (t: TestSystem) =>
  Number(
    (
      await t.admin.query<{ n: string }>(
        'SELECT count(*) AS n FROM jobs.market_order WHERE accepted_at IS NOT NULL',
      )
    ).rows[0]?.n,
  )
async function bought(t: TestSystem, config: MarketSupplier, ...args: [(typeof types)[number]]) {
  const quote = await offer(t, config, ...args)
  await buy(t, config, quote)
  return quote.id
}

await test('every kind of list is stored with its target, also an empty one', async (suite) => {
  await using t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const worker = await t.worker()
  try {
    for (const type of types)
      for (const [target, paths] of [
        [shop, ['/shop/a']],
        [folder('/leer'), []],
      ] as const)
        await suite.test(type + ' ' + target.path, async () => {
          const quote = await offer(t, config, type, target)
          await buy(t, config, quote)
          const { live, send } = targetSupplier(type, [...paths])
          const process = () => run(worker, config, send).processOrder(quote.id)
          await process()
          await process()
          assert.equal(live.length, 1)
          assert.partialDeepStrictEqual(await row(t, quote.id), { state: 'complete', failure: null })
          const { rows } = await t.admin.query(
            `SELECT d.kind,d.body#>>'{report,type}' AS type,d.body#>'{report,target}' AS target,
               jsonb_array_length(d.body#>'{report,rows}') AS rows,o.target_key AS key,
               j.receipt ? 'backlinkRows' AS counted,j.charged<=j.price AND j.charged>0 AS within
             FROM jobs.market_order j JOIN data.document d ON d.id=j.document_id
             JOIN data.domain_observation o ON o.document_id=d.id WHERE j.id=$1`,
            [quote.id],
          )
          assert.deepEqual(rows, [
            {
              kind: isLinks(type) ? 'targetLinkReport' : 'targetReport',
              type,
              target,
              rows: paths.length,
              key: 'folder:' + target.path,
              counted: false,
              within: true,
            },
          ])
        })
    assert.ok((await money(t)).every(({ reserved }) => reserved === 0))
  } finally {
    await worker.close()
  }
})

await test('a list of another folder or another kind is not published', async (suite) => {
  for (const [name, report] of [
    ['folder', { type: 'targetKeywords', target: folder('/blog') }],
    ['kind', { type: 'targetPages', target: shop }],
  ] as const)
    await suite.test(name, async () => {
      await using t = await setup()
      const config = marketSupplier(t, t.fixture.a)
      const worker = await t.worker()
      try {
        const id = await bought(t, config, 'targetKeywords')
        // The plan changes under the answer, so what arrives no longer belongs to it.
        const { live, send } = targetSupplier('targetKeywords', ['/shop/a'])
        const swapping: Transport = async (request) => {
          const reply = await send(request)
          if (live.length)
            await t.admin.query(
              `UPDATE jobs.market_order SET plan=jsonb_set(plan,'{report}',(plan->'report')||$2::jsonb) WHERE id=$1`,
              [id, JSON.stringify(report)],
            )
          return reply
        }
        await run(worker, config, swapping)
          .processOrder(id)
          .catch(() => undefined)
        assert.equal(live.length, 1)
        assert.notEqual((await row(t, id))?.state, 'complete')
        const { rowCount } = await t.admin.query(
          "SELECT FROM data.document WHERE kind IN ('targetReport','targetLinkReport')",
        )
        assert.equal(rowCount, 0)
      } finally {
        await worker.close()
      }
    })
})

await test('a budget below the maximum, an expired offer or lost access buys nothing', async (suite) => {
  await using t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const refused = async (run: () => Promise<unknown>, code = /./) => {
    await assert.rejects(run, { code })
    assert.equal(await accepted(t), 0)
    // Checking the limits opens empty counters, as for a whole domain. Nothing may stand in them.
    for (const counter of await money(t)) assert.deepEqual(counter, { reserved: 0, consumed: 0 })
  }
  await suite.test('budget', async () => {
    const small = { ...config, dailyBudgetCents: 1 }
    const quote = await offer(t, small, 'targetKeywords')
    assert.ok(quote.maximumCents > 1)
    await refused(() => buy(t, small, quote), /^limit_reached$/)
  })
  await suite.test('expired', async () => {
    const quote = await offer(t, config, 'targetPages')
    await t.admin.query(
      'UPDATE jobs.market_order SET created_at=created_at-900000,expires_at=expires_at-900000 WHERE id=$1',
      [quote.id],
    )
    await refused(() => buy(t, config, quote))
  })
  await suite.test('access', async () => {
    const quote = await offer(t, config, 'targetLinks')
    await member(t, false)
    await refused(() => buy(t, config, quote))
    await member(t, true)
  })
})

await test('two consents and two deliveries are one purchase', async () => {
  await using t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const worker = await t.worker()
  try {
    const quote = await offer(t, config, 'targetLinks')
    await Promise.all([buy(t, config, quote), buy(t, config, quote)])
    assert.equal(await accepted(t), 1)
    const { live, send } = targetSupplier('targetLinks', ['/shop/a'])
    const processor = run(worker, config, send)
    await Promise.all([processor.processOrder(quote.id), processor.processOrder(quote.id)])
    await processor.tick()
    assert.equal(live.length, 1)
    const { rows } = await t.admin.query<{ charged: number }>(
      'SELECT charged FROM jobs.market_order WHERE id=$1',
      [quote.id],
    )
    for (const { reserved, consumed } of await money(t))
      assert.deepEqual([reserved, consumed], [0, rows[0]?.charged])
  } finally {
    await worker.close()
  }
})

await test('an answer that got lost is looked up and never bought again', async () => {
  await using t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const worker = await t.worker()
  try {
    for (const type of types) {
      const id = await bought(t, config, type)
      const { live, send, lookups } = targetSupplier(type, ['/shop/a'])
      await run(worker, config, async (request) => {
        const reply = await send(request)
        if (live.length) throw new Error('Synthetic interruption')
        return reply
      }).processOrder(id)
      assert.equal(live.length, 1)
      const open = await row(t, id)
      assert.ok(open?.sent && open.state !== 'complete' && open.state !== 'failed', type)
      // A new worker starts.
      await retry(t)
      await run(worker, config, send).processOrder(id)
      assert.equal(live.length, 1, type)
      assert.ok(lookups() > 0, type)
      // The maximum stays reserved and the same folder is not on sale.
      assert.ok((await money(t)).every(({ reserved }) => reserved > 0))
      assert.equal((await offer(t, config, type)).pending, true)
    }
  } finally {
    await worker.close()
  }
})

await test('a worker that stops still stores the list on its way and sends nothing new', async () => {
  await using t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const worker = await t.worker()
  try {
    const first = await bought(t, config, 'targetKeywords')
    const next = await bought(t, config, 'targetPages')
    const stop = new AbortController()
    const { live, send } = targetSupplier('targetKeywords', ['/shop/a'])
    const processor = run(
      worker,
      config,
      (request) => {
        const reply = send(request)
        if (live.length) stop.abort()
        return reply
      },
      stop.signal,
    )
    await processor.processOrder(first)
    await processor.processOrder(next)
    await processor.tick()
    assert.partialDeepStrictEqual(await row(t, first), { state: 'complete', failure: null })
    assert.partialDeepStrictEqual(await row(t, next), { state: 'queued', sent: false })
    assert.deepEqual([live.length, live[0]?.target], [1, domain])
  } finally {
    await worker.close()
  }
})
