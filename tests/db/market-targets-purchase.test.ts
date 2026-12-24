// Buying a list of one folder, page or host name. Every answer is simulated.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quoteMarket } from '@crawlfoundry/core'
import { setup, type TestSystem } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { order, row, run, supplier } from './market-dispatch-fixture.ts'
import { folder } from './market-targets-fixture.ts'
import { buy, domain, offer, selection, shop } from './market-targets-order.ts'

const month = 30 * 86400000
// Nobody could tell whether the supplier delivered, and that was `ago` milliseconds ago.
const unclear = (t: TestSystem, id: string, ago: number) =>
  t.admin.query(
    `UPDATE jobs.market_order SET state='unresolved',charged=0,created_at=$2::bigint-1000,accepted_at=$2::bigint,
       sent_at=$2::bigint,settled_at=$2::bigint+86400000,expires_at=$2::bigint+600000 WHERE id=$1`,
    [id, Date.now() - ago],
  )

await test('a folder is bought once, stored with its target and then reused', async () => {
  await using t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const worker = await t.worker()
  try {
    const first = await offer(t, config, 'targetKeywords')
    assert.ok(first.maximumCents > 0 && !first.documentId && !first.pending)
    assert.equal((await buy(t, config, first)).state, 'queued')
    // Open for this folder only.
    assert.equal((await offer(t, config, 'targetKeywords')).pending, true)
    assert.equal((await offer(t, config, 'targetKeywords', folder('/blog'))).pending, false)
    const ranked = await quoteMarket(
      t.app,
      t.fixture.owner,
      t.fixture.a,
      { selection: selection('domainSnapshot'), refresh: false },
      config,
    )
    assert.ok(!ranked.pending && ranked.maximumCents > 0)

    const { bought, send } = supplier()
    await run(worker, config, send).processOrder(first.id)
    assert.partialDeepStrictEqual(await row(t, first.id), { state: 'complete', failure: null })
    assert.equal(bought.length, 1)
    const stored = await t.admin.query(
      `SELECT d.kind,o.module,o.target_key,o.rows,o.row_limit>o.rows AS more,j.charged<=j.price AS within
       FROM jobs.market_order j JOIN data.document d ON d.id=j.document_id
       JOIN data.domain_observation o ON o.document_id=d.id WHERE j.id=$1`,
      [first.id],
    )
    assert.deepEqual(stored.rows, [
      {
        kind: 'targetReport',
        module: 'targetKeywords',
        target_key: 'folder:/shop',
        rows: 1,
        more: true,
        within: true,
      },
    ])
    // One of a hundred ordered rows is all there is. Asking again costs nothing.
    for (const refresh of [false, true]) {
      const again = await offer(t, config, 'targetKeywords', shop, refresh)
      assert.ok(again.documentId && again.maximumCents === 0)
    }
    for (const [type, target] of [
      ['targetKeywords', folder('/blog')],
      ['targetKeywords', { scope: 'page', path: '/shop' }],
      ['targetPages', shop],
    ] as const)
      assert.ok((await offer(t, config, type, target)).maximumCents > 0)
    // The next day only an explicit renewal buys it again.
    await t.admin.query(
      "UPDATE data.domain_observation SET observed_day=to_char((now() AT TIME ZONE 'UTC')::date-1,'YYYY-MM-DD')",
    )
    assert.ok((await offer(t, config, 'targetKeywords')).documentId)
    assert.ok((await offer(t, config, 'targetKeywords', shop, true)).maximumCents > 0)
  } finally {
    await worker.close()
  }
})

await test('an unclear order blocks a folder while its receipt can be found', async (suite) => {
  await using t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const first = await offer(t, config, 'targetLinks')
  await buy(t, config, first)
  await suite.test('day 29: still blocked', async () => {
    await unclear(t, first.id, month - 86400000)
    assert.equal((await offer(t, config, 'targetLinks')).pending, true)
  })
  await suite.test('after day 30: one new consent, one order', async () => {
    await unclear(t, first.id, month + 60000)
    const offers = [await offer(t, config, 'targetLinks'), await offer(t, config, 'targetLinks')]
    assert.ok(offers.every((q) => !q.pending && q.maximumCents > 0))
    const answers = await Promise.allSettled(offers.map((q) => buy(t, config, q)))
    assert.deepEqual(answers.map((answer) => answer.status).toSorted(), ['fulfilled', 'rejected'])
    const { rows } = await t.admin.query<{ state: string }>(
      'SELECT state FROM jobs.market_order WHERE accepted_at IS NOT NULL ORDER BY state',
    )
    assert.deepEqual(
      rows.map((r) => r.state),
      ['queued', 'unresolved'],
    )
  })
  await suite.test('the whole domain stays blocked as before', async () => {
    const id = await order(t, config, domain)
    await unclear(t, id, month + 60000)
    const again = await quoteMarket(
      t.app,
      t.fixture.owner,
      t.fixture.a,
      { selection: selection('domainSnapshot'), refresh: true },
      config,
    )
    assert.equal(again.pending, true)
  })
})
