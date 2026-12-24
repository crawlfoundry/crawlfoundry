// A receipt that arrives after the order was settled at its maximum and names another amount.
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

await test('a late receipt corrects the limits by exactly the difference', async (suite) => {
  await using t = await setup()
  await towns(t)
  await using open = await opened(t)
  const { worker } = open
  const config = account(t)
  // Every limit in cents that held this order, a day as well as a longer period.
  const counted = async (id: string) =>
    (
      await t.admin.query<{ budget: string; consumed: number; reserved: number }>(
        `SELECT c.budget,c.consumed::int AS consumed,c.reserved::int AS reserved
         FROM billing.local_volume_hold h JOIN billing.budget b ON b.id=h.budget AND b.unit='cents'
         JOIN billing.counter c ON c.budget=h.budget AND c."window"=h."window"
         WHERE h.order_id=$1 AND b.period<>'parallel' ORDER BY c.budget`,
        [id],
      )
    ).rows
  const receipt = async (id: string) =>
    (
      await t.admin.query<{ at: string; usd: string | null }>(
        `SELECT settled_at::text AS at,receipt->>'externalUsd' AS usd
         FROM jobs.local_volume_order WHERE id=$1`,
        [id],
      )
    ).rows[0]!
  // The exchange rate is 0.95, the confirmed maximum 9 cents.
  const cases = [
    ['a lower amount gives the difference back', '0.05', 5],
    ['no costs give everything back', '0', 0],
    ['a higher amount never exceeds the confirmed maximum', '0.18', 9],
  ] as const
  for (const [index, [name, cost, charged]] of cases.entries())
    await suite.test(name, async () => {
      const phrase = fresh()
      const place = town + index
      const id = await order(t, config, [phrase], { place })
      const { sent, send } = supplier(() => Promise.reject(new Error('gone')))
      await run(worker, config, send).processOrder(id)
      await pass(t, id, 86400000 + 1000)
      await run(worker, config, send).processOrder(id)
      const open = await row(t, id)
      assert.deepEqual([open?.state, open?.settled], ['unresolved', true])
      const [before, settled] = [await counted(id), await receipt(id)]
      assert.ok(before.length > 0)
      const found = looking(send, () => listing({ t, id, phrase, place }, {}, cost))
      await soon(t)
      await run(worker, config, found).processOrder(id)
      const end = await row(t, id)
      assert.deepEqual([end?.state, end?.charged, end?.delivered], ['lost', charged, 0])
      const after = before.map((c) => ({ ...c, consumed: c.consumed - (9 - charged) }))
      assert.deepEqual(await counted(id), after)
      // The receipt keeps the real amount, the time of settlement does not move.
      assert.deepEqual(await receipt(id), { at: settled.at, usd: cost })
      // Another run changes nothing, and nothing was bought twice.
      await run(worker, config, found).processOrder(id)
      assert.deepEqual(await counted(id), after)
      assert.equal(sent.length, 1)
    })
})
