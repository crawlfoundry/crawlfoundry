import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { test } from 'node:test'
import type { Client } from 'pg'
import { maintain } from '@crawlfoundry/database/operator'
import { startAudit, policy, dashboard, requireGrant } from '@crawlfoundry/core'
import { migrate } from '@crawlfoundry/database/migrate'
import { openDatabase } from '@crawlfoundry/database'
import { hashPassword, sessions } from '@crawlfoundry/server/auth'
import { secret } from '../../tools/postgres.ts'
import { setup, standard } from '../setup.ts'

const origin = 'http://127.0.0.1:3100'
const email = 'owner@demo.example'
async function blocked(db: Client, shared?: boolean) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const query =
      shared === undefined
        ? 'SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))'
        : "SELECT FROM pg_locks WHERE locktype='advisory' AND NOT granted AND mode=$1 AND database=(SELECT oid FROM pg_database WHERE datname=current_database())"
    const result = await db.query(
      query,
      shared === undefined ? [] : [shared ? 'ShareLock' : 'ExclusiveLock'],
    )
    if (result.rowCount) return
    await wait(20)
  }
  assert.fail('Expected a blocked transaction')
}

await test('a login arriving during a password reset cannot mint a fresh session using the previous password', async () => {
  const password = secret()
  await using t = await setup({ passwordHash: await hashPassword(password) })
  const auth = await sessions(t.urls.auth, origin, secret(), t.epoch)
  const hash = await hashPassword(secret())
  const { admin } = t
  try {
    await admin.query('BEGIN')
    await admin.query('SELECT FROM auth."user" WHERE email=$1 FOR UPDATE', [email])
    const reset = maintain(t.urls.migrate, t.epoch, { action: 'reset', email, hash })
    try {
      await blocked(admin)
      const login = assert.rejects(auth.login({ email, password }, new Headers({ origin })), {
        code: 'unauthorized',
      })
      await blocked(admin, true)
      await admin.query('COMMIT')
      await Promise.all([reset, login])
      assert.equal(
        (await admin.query('SELECT FROM auth.session WHERE "userId"=$1', [t.fixture.owner.subject]))
          .rowCount,
        0,
      )
    } finally {
      await admin.query('ROLLBACK')
      await reset
    }
  } finally {
    await auth.close()
  }
})

await test('upgrade checksums, old processes, role policy changes and interrupted restarts fail closed', async () => {
  await using t = await setup()
  const { admin, urls, fixture, epoch } = t
  const next = JSON.stringify({ read: ['owner', 'admin', 'manage', 'edit'], start: ['owner'] })
  const drain = () => maintain(urls.migrate, epoch, { action: 'drain' })
  const restart = (expected: string) =>
    maintain(urls.migrate, epoch, { action: 'restart', policy: expected })
  await admin.query('UPDATE app.installation SET operator_id=$1', [fixture.owner.subject])
  await assert.rejects(migrate(urls.migrate, epoch, next), /pause/i)
  await assert.rejects(migrate(urls.migrate, randomUUID(), policy), /epoch/i)
  assert.equal(await requireGrant(t.app, fixture.grant.identity), fixture.a)
  await drain()
  assert.deepEqual(await drain(), { ok: true, alreadyPaused: true })
  await assert.rejects(startAudit(t.app, fixture.editor, fixture.a, randomUUID(), standard), {
    code: 'recovery_required',
  })
  assert.equal((await admin.query('SELECT FROM pgboss.job')).rowCount, 0)
  const sum = (await admin.query<{ digest: string }>('SELECT digest FROM cf_schema.change WHERE id=2'))
    .rows[0]?.digest
  assert.ok(sum)
  await admin.query("UPDATE cf_schema.change SET digest='damaged' WHERE id=2")
  await assert.rejects(migrate(urls.migrate, epoch, next), /history/)
  await assert.rejects(restart(policy), /history/)
  await admin.query('UPDATE cf_schema.change SET digest=$1 WHERE id=2', [sum])
  await admin.query('UPDATE pgboss.version SET version=version+1')
  await assert.rejects(restart(policy), /delivery schema/)
  await admin.query('UPDATE pgboss.version SET version=version-1')
  await migrate(urls.migrate, epoch, next)
  await migrate(urls.migrate, epoch, next)
  await assert.rejects(restart(policy), /reconciliation/i)
  await admin.query(
    "INSERT INTO app.service_check(name,seen,ready) VALUES ('worker',$1,true),('browser',$1,true)",
    [Date.now()],
  )
  await restart(next)
  assert.equal((await admin.query('SELECT FROM app.service_check')).rowCount, 0)
  assert.deepEqual(await restart(next), { ok: true, alreadyActive: true })
  await assert.rejects(dashboard(t.app, fixture.owner), { code: 'recovery_required' })
  const current = await openDatabase({ url: urls.app, role: 'app', epoch, policy: next })
  try {
    await assert.rejects(requireGrant(current, fixture.grant.identity), { code: 'unauthorized' })
    assert.equal((await dashboard(current, fixture.reader)).sites.length, 0)
    assert.equal((await dashboard(current, fixture.owner)).sites.length, 2)
    await admin.query("INSERT INTO cf_schema.change VALUES (999,'later')")
    await assert.rejects(dashboard(current, fixture.owner), { code: 'recovery_required' })
  } finally {
    await current.close()
  }
})

await test('an update cannot preempt setup or pass an uncommitted admission', async () => {
  await using t = await setup()
  const { admin, fixture, urls, epoch } = t
  const drain = () => maintain(urls.migrate, epoch, { action: 'drain' })
  await assert.rejects(drain(), /setup/i)
  await admin.query('UPDATE app.installation SET operator_id=$1', [fixture.owner.subject])
  await admin.query('BEGIN')
  await admin.query('SELECT FROM billing.wallet WHERE organization_id=$1 FOR UPDATE', [fixture.org])
  const create = startAudit(t.app, fixture.editor, fixture.a, randomUUID(), standard)
  try {
    await blocked(admin)
    const refused = assert.rejects(drain(), /pending/)
    await blocked(admin, false)
    await admin.query('COMMIT')
    await Promise.all([create, refused])
    assert.equal((await admin.query('SELECT FROM app.installation WHERE NOT paused')).rowCount, 1)
    assert.equal((await admin.query("SELECT FROM jobs.operation WHERE status='queued'")).rowCount, 1)
  } finally {
    await admin.query('ROLLBACK')
    await create
  }
})
