// A reservation creates its budget counter on first use (budget_counter_upsert.sql).
// The default monthly limit of an organization starts without a counter row.
// Concurrent first reservations meet on the primary key, the later one adds
// under the row lock and the same limit check, and no reservation is lost.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { setup } from '../setup.ts'

await test('parallel reservations create one counter and never pass the limit', async () => {
  await using t = await setup()
  const budget = (
    await t.admin.query<{ id: string; maximum: number }>(
      `SELECT id,maximum FROM billing.budget WHERE kind='organization' AND subject=$1
         AND unit='cents' AND period='monthly'`,
      [t.fixture.org],
    )
  ).rows[0]
  assert.ok(budget)
  assert.equal(budget.maximum, 5000)
  const rows = async (window: string) =>
    (
      await t.admin.query<{ reserved: number }>(
        'SELECT reserved FROM billing.counter WHERE budget=$1 AND "window"=$2',
        [budget.id, window],
      )
    ).rows
  assert.deepEqual(await rows('monthly'), [])

  const clients = await Promise.all(
    Array.from({ length: 12 }, async () => {
      const c = new Client({ connectionString: t.urls.migrate })
      await c.connect()
      return c
    }),
  )
  try {
    const hold = async (c: Client, window: string, amount: number) =>
      (
        await c.query<{ ok: boolean }>(
          'SELECT billing.hold_counter(b,$2,$3) AS ok FROM billing.budget b WHERE b.id=$1',
          [budget.id, window, amount],
        )
      ).rows[0]?.ok
    const [first, second] = clients
    assert.ok(first && second)

    // The second first reservation waits for the first one's new row and is
    // then checked against it.
    await first.query('BEGIN')
    assert.equal(await hold(first, 'monthly', 3000), true)
    const waiting = hold(second, 'monthly', 3000)
    await new Promise((resolve) => setTimeout(resolve, 200))
    await first.query('COMMIT')
    assert.equal(await waiting, false)
    assert.deepEqual(await rows('monthly'), [{ reserved: 3000 }])

    // Twelve at once on a window without a row: exactly the five that fit pass.
    const results = await Promise.all(clients.map((c) => hold(c, 'parallel', 1000)))
    assert.equal(results.filter(Boolean).length, 5)
    assert.deepEqual(await rows('parallel'), [{ reserved: 5000 }])

    // More than the limit never creates a row.
    assert.equal(await hold(first, 'large', 5001), false)
    assert.deepEqual(await rows('large'), [])
  } finally {
    await Promise.all(
      clients.map((c) =>
        c
          .query('ROLLBACK')
          .catch(() => undefined)
          .then(() => c.end()),
      ),
    )
  }
})
