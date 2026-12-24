// A lost answer: the free receipt search proves what it cost, never what it said.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setup } from '../setup.ts'
import {
  account,
  fresh,
  listing,
  looking,
  opened,
  order,
  pass,
  row,
  run,
  soon,
  supplier,
  town,
  towns,
} from './local-volume-fixture.ts'

await test('the receipt settles a lost answer without a second call', async (suite) => {
  await using t = await setup()
  await towns(t)
  await using open = await opened(t)
  const { worker } = open
  const config = account(t)
  const counted = async () =>
    (
      await t.admin.query<{ consumed: number; reserved: number }>(
        `SELECT sum(c.consumed)::int AS consumed,sum(c.reserved)::int AS reserved FROM billing.counter c
         JOIN billing.budget b ON b.id=c.budget WHERE b.unit='cents' AND b.period='daily'`,
      )
    ).rows[0]!
  const lose = async (place: number) => {
    const phrase = fresh()
    const id = await order(t, config, [phrase], { place })
    const { sent, send } = supplier(() => Promise.reject(new Error('gone')))
    await run(worker, config, send).processOrder(id)
    assert.equal((await row(t, id))?.state, 'unresolved')
    return { lost: { t, id, phrase, place }, sent, send }
  }

  await suite.test('another town in the receipt is no proof', async () => {
    const { lost, sent, send } = await lose(town)
    const wrong = looking(send, () => listing(lost, { location_code: town + 1 }))
    await soon(t)
    await run(worker, config, wrong).processOrder(lost.id)
    assert.equal((await row(t, lost.id))?.state, 'unresolved')
    await soon(t)
    await run(
      worker,
      config,
      looking(send, () => listing(lost)),
    ).processOrder(lost.id)
    const end = await row(t, lost.id)
    assert.deepEqual([end?.state, end?.charged, end?.delivered], ['lost', 9, 0])
    assert.equal(sent.length, 1)
  })

  await suite.test('ten days later the own account counts what was billed', async () => {
    const { lost, sent, send } = await lose(town + 2)
    await pass(t, lost.id, 86400000 + 1000)
    await run(worker, config, send).tick()
    assert.equal((await row(t, lost.id))?.settled, true)
    const before = await counted()
    await pass(t, lost.id, 9 * 86400000)
    // The month moves along, otherwise the settlement would lie before it on its first days.
    await t.admin.query('UPDATE billing.period_state SET started_at=started_at-$1::bigint', [
      9 * 86400000,
    ])
    await run(
      worker,
      config,
      looking(send, () => listing(lost)),
    ).tick()
    const end = await row(t, lost.id)
    assert.deepEqual([end?.state, end?.charged], ['lost', 9])
    // The maximum had counted already and equals the receipt, so nothing moves.
    assert.deepEqual(await counted(), before)
    assert.equal(sent.length, 1)
  })

  await suite.test('after thirty days the search ends', async () => {
    const { lost, send } = await lose(town + 3)
    await pass(t, lost.id, 86400000 + 1000)
    await run(worker, config, send).tick()
    await pass(t, lost.id, 30 * 86400000)
    await run(worker, config, send).tick()
    const { rows } = await t.admin.query<{ next: string | null; state: string }>(
      'SELECT next_check_at::text AS next,state FROM jobs.local_volume_order WHERE id=$1',
      [lost.id],
    )
    assert.deepEqual(rows[0], { next: null, state: 'unresolved' })
  })

  await suite.test('a cheaper receipt after the month has ended corrects that month', async () => {
    const { lost, send } = await lose(town + 4)
    await pass(t, lost.id, 86400000 + 1000)
    await run(worker, config, send).tick()
    assert.equal((await row(t, lost.id))?.settled, true)
    // The next month begins: the month of the settlement is closed.
    await t.admin.query(
      'SELECT billing.roll_period(budget,billing.now_ms()+32*86400000::bigint) FROM billing.period_state',
    )
    const months = async () =>
      (
        await t.admin.query<{ closed: number; current: number }>(
          `SELECT p.consumed::int AS closed,c.consumed::int AS current FROM billing.local_volume_hold h
           JOIN jobs.local_volume_order o ON o.id=h.order_id
           JOIN billing.period_close p ON p.budget=h.budget AND o.settled_at>=p.started_at AND o.settled_at<p.ended_at
           JOIN billing.counter c ON c.budget=h.budget AND c."window"='monthly'
           WHERE h.order_id=$1 AND h."window"='monthly' ORDER BY h.budget`,
          [lost.id],
        )
      ).rows
    const before = await months()
    assert.ok(before.length > 0)
    await soon(t)
    await run(
      worker,
      config,
      looking(send, () => listing(lost, {}, '0.05')),
    ).tick()
    const end = await row(t, lost.id)
    assert.deepEqual([end?.state, end?.charged], ['lost', 5])
    assert.deepEqual(
      await months(),
      before.map(({ closed, current }) => ({ closed: closed - 4, current })),
    )
  })
})
