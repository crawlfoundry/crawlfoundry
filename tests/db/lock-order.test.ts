// Purchases lock their payer before the website (billing.lock_parents). Every command here
// meets another one in the order that once ended in a deadlock. All writes are committed.
// The database repeats a deadlocked command, so each one has to succeed at the first try.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { automationService, googleAccounts, storeDocument } from '@crawlfoundry/core'
import { runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import {
  bind,
  domainProfile,
  listScopes,
  modules,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'

// Counts how often the database had to run the writes of one command.
function counted(db: Database) {
  const tries = { count: 0 }
  const wrapped: Database = {
    ...db,
    write: (actor, run) =>
      db.write(actor, (tx, queue) => {
        tries.count++
        return run(tx, queue)
      }),
    process: (run) =>
      db.process((tx) => {
        tries.count++
        return run(tx)
      }),
  }
  return { db: wrapped, tries }
}

// How many commands wait for a lock. A gate stays inside its transaction, which would
// keep seeing the first snapshot.
async function blocked({ admin }: TestSystem) {
  await admin.query('SELECT pg_stat_clear_snapshot()')
  const { rowCount } = await admin.query(
    `SELECT FROM pg_stat_activity WHERE datname=current_database()
       AND cardinality(pg_blocking_pids(pid))>0`,
  )
  return rowCount ?? 0
}
async function until(ready: () => Promise<boolean>) {
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(10)) if (await ready()) return
  assert.fail('The other command never arrived')
}

await test('commands on one website never wait for each other in a circle', async (suite) => {
  await using t = await setup()
  const { a, b, c, org, foreignOrg, owner, editor, reader, other } = t.fixture
  const waiting = () => blocked(t)
  const worker = await t.worker()
  try {
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const manager = { ...owner, expectedAccess: scope.stamp }
    const weekly = async (title: string) => {
      const id = DocumentId.parse(randomUUID())
      await storeDocument(t.app, manager, a, {
        id,
        title,
        version: null,
        maximumCents: 0,
        body: {
          kind: 'report',
          language: 'de',
          layout: 'ledger',
          period: { from: '2026-01-01', to: '2026-01-31' },
          intro: 'Bericht',
          sections: [{ heading: 'Audit', date: '2026-01-31', source: 'Audit', text: 'OK' }],
        },
      })
      return automationService(t.app).createSchedule(manager, a, {
        toolKind: 'reports',
        name: title,
        scope: { kind: 'reports', reportId: id },
        rhythm: {
          frequency: 'weekly',
          weekdays: [1],
          timeOfDay: '06:00',
          timezone: 'UTC',
          startDate: '2026-01-01',
        },
      })
    }
    const due = (id: string) =>
      t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
        id,
        Date.now() - 1000,
      ])
    // A tick with one due schedule looks for it and then starts it.
    const perTick = 2
    // Purchases of the owner stop at their first lock until everyone is in place.
    const gate = async () => {
      await t.admin.query('BEGIN')
      await t.admin.query('SELECT FROM auth."user" WHERE id=$1 FOR UPDATE', [owner.subject])
      return () => t.admin.query('COMMIT')
    }

    await suite.test('a due schedule and "Run now"', async () => {
      const planned = await weekly('Geplant')
      const pressed = await weekly('Knopf')
      await due(planned.id)
      const plan = counted(worker)
      const press = counted(t.app)
      const open = await gate()
      const tick = runAutomationPlannerTick(plan.db)
      await until(async () => (await waiting()) === 1)
      const run = automationService(press.db).runNow(manager, a, pressed.id)
      await until(async () => (await waiting()) === 2)
      await open()
      assert.equal(await tick, 1)
      assert.equal((await run).status, 'started')
      assert.deepEqual([plan.tries.count, press.tries.count], [perTick, 1])
    })

    await suite.test('"Run now" and another command of the same person', async () => {
      const pressed = await weekly('Knopf und Google')
      const press = counted(t.app)
      const other = counted(t.app)
      const open = await gate()
      const run = automationService(press.db).runNow(manager, a, pressed.id)
      await until(async () => (await waiting()) === 1)
      let done = false
      const google = googleAccounts(other.db, 'https://app.example', randomBytes(32), {
        external: false,
      })
        .syncSearchRows(manager, a, {})
        .finally(() => (done = true))
      await until(async () => done || (await waiting()) === 2)
      await open()
      assert.equal((await run).status, 'started')
      assert.equal((await google).ok, false)
      assert.deepEqual([press.tries.count, other.tries.count], [1, 1])
    })

    await suite.test('a due schedule and a colleague who stores a row of the customer', async () => {
      const planned = await weekly('Geplant und Domain')
      await due(planned.id)
      const plan = counted(worker)
      let tries = 0
      let tick: Promise<number> | undefined
      await t.app.write(editor, async (tx) => {
        tries++
        const [s] = await listScopes(tx, a)
        assert.ok(s)
        await bind(tx, s, 'start')
        await modules.lock(tx, s, 'keywords')
        if (!tick) {
          tick = runAutomationPlannerTick(plan.db)
          await until(async () => (await waiting()) === 1)
        }
        await domainProfile.open(tx, s, 'lock-order.example', 'domainOverview')
      })
      assert.equal(await tick, 1)
      assert.deepEqual([plan.tries.count, tries], [perTick, 1])
    })

    await suite.test('"Run now" starts over when its payer changes meanwhile', async () => {
      const pressed = await weekly('Neuer Zahler')
      const press = counted(t.app)
      const open = await gate()
      const run = automationService(press.db).runNow(manager, a, pressed.id)
      await until(async () => (await waiting()) === 1)
      await t.admin.query('UPDATE jobs.automation_schedule SET created_by=$2 WHERE id=$1', [
        pressed.id,
        editor.subject,
      ])
      await open()
      assert.equal((await run).status, 'started')
      assert.equal(press.tries.count, 2)
    })

    await suite.test('whoever may not start a run cannot lock its payer', async () => {
      const { id } = await weekly('Fremder Zahler')
      // Nobody else locks a wallet here, so a refused second lock belongs to this command.
      const held = () =>
        t.admin
          .query('SELECT FROM billing.wallet WHERE organization_id=ANY($1) FOR UPDATE NOWAIT', [
            [org, foreignOrg],
          ])
          .then(
            () => false,
            (error: unknown) => {
              assert.equal((error as { code?: string }).code, '55P03')
              return true
            },
          )
      const lock = (who: Principal, site: WorkspaceId, schedule: string, action = 'start') =>
        t.app.write(who, async (tx) => {
          const [s] = await listScopes(tx, site)
          assert.ok(s)
          // The application already refuses a reader here. The function has to refuse alone.
          await bind(tx, s, s.writable ? 'start' : 'read')
          await tx.execute(sql`SELECT set_config('cf.action',${action},true)`)
          await tx.execute(sql`SELECT jobs.lock_automation_payer(${site},${schedule})`)
          return held()
        })
      assert.equal(await lock(owner, a, id), true)
      await assert.rejects(lock(reader, a, id), { code: 'forbidden' })
      await assert.rejects(lock(owner, a, id, 'read'), { code: 'forbidden' })
      assert.equal(await lock(editor, a, id), false, 'the edit level may not buy for the creator')
      assert.equal(await lock(other, c, id), false, 'foreign organization')
      assert.equal(await lock(owner, b, id), false, 'another website')
      assert.equal(await lock(owner, a, randomUUID()), false, 'unknown schedule')
    })
  } finally {
    await worker.close()
  }
})

