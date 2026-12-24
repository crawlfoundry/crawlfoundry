// A paid answer we could not read is kept and read again after the next start
// (paid_answers.sql). It is never bought a second time.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import type { Transport } from '@crawlfoundry/core/providers'
import { setup } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { order, row, run, supplier } from './market-dispatch-fixture.ts'

await test('an unreadable paid answer is delivered after the next start without a second purchase', async () => {
  await using t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const worker = await t.worker()
  try {
    const { send, bought } = supplier()
    const broken: Transport = async (request) => {
      const reply = await send(request)
      return request.url.endsWith('/appendix/user_data')
        ? reply
        : reply.replace('"rank_group":4', '"rank_group":"x"')
    }
    const id = await order(t, config, 'lost.example')
    await run(worker, config, broken).processOrder(id)
    assert.partialDeepStrictEqual(await row(t, id), { state: 'failed', failure: 'unreadable' })
    const counters = async () =>
      (
        await t.admin.query<{ budget: string; window: string; reserved: number; consumed: number }>(
          'SELECT budget,"window",reserved,consumed FROM billing.counter ORDER BY budget,"window"',
        )
      ).rows
    const before = await counters()
    const kept = async () =>
      (await t.admin.query('SELECT order_id AS id,tried_at FROM jobs.market_answer')).rows as {
        id: string
        tried_at: string
      }[]
    assert.deepEqual(
      (await kept()).map((item) => item.id),
      [id],
    )

    // The same reader fails again. One try per start, the answer stays.
    const first = run(worker, config, send)
    await delay(5)
    await run(worker, config, send).tick()
    const [tried] = await kept()
    await first.tick()
    assert.deepEqual(await kept(), [tried])
    assert.partialDeepStrictEqual(await row(t, id), { state: 'failed', failure: 'unreadable' })

    // An update reads it. The stored answer is repaired in place of a new reader.
    await t.admin.query(
      `UPDATE jobs.market_answer SET answer=replace(answer::text,'"rank_group": "x"','"rank_group": 4')::jsonb`,
    )
    await delay(5)
    await run(worker, config, send).tick()
    assert.partialDeepStrictEqual(await row(t, id), { state: 'complete', failure: null })
    assert.deepEqual(await kept(), [])
    assert.deepEqual(bought, ['lost.example'])
    const { rows } = await t.admin.query(
      `SELECT o.charged,o.receipt->>'externalUsd' AS usd,d.body#>>'{domain}' AS domain
       FROM jobs.market_order o JOIN data.document d ON d.id=o.document_id WHERE o.id=$1`,
      [id],
    )
    assert.deepEqual(rows, [{ charged: 2, usd: '0.01212', domain: 'lost.example' }])
    assert.deepEqual(await counters(), before)

    // Another account, the app and an ended retention get nothing.
    const app = await t.admin.query<{ ok: boolean }>(
      `SELECT has_table_privilege('cf_app','jobs.market_answer','SELECT') OR
         has_table_privilege('cf_worker','jobs.market_answer','SELECT') OR
         has_function_privilege('cf_app','jobs.market_answer_due(text,bigint)','EXECUTE') AS ok`,
    )
    assert.deepEqual(app.rows, [{ ok: false }])
    const old = await order(t, config, 'old.example')
    await run(worker, config, broken).processOrder(old)
    await t.admin.query('UPDATE jobs.market_answer SET kept_at=1,tried_at=1')
    await run(worker, config, send).tick()
    assert.deepEqual(await kept(), [])
    assert.partialDeepStrictEqual(await row(t, old), { state: 'failed', failure: 'unreadable' })
  } finally {
    await worker.close()
  }
})
