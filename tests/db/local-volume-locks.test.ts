// Orders for search volume meet a purchase of the same payer. Both take the locks in the
// same order, so nobody waits in a circle. The database repeats a deadlocked command, so
// each one has to succeed at the first try.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { buyLocalVolume, quoteLocalVolume } from '@crawlfoundry/core/local-volume'
import type { Database } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import {
  account,
  ask,
  consent,
  fresh,
  opened,
  order,
  row,
  run,
  supplier,
  town,
  towns,
} from './local-volume-fixture.ts'
import { order as buyReport } from './market-dispatch-fixture.ts'

function counted(db: Database) {
  const tries = { count: 0 }
  const wrapped: Database = {
    ...db,
    write: (actor, work) =>
      db.write(actor, (tx, queue) => {
        tries.count++
        return work(tx, queue)
      }),
    process: (work) =>
      db.process((tx) => {
        tries.count++
        return work(tx)
      }),
  }
  return { db: wrapped, tries }
}
async function blocked({ admin }: TestSystem, wanted: number) {
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(10)) {
    await admin.query('SELECT pg_stat_clear_snapshot()')
    const { rowCount } = await admin.query(
      'SELECT FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0',
    )
    if ((rowCount ?? 0) >= wanted) return
  }
  assert.fail('The other command never arrived')
}

await test('admission and dispatch wait in line with a purchase of the same payer', async (suite) => {
  await using t = await setup()
  await towns(t)
  await using open = await opened(t)
  const { a, owner } = t.fixture
  const config = account(t)
  // Holds the payer like every purchase (billing.lock_parents).
  const hold = async () => {
    await t.admin.query('BEGIN')
    await t.admin.query('SELECT FROM auth."user" WHERE id=$1 FOR UPDATE', [owner.subject])
    return () => t.admin.query('COMMIT')
  }

  await suite.test('two purchases of one person', async () => {
    const quote = await quoteLocalVolume(t.app, owner, a, ask([fresh()]), config)
    const { db, tries } = counted(t.app)
    const release = await hold()
    const both = Promise.all([
      buyLocalVolume(db, owner, a, consent(quote), config),
      buyReport(t, config, 'garten.example'),
    ])
    await blocked(t, 2)
    await release()
    const [bought] = await both
    assert.equal(tries.count, 1)
    assert.equal((await row(t, bought.id))?.state, 'queued')
  })

  await suite.test('an order leaves while the same person buys', async () => {
    const id = await order(t, config, [fresh()], { place: town + 1 })
    const { sent, send } = supplier()
    await Promise.all([
      run(open.worker, config, send).processOrder(id),
      buyReport(t, config, 'beet.example'),
      order(t, config, [fresh()], { place: town + 2 }),
    ])
    assert.equal(sent.length, 1)
    assert.equal((await row(t, id))?.state, 'complete')
  })
})
