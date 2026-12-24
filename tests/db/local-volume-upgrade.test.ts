// The lists that name every order table keep their former entries and learn the new one once.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { beforeMigration } from './before-migration.ts'

await test('former orders and the balance stay as they are', async () => {
  await using resources = new AsyncDisposableStack()
  const old = await beforeMigration(resources, 'local_volume_orders.sql')
  const count = async () =>
    (
      await old.db.query<{ v: unknown }>(
        `SELECT jsonb_build_array((SELECT count(*) FROM data.keyword),(SELECT count(*) FROM jobs.market_order),
           (SELECT count(*) FROM jobs.keyword_order),(SELECT coalesce(sum(cents),0) FROM billing.ledger_event)) AS v`,
      )
    ).rows[0]!.v
  const before = await count()
  await old.db.query('COMMIT')
  await old.upgrade('all')
  assert.deepEqual(await count(), before)
  const { rows } = await old.db.query<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='ledger_event_source'`,
  )
  assert.match(rows[0]!.def, /local_volume/)
  assert.match(rows[0]!.def, /market/)
})
