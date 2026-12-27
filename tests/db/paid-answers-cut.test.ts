// Paid answers kept by the reader before this release, whose addresses had lost their path
// (paid_answers.sql). They arrive with a remark, without a new purchase or charge.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Transport } from '@crawlfoundry/core/providers'
import { setup } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { member, order, row, run, supplier } from './market-dispatch-fixture.ts'

const domain = 'lost.example'
async function system() {
  const t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const worker = await t.worker()
  const { send, bought } = supplier()
  const broken: Transport = async (request) => {
    const reply = await send(request)
    return request.url.endsWith('/appendix/user_data')
      ? reply
      : reply.replace('"rank_group":4', '"rank_group":"x"')
  }
  const id = await order(t, config, domain)
  await run(worker, config, broken).processOrder(id)
  assert.partialDeepStrictEqual(await row(t, id), { state: 'failed', failure: 'unreadable' })
  // The form in which the former reader kept an address it would not store.
  const { rowCount } = await t.admin.query(
    `UPDATE jobs.market_answer SET answer=replace(replace(answer::text,'"rank_group": "x"','"rank_group": 4'),
       'https://${domain}/shop','https://${domain}/..')::jsonb WHERE answer::text LIKE '%/shop%'`,
  )
  assert.equal(rowCount, 1)
  const money = async () =>
    (await t.admin.query('SELECT budget,"window",reserved,consumed FROM billing.counter ORDER BY 1,2'))
      .rows as unknown[]
  const start = async () => {
    await delay(5)
    await run(worker, config, send).tick()
  }
  const kept = async () => (await t.admin.query('SELECT FROM jobs.market_answer')).rowCount
  const stored = async () =>
    (
      await t.admin.query<{ hits: unknown }>(
        "SELECT body#>'{rows,0,organic}' AS hits FROM data.document WHERE kind='domainSnapshot'",
      )
    ).rows
  return Object.assign(t, { id, bought, money, start, kept, stored, close: () => worker.close() })
}

await test('a kept answer with shortened addresses arrives once and costs nothing more', async () => {
  await using t = await system()
  try {
    const before = await t.money()
    await t.start()
    assert.partialDeepStrictEqual(await row(t, t.id), { state: 'complete', failure: null })
    const [saved] = await t.stored()
    assert.partialDeepStrictEqual(saved?.hits, [
      { position: 4, url: 'https://' + domain + '/', cut: true },
    ])
    assert.equal(await t.kept(), 0)
    await t.start()
    assert.equal((await t.stored()).length, 1)
    assert.deepEqual(t.bought, [domain])
    assert.deepEqual(await t.money(), before)
  } finally {
    await t.close()
  }
})

await test('a change of modules does not hold back a kept answer', async () => {
  await using t = await system()
  try {
    const before = await t.money()
    await t.admin.query('UPDATE app.organization SET modules_version=modules_version+1 WHERE id=$1', [
      t.fixture.org,
    ])
    await t.start()
    assert.partialDeepStrictEqual(await row(t, t.id), { state: 'complete', failure: null })
    assert.equal((await t.stored()).length, 1)
    assert.deepEqual(t.bought, [domain])
    assert.deepEqual(await t.money(), before)
  } finally {
    await t.close()
  }
})

await test('a kept answer whose consent ended is not published', async (suite) => {
  for (const [name, end, waits] of [
    [
      'after 31 days',
      (t) => t.admin.query('UPDATE jobs.market_answer SET kept_at=kept_at-$1::bigint', [31 * 86400000]),
      false,
    ],
    [
      'after a restore',
      (t) => t.admin.query('UPDATE jobs.market_order SET epoch=$1', [randomUUID()]),
      true,
    ],
    ['after the buyer left', (t) => member(t, false), true],
  ] as [string, (t: Awaited<ReturnType<typeof system>>) => Promise<unknown>, boolean][])
    await suite.test(name, async () => {
      await using t = await system()
      try {
        const before = await t.money()
        await end(t)
        await t.start().catch(() => undefined)
        assert.deepEqual(await t.stored(), [])
        assert.equal((await row(t, t.id))?.state, 'failed')
        assert.equal(await t.kept(), waits ? 1 : 0)
        assert.deepEqual(t.bought, [domain])
        assert.deepEqual(await t.money(), before)
      } finally {
        await t.close()
      }
    })
})
