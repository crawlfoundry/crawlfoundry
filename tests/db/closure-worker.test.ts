// The deletion as the worker runs it, the GitHub service after it and a restored backup.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { closures } from '@crawlfoundry/database'
import { migrate, restore } from '@crawlfoundry/database/migrate'
import { maintain } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { closureDriver } from '../../apps/server/src/closure-driver.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { recoveryReview } from '../recovery-review.ts'
import { setup } from '../setup.ts'
import { due, traces } from './closure-fixture.ts'

await test('the worker stops when asked, continues later and leaves others alone', async () => {
  await using t = await setup()
  const { a, b, org, owner } = t.fixture
  const worker = await t.worker()
  await using end = new AsyncDisposableStack()
  end.defer(() => worker.close())
  const state = async () =>
    (await t.admin.query<{ state: string }>('SELECT state FROM app.closure WHERE target=$1', [a]))
      .rows[0]?.state
  const domain = (
    await t.admin.query<{ domain: string }>('SELECT domain FROM app.workspace WHERE id=$1', [a])
  ).rows[0]!.domain
  // Nothing is due yet.
  await closures.eraseDue(worker)
  await due(t, 'site', a, org, owner.subject)
  await t.admin.query('UPDATE app.closure SET due_at=$1', [Date.now() + 60_000])
  await closures.eraseDue(worker)
  assert.equal(await state(), 'scheduled')
  await t.admin.query('UPDATE app.closure SET due_at=1')
  await closures.eraseDue(worker, { signal: AbortSignal.abort() })
  await closures.eraseDue(worker, { budget: 0 })
  assert.equal(await state(), 'scheduled')
  // Two workers at once share the steps.
  await Promise.all([closures.eraseDue(worker, { size: 1 }), closures.eraseDue(worker, { size: 1 })])
  assert.equal(await state(), 'erased')
  assert.deepEqual(await traces(t, [domain]), [])
  assert.equal((await t.admin.query('SELECT FROM app.workspace WHERE id=$1', [b])).rowCount, 1)
})

await test('the GitHub service forgets an erased website and a failure is tried again', async () => {
  await using t = await setup()
  const { a, b, org, owner } = t.fixture
  const worker = await t.worker()
  await using end = new AsyncDisposableStack()
  end.defer(() => worker.close())
  await due(t, 'site', a, org, owner.subject)
  await due(t, 'site', b, org, owner.subject)
  await closures.eraseDue(worker)
  const asked: string[] = []
  let broken = true
  const driver = closureDriver(t.app, (id) => {
    asked.push(id)
    return broken && id === a ? Promise.reject(new Error('offline')) : Promise.resolve()
  })
  end.defer(() => driver.close())
  await driver.run()
  assert.ok(asked.includes(a) && asked.filter((id) => id === b).length === 1)
  assert.deepEqual(await closures.erasedRepositories(t.app, []), [a])
  broken = false
  await driver.run()
  assert.deepEqual(await closures.erasedRepositories(t.app, []), [])
  const before = asked.length
  await driver.run()
  assert.equal(asked.length, before)
})

await test('a website erased after the backup is closed before anybody signs in again', async () => {
  await using pg = await sharedPostgres()
  const source = await pg.create()
  await migrate(source.urls.migrate, source.epoch, policy)
  const f = await seed(source.urls.migrate, source.epoch, {
    passwordHash: randomBytes(32).toString('hex'),
  })
  const before = new Client({ connectionString: source.urls.migrate })
  await before.connect()
  let email: string
  try {
    await before.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
    email = (
      await before.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [
        f.owner.subject,
      ])
    ).rows[0]!.email
  } finally {
    await before.end()
  }
  const backupAt = Date.now()
  const receipt = createHash('sha256')
    .update('site:' + f.a)
    .digest('hex')
  const target = await restore(source.urls.migrate, policy)
  const admin = new Client({ connectionString: source.urls.migrate })
  await admin.connect()
  try {
    const paused = await admin.query<{ at: string }>(
      "SELECT at FROM app.system_event WHERE target=$1 AND event='restore_paused'",
      [target],
    )
    const through = Number(paused.rows[0]!.at)
    const review = {
      ...recoveryReview(target, backupAt, f.owner.subject),
      through,
      reviewedAt: through,
      erasureReceiptsSha256: createHash('sha256')
        .update(receipt + '\n')
        .digest('hex'),
    }
    await maintain(source.urls.migrate, target, {
      action: 'resume',
      email,
      backupAt,
      reconciled: true,
      hash: randomBytes(32).toString('hex'),
      operatorProof: { userId: f.owner.subject, organization: null },
      review,
      erasureReceipts: [receipt],
    })
    const { rows } = await admin.query<{ kind: string; target: string; state: string }>(
      'SELECT kind,target,state FROM app.closure',
    )
    assert.deepEqual(rows, [{ kind: 'site', target: f.a, state: 'erasing' }])
  } finally {
    await admin.end()
  }
})
