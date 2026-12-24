// Accepted market orders wait for their turn (order_continuity.sql). The supplier
// allows few account checks per minute, so a large purchase takes longer than a
// quote lasts. Every order is delivered once or closes with a stored reason.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import {
  limited,
  member,
  order,
  pass,
  row,
  rows,
  run,
  supplier,
  today,
} from './market-dispatch-fixture.ts'

await test('two hundred orders at five checks per minute are all delivered after a logout, each bought once', async () => {
  await using t = await setup()
  const config = { ...marketSupplier(t, t.fixture.a), dailyBudgetCents: 5000 }
  const worker = await t.worker()
  try {
    const ids: string[] = []
    for (let i = 0; i < 200; i++) ids.push(await order(t, config, 'shop' + i + '.example'))
    const { bought, send } = supplier()
    const { processOrder } = run(worker, config, send)
    // Five account checks per minute need forty minutes. A quote lasts five.
    // Whoever ordered may sign out meanwhile.
    await t.admin.query('DELETE FROM auth.session WHERE "userId"=$1', [t.fixture.owner.subject])
    for (let i = 0; i < ids.length; i += 5) {
      for (const id of ids.slice(i, i + 5)) await processOrder(id)
      await pass(t, 61000)
    }
    const states = Object.groupBy(await rows(t), (r) => r.state)
    assert.deepEqual(
      Object.entries(states).map(([state, list]) => [state, list?.length]),
      [['complete', 200]],
    )
    assert.equal(new Set(bought).size, 200)
    assert.equal(bought.length, 200)
  } finally {
    await worker.close()
  }
})

await test('an order that waited past midnight reads and stores the day it is sent', async () => {
  await using t = await setup()
  const config = {
    ...marketSupplier(t, t.fixture.a),
    validUntil: Date.now() + 7 * 86400000,
  }
  const worker = await t.worker()
  try {
    const id = await order(t, config, 'late.example')
    const midnight = Date.parse(today())
    const before = new Date(midnight - 86400000).toISOString().slice(0, 10)
    await t.admin.query(
      `UPDATE jobs.market_order SET created_at=$2::bigint-1000,accepted_at=$2,next_check_at=1,
         expires_at=expires_at-(accepted_at-$2::bigint),
         plan=jsonb_set(jsonb_set(plan,'{selection,from}',to_jsonb($3::text)),'{selection,to}',to_jsonb($3::text))
       WHERE id=$1`,
      [id, midnight - 60000, before],
    )
    const { bought, send } = supplier()
    await run(worker, config, send).processOrder(id)
    assert.partialDeepStrictEqual(await row(t, id), { state: 'complete', failure: null })
    assert.deepEqual(bought, ['late.example'])
    const stored = await t.admin.query(
      `SELECT d.body->>'date' AS day,o.price>=o.charged AS within FROM jobs.market_order o
       JOIN data.document d ON d.id=o.document_id WHERE o.id=$1`,
      [id],
    )
    assert.deepEqual(stored.rows, [{ day: today(), within: true }])
  } finally {
    await worker.close()
  }
})

await test('our own speed or a stopped worker returns an unsent order to the queue', async () => {
  await using t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const worker = await t.worker()
  try {
    const queued = { state: 'queued', failure: null, sent: false }
    const throttled = await order(t, config, 'throttled.example')
    await run(worker, config, supplier(() => limited).send).processOrder(throttled)
    assert.partialDeepStrictEqual(await row(t, throttled), queued)

    // The worker stops between the account check and the purchase.
    const stopped = await order(t, config, 'stopped.example')
    const stop = new AbortController()
    const cut = supplier(() => {
      stop.abort()
      return priceReply()
    })
    await run(worker, config, cut.send, stop.signal).processOrder(stopped)
    assert.partialDeepStrictEqual(await row(t, stopped), queued)
    assert.deepEqual(cut.bought, [])

    await pass(t, 0)
    const next = supplier()
    await run(worker, config, next.send).tick()
    assert.deepEqual(
      (await rows(t)).map((r) => r.state),
      ['complete', 'complete'],
    )
    assert.deepEqual(next.bought.sort(), ['stopped.example', 'throttled.example'])
  } finally {
    await worker.close()
  }
})

await test('no market order fails without a stored reason', async () => {
  await using t = await setup()
  const config = marketSupplier(t, t.fixture.a)
  const worker = await t.worker()
  try {
    const none = supplier()
    const failed = (failure: string, sent = false) => ({ state: 'failed', failure, sent })

    // The approval of the supplier account ends first.
    const expired = await order(t, config, 'expired.example')
    await pass(t, 2 * 86400000)
    await run(worker, config, none.send).processOrder(expired)
    assert.partialDeepStrictEqual(await row(t, expired), failed('expired'))

    // Access ends while the order waits.
    const revoked = await order(t, config, 'revoked.example')
    await member(t, false)
    await run(worker, config, none.send).processOrder(revoked)
    assert.partialDeepStrictEqual(await row(t, revoked), failed('revoked'))
    await member(t, true)

    // Access ends after the purchase and before the report is stored.
    const unstored = await order(t, config, 'unstored.example')
    const { send } = supplier()
    await run(worker, config, async (request) => {
      const reply = await send(request)
      if (!request.url.endsWith('/appendix/user_data')) await member(t, false)
      return reply
    }).processOrder(unstored)
    assert.partialDeepStrictEqual(await row(t, unstored), failed('revoked', true))
    await member(t, true)

    // The supplier answered, but the database refuses the report.
    const refused = await order(t, config, 'refused.example')
    await t.admin.query(`CREATE FUNCTION public.refuse() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RETURN NULL; END $$`)
    await t.admin.query(`CREATE TRIGGER refuse BEFORE INSERT ON data.document
      FOR EACH ROW EXECUTE FUNCTION public.refuse()`)
    await run(worker, config, send).processOrder(refused)
    assert.partialDeepStrictEqual(await row(t, refused), failed('undelivered', true))

    assert.deepEqual(none.bought, [])
    assert.deepEqual(
      (await rows(t)).filter((r) => r.state === 'failed' && !r.failure),
      [],
    )
  } finally {
    await worker.close()
  }
})
