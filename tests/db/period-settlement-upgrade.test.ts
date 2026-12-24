import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { beforeMigration } from './before-migration.ts'

await test('upgrading an open direct keyword hold restores only proven monthly exposure once', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, epoch, urls } = await beforeMigration(resources, 'period_settlement.sql')
  const { org, a, customerA, owner } = f
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM billing.budget WHERE kind='organization' AND subject=$1
      AND unit='cents' AND period='monthly'`,
    [org],
  )
  const budget = rows[0]?.id
  assert.ok(budget)
  // Use the predecessor's stored calendar boundary, even during a month change.
  await db.query(
    `INSERT INTO billing.period_close(budget,started_at,ended_at,consumed)
    SELECT budget,billing.month_start(started_at-1,zone),started_at,7
    FROM billing.period_state WHERE budget=$1`,
    [budget],
  )
  const ids = [randomUUID(), randomUUID()].sort()
  await db.query(
    `INSERT INTO jobs.keyword_order
    (id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,modules_stamp,scope_key,
     plan,state,price,price_version,exposure,created_at,expires_at,accepted_at)
    SELECT id,$2::uuid,$3::uuid,$4,$5,$6,'session','access','modules',repeat('a',64),
      jsonb_build_object('scope',repeat('a',64),'exposureCents',2,'quote',jsonb_build_object(
        'channel','selfhost','id',id,'organizationId',$3::uuid,'workspaceId',$2::uuid)),
      'queued',0,1,2,started_at,started_at+60000,started_at
    FROM unnest($1::uuid[]) AS u(id) CROSS JOIN billing.period_state WHERE budget=$7`,
    [ids, a, org, customerA, epoch, owner.subject, budget],
  )
  await db.query(
    `INSERT INTO billing.counter(budget,"window") VALUES($1,'monthly') ON CONFLICT DO NOTHING`,
    [budget],
  )
  await db.query(
    `INSERT INTO billing.keyword_hold(order_id,budget,"window",amount)
    SELECT id,$2,'monthly',0 FROM unnest($1::uuid[]) AS u(id)`,
    [ids, budget],
  )
  // The owner lowered the limit after both orders were admitted.
  await db.query('UPDATE billing.budget SET maximum=1 WHERE id=$1', [budget])
  // The second order is ambiguous. Even the first hold must roll back.
  await db.query('UPDATE jobs.keyword_order SET exposure=3 WHERE id=$1', [ids[1]])
  await db.query('UPDATE app.installation SET paused=true; COMMIT')
  const ledger = () => db.query('SELECT id,kind,cents,source_id FROM billing.ledger_event ORDER BY id')
  const before = (await ledger()).rows
  async function check(amount: number) {
    const state = await db.query(
      `SELECT c.reserved,c.consumed,
      ARRAY(SELECT amount FROM billing.keyword_hold WHERE budget=c.budget AND NOT settled) AS holds,
      ARRAY(SELECT consumed::int FROM billing.period_close WHERE budget=c.budget) AS closed
      FROM billing.counter c WHERE c.budget=$1 AND c."window"='monthly'`,
      [budget],
    )
    assert.deepEqual(state.rows, [
      { reserved: 2 * amount, consumed: 0, holds: [amount, amount], closed: [7] },
    ])
    assert.deepEqual((await ledger()).rows, before)
  }
  const upgrade = () => migrate(urls.migrate, epoch, policy)
  await assert.rejects(upgrade(), { code: '23514' })
  assert.equal((await validateHistory(db)).pending[0]?.name, 'period_settlement.sql')
  await check(0)
  await db.query('UPDATE jobs.keyword_order SET exposure=2 WHERE id=$1', [ids[1]])
  await upgrade()
  await check(2)
  await upgrade()
  await check(2)
})
