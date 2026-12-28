import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { policy, websiteSources, organizationService } from '@crawlfoundry/core'
import { adapters } from '@crawlfoundry/core/providers'
import { daily, openDatabase, organizations } from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { setup } from '../setup.ts'
import { analyticsFixture } from '../tracking.ts'
import { hash, key, role } from './connect-link-fixture.ts'
import { traffic } from './measured-fixture.ts'

await test('a daily grant survives unrelated assignments, never actual withdrawal or restore', async () => {
  await using pg = await sharedPostgres()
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
    await admin.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [id])
    await admin.query(
      'UPDATE data.daily_report SET next_at=1,delivery=gen_random_uuid(),queued_at=1,ready=true',
    )
    // Connect support alone cannot take an existing local counter's slot.
    const connectedOnly = websiteSources(db, {
      origin: 'http://127.0.0.1:3000',
      key: randomBytes(32),
      ...adapters({}),
      tracking: () => Promise.resolve(null),
    })
    await connectedOnly.runDaily(new AbortController().signal)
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

await test('a managed daily slot waits for an installed, unpaused counter and its own runtime', async () => {
  await using stack = new AsyncDisposableStack()
  const t = stack.use(await setup())
  const { app, admin } = t
  const { owner, org, a } = t.fixture
  const call = await role(stack, t.urls.app, t.epoch)
  const link = randomUUID()
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await call(owner, 'billing.connect_local_store($1,$2)', [
    {
      id: link,
      installation: randomUUID(),
      ...key('daily'),
      monthlyLimit: 1000,
      payer: 'Studio Nord',
      origin: 'https://relay.example',
    },
    's'.repeat(80),
  ])
  await admin.query(
    `UPDATE billing.connect_local SET status='{"state":"active"}',status_at=billing.now_ms() WHERE grant_id=$1`,
    [link],
  )
  assert.equal(await call(owner, 'billing.connect_share_set($1,$2,0,1)', [link, org]), 'changed')
  const offer = { origin: 'https://stats.example', location: 'Germany' }
  const script = { websiteId: randomUUID(), proof: hash('issued') }
  const calls: string[] = []
  const sources = websiteSources(app, {
    origin: 'http://127.0.0.1:3000',
    key: randomBytes(32),
    ...adapters({}),
    tracking: (_, { mode }) => {
      calls.push(mode)
      if (mode === 'offer') return Promise.resolve({ mode, ...offer })
      if (mode === 'start' || mode === 'check') return Promise.resolve({ mode, ...script })
      if (mode === 'report') return Promise.resolve({ mode, data: traffic })
      if (mode === 'changes')
        return Promise.resolve({
          mode,
          data: { after: 0, next: 0, receivedAt: null, more: false, rows: [] },
        })
      return Promise.resolve(null)
    },
  })
  const result = await sources.connect(owner, a, {
    request: randomUUID(),
    input: { provider: 'tracking', connect: { ...offer, domain: 'garten.example' } },
  })
  assert.ok(result.ok && result.state.source?.fetchedAt)
  const { id } = result.state.source
  await sources.schedule(owner, a, { feature: 'monitoring', id, action: 'enable', version: null })
  await admin.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [id])
  await admin.query(
    'UPDATE data.daily_report SET next_at=1,delivery=gen_random_uuid(),queued_at=1,ready=true',
  )
  assert.equal(await daily.claim(app, ['tracking']), null)
  await admin.query('UPDATE data.connected_tracking SET paused=true')
  assert.equal(await daily.claim(app, ['tracking', 'connect']), null)
  await admin.query('UPDATE data.connected_tracking SET paused=false,pause_due=1')
  assert.equal(await daily.claim(app, ['connect']), null)
  await admin.query('UPDATE data.connected_tracking SET pause_due=NULL,website_id=NULL,proof=NULL')
  assert.equal(await daily.claim(app, ['connect']), null)
  await admin.query('UPDATE data.connected_tracking SET website_id=$1,proof=$2', [
    script.websiteId,
    script.proof,
  ])
  calls.length = 0
  await sources.runDaily(new AbortController().signal)
  assert.deepEqual(calls.slice(0, 3), ['check', 'report', 'changes'])
  assert.equal(
    (
      await admin.query(
        'SELECT FROM data.daily_report WHERE finished_at IS NOT NULL AND failure IS NULL',
      )
    ).rowCount,
    1,
  )
})