await test('two purchases at the same time never spend the same balance', async () => {
  await using t = await setup({ price: 100 })
  const { org, a, b, customerA, customerB, owner, editor } = t.fixture
  const first = new Client({ connectionString: t.urls.migrate })
  const second = new Client({ connectionString: t.urls.migrate })
  // Another person buys for another website, so only the balance connects the two.
  const buy = async (db: Client, site: string, customer: string, person: string) => {
    await db.query('BEGIN')
    await db.query('SELECT billing.lock_parents($1,$2,$3,$4)', [site, org, customer, person])
    const { rows } = await db.query<{ ok: boolean }>(
      "SELECT billing.wallet_reserve($1,'market',$2,$3,600,600,1,$4) AS ok",
      [org, randomUUID(), person, Date.now()],
    )
    return rows[0]?.ok
  }
  try {
    await Promise.all([first.connect(), second.connect()])
    assert.equal(await buy(first, a, customerA, owner.subject), true)
    const late = buy(second, b, customerB, editor.subject)
    await until(async () => (await blocked(t)) === 1)
    await first.query('COMMIT')
    assert.equal(await late, false)
    await second.query('COMMIT')
    const { rows } = await t.admin.query(
      'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
      [org],
    )
    assert.deepEqual(rows, [{ balance: 1000, reserved: 600 }])
  } finally {
    await Promise.all([first.end(), second.end()])
  }
})
