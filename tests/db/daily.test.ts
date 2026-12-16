import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { policy, websiteSources, organizationService } from '@crawlfoundry/core'
import { adapters } from '@crawlfoundry/core/providers'
import { openDatabase, organizations } from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { analyticsFixture } from '../tracking.ts'

await test('a daily grant survives unrelated assignments, never actual withdrawal or restore', async () => {
  await using pg = await disposablePostgres()
  const initial = await testDatabase(pg)
  const f = await seed(initial.urls.migrate, initial.epoch)
  const admin = new Client({ connectionString: initial.urls.migrate })
  const db = await openDatabase({ url: initial.urls.app, epoch: initial.epoch, policy, role: 'app' })
  await admin.connect()
  try {
    const members = organizationService(db, randomBytes(32))
    const assign = async (
      scope: 'site' | 'all',
      targets: string[],
      level: 'manage' | 'edit' = 'manage',
    ) => {
      const current = await db.read(f.owner, (tx) => organizations.info(tx, f.org))
      assert.ok(current)
      await members.change({ ...f.owner, expectedAccess: current.accessRevision }, f.org, {
        revision: current.revision,
        change: {
          action: 'permissions',
          userId: f.editor.subject,
          permission: { role: 'member', scope, targets, level, billing: false },
        },
      })
    }
    await assign('all', [])
    const { providers, calls } = analyticsFixture()
    const sources = websiteSources(db, {
      origin: 'http://127.0.0.1:3000',
      key: randomBytes(32),
      ...adapters(providers),
    })
    const result = await sources.connect(f.owner, f.a, {
      request: randomUUID(),
      input: { provider: 'tracking' },
    })
    assert.ok(result.ok && result.state.source?.fetchedAt)
    const { id } = result.state.source
    const binding = { id, feature: 'monitoring' } as const
    const status = () => sources.schedule(f.owner, f.a, { ...binding, action: 'status' })
    const enable = (version: string | null) =>
      sources.schedule(f.editor, f.a, { ...binding, action: 'enable', version })
    const on = await enable(null)
    assert.equal(on.mode, 'on')
    const count = calls.length
    await assign('site', [f.a])
    assert.deepEqual(await status(), on)
    await assign('site', [f.a, f.b])
    assert.deepEqual(await status(), on)
    await assign('all', [])
    assert.deepEqual(await status(), on)
    await assign('site', [f.b])
    await assign('site', [f.a, f.b])
    const removed = await status()
    assert.equal(removed.mode, 'blocked')
    await assert.rejects(enable(on.version), { code: 'conflict' })
    assert.equal((await enable(removed.version)).mode, 'on')
    await assign('all', [], 'edit')
    await assign('all', [])
    const downgraded = await status()
    assert.equal(downgraded.mode, 'blocked')
    const fresh = await enable(downgraded.version)
    await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1 AND organization_id=$2', [
      f.editor.subject,
      f.org,
    ])
    await admin.query('UPDATE app.membership SET active=true WHERE user_id=$1 AND organization_id=$2', [
      f.editor.subject,
      f.org,
    ])
    const returned = await status()
    assert.equal(returned.mode, 'blocked')
    assert.notEqual(fresh.version, returned.version)
    await enable(returned.version)
    assert.equal(calls.length, count)
    await admin.query(
      'UPDATE data.daily_report SET next_at=1,delivery=gen_random_uuid(),queued_at=1,ready=true',
    )
    assert.equal((await admin.query('SELECT FROM data.daily_report WHERE ready')).rowCount, 1)
    await admin.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
  } finally {
    await db.close()
    await admin.end()
  }
  const copy = await pg.create(initial.name)
  const epoch = await restore(copy.urls.migrate, policy)
  assert.notEqual(epoch, initial.epoch)
  const check = new Client({ connectionString: copy.urls.migrate })
  await check.connect()
  try {
    assert.equal((await check.query('SELECT FROM data.daily_report')).rowCount, 0)
    assert.equal(
      (
        await check.query(
          'SELECT FROM data.measurement_source WHERE snapshot IS NOT NULL AND epoch=$1',
          [initial.epoch],
        )
      ).rowCount,
      1,
    )
    assert.equal(
      (await check.query('SELECT FROM app.installation WHERE paused AND epoch=$1', [epoch])).rowCount,
      1,
    )
  } finally {
    await check.end()
  }
})
