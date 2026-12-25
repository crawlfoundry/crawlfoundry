import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { getOperation, startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { Principal } from '@crawlfoundry/database'
import { work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { setup, type TestSystem } from '../setup.ts'
import { articlePage } from './article-page.ts'

const ask = async <T>(t: TestSystem, who: Principal, query: ReturnType<typeof sql>) =>
  t.app.read(who, async (tx) => (await tx.execute(query)).rows[0]?.v as T)
// full(true) sets the daily ceiling below a single promise, so the budget is reached.
async function ready(t: TestSystem) {
  const { owner, org, a, other } = t.fixture
  await t.admin.query('UPDATE billing.compute_price SET active=(version=1)')
  await t.admin.query('UPDATE billing.wallet SET balance=0')
  await t.admin.query('DELETE FROM jobs.operation')
  await t.admin.query('UPDATE auth."user" SET "emailVerified"=true')
  await t.admin.query(`UPDATE app.workspace SET offline=true,domain='garten.auditfixture' WHERE id=$1`, [
    a,
  ])
  await t.admin.query(
    'INSERT INTO billing.welcome_campaign(total,daily,monthly,active) VALUES(NULL,1000,50000,true)',
  )
  await t.admin.query(
    `INSERT INTO billing.welcome_review(organization_id,beneficiary,decision,at) VALUES($1,$2,'allow',1)`,
    [org, owner.subject],
  )
  const open = (who: Principal = owner, team: string = org) =>
    ask<boolean>(t, who, sql`SELECT billing.free_audit_pages(${team}) IS NOT NULL AS v`)
  const full = (on: boolean) =>
    t.admin.query('UPDATE billing.welcome_campaign SET daily=$1', [on ? 999 : 5000])
  const start = (key = randomUUID(), pageLimit = 30) =>
    startSiteCrawl(t.app, owner, a, key, { pageLimit, priceVersion: null })
  const rows = async () => (await t.admin.query('SELECT FROM billing.free_audit')).rowCount
  return { owner, org, a, other, open, full, start, rows }
}

// One system for all cases. The audit without a page comes first, because it gives the claim back.
await test('free first audit', async (s) => {
  await using t = await setup()
  const x = await ready(t)
  await using worker = await disposable(t)
  await work.markSiteCrawl(worker.db, true)
  await s.test(
    'free only while the budget is used up, for a checked person in the own organization',
    async () => {
      await x.full(false)
      assert.equal(await x.open(), false)
      await x.full(true)
      assert.equal(await x.open(), true)
      assert.equal(await x.open(x.other), false)
      assert.equal(await x.open(x.owner, t.fixture.foreignOrg), false)
      for (const [off, on] of [
        [
          'UPDATE billing.welcome_campaign SET active=false',
          'UPDATE billing.welcome_campaign SET active=true',
        ],
        [
          'UPDATE billing.welcome_campaign SET free_audit=false',
          'UPDATE billing.welcome_campaign SET free_audit=true',
        ],
        ['UPDATE auth."user" SET "emailVerified"=false', 'UPDATE auth."user" SET "emailVerified"=true'],
        [
          `UPDATE billing.welcome_review SET decision='review'`,
          `UPDATE billing.welcome_review SET decision='allow'`,
        ],
      ] as const) {
        await t.admin.query(off)
        assert.equal(await x.open(), false, off)
        await assert.rejects(x.start(), { code: 'conflict' })
        await t.admin.query(on)
      }
      assert.equal(await x.open(), true)
    },
  )

  await s.test('a run without a page gives the free audit back', async () => {
    const { operationId } = await x.start()
    assert.equal(await x.rows(), 1)
    const down = () => {
      throw new Error('offline')
    }
    await processAudit(worker.db, samples(undefined, down), operationId).catch(() => {})
    assert.notEqual((await getOperation(t.app, x.owner, x.a, operationId)).status, 'completed')
    assert.equal(await x.rows(), 0)
    assert.equal(await x.open(), true)
  })

  await s.test('one free audit, also with two starts at once, and nothing is booked', async () => {
    // More than 2,000 pages are never free.
    await assert.rejects(x.start(randomUUID(), 2001), { code: 'conflict' })
    assert.equal(await x.rows(), 0)
    const both = await Promise.allSettled([x.start(), x.start()])
    const done = both.filter((r) => r.status === 'fulfilled')
    assert.equal(done.length, 1)
    assert.equal(await x.rows(), 1)
    await assert.rejects(x.start(), { code: 'conflict' })
    const { operationId } = done[0]!.value
    await processAudit(
      worker.db,
      samples(undefined, ({ path }) => articlePage(path, 40, 'plain')),
      operationId,
    )
    const job = await getOperation(t.app, x.owner, x.a, operationId)
    assert.equal(job.status, 'completed')
    assert.equal(job.chargedCents, 0)
    assert.equal(await x.open(), false)
    assert.equal(
      (await t.admin.query("SELECT FROM billing.ledger_event WHERE source='audit'")).rowCount,
      0,
    )
    // A second organization of the same person gets no further one.
    await t.admin.query('UPDATE billing.free_audit SET organization_id=$1', [t.fixture.foreignOrg])
    await t.admin.query("UPDATE jobs.operation SET status='failed'")
    assert.equal(await x.open(), false)
    // Only the own entry keeps the person from it.
    await t.admin.query('UPDATE billing.free_audit SET beneficiary=$1', [x.other.subject])
    assert.equal(await x.open(), true)
  })
})
async function disposable(t: TestSystem) {
  const db = await t.worker()
  return { db, [Symbol.asyncDispose]: () => db.close() }
}
