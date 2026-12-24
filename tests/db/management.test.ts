import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { bind, listScopes, settings } from '@crawlfoundry/database'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'pg'
import {
  dashboard,
  jobsPage,
  registerSite,
  importSite,
  updateSettings,
  issueReader,
  revokeReader,
} from '@crawlfoundry/core'
import { setup } from '../setup.ts'

await test('consent cannot be replayed after revocation and equal customer assignments cannot swap website actions', async (suite) => {
  await using t = await setup()
  const { a, owner, org, customerA } = t.fixture
  const another = randomUUID()
  await t.admin.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'another.example')",
    [another, org, customerA],
  )
  const data = await dashboard(t.app, owner)
  const first = data.sites.find((row) => row.workspaceId === a)
  const sibling = data.sites.find((row) => row.workspaceId === another)
  assert.ok(first && sibling)
  const bound = { ...owner, expectedAccess: first.accessRevision }
  await suite.test('a different website requires a new access stamp', async () => {
    await assert.rejects(
      updateSettings(t.app, bound, sibling.workspaceId, {
        revision: 0,
        market: 'DE',
        language: 'de',
        pageLimit: 1,
        crawl: { rendering: 'auto', maxDepth: null, exclude: [] },
        name: 'wrong site',
      }),
      { code: 'forbidden' },
    )
    assert.notEqual(first.accessRevision, sibling.accessRevision)
  })
  await suite.test('late delivery does not issue another key', async () => {
    const request = {
      requestId: randomUUID(),
      client: 'local',
      kind: 'api',
      domain: first.domain,
      scope: 'audit:read',
      confirmed: true,
    } as const
    const grant = await issueReader(t.app, bound, a, request, 'http://127.0.0.1:3100')
    await revokeReader(t.app, bound, a, grant.id)
    await assert.rejects(issueReader(t.app, bound, a, request, 'http://127.0.0.1:3100'), {
      code: 'conflict',
    })
  })
  await suite.test('loss between scope lookup and settings read is a denial', async () => {
    await assert.rejects(
      t.app.write(owner, async (tx) => {
        const [scope] = await listScopes(tx, a)
        assert.ok(scope)
        await bind(tx, scope, 'start')
        await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [owner.subject])
        await settings.preferences(tx, scope)
      }),
      { code: 'forbidden' },
    )
  })
})

await test('delayed import replay and history reads recheck privileges after a database wait', async (suite) => {
  await using t = await setup()
  const { owner, editor, org, a } = t.fixture
  const site = await registerSite(t.app, owner, a, {
    domain: 'replay.test',
    organizationId: org,
    confirmed: true,
  })
  const request = randomUUID()
  const body = { mode: 'export', pageLimit: 1, files: [{ path: '/', html: '<h1>Books</h1>' }] } as const
  const replay = () =>
    importSite(t.app, owner, site.workspaceId, request, { ...body, files: [...body.files] })
  await replay()
  const lock = new Client({ connectionString: t.urls.migrate })
  await lock.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => lock.end())
  const blocked = async () => {
    for (let i = 0; i < 100; i++) {
      if (
        (
          await lock.query(
            'SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
          )
        ).rowCount
      )
        return
      await wait(25)
    }
    throw new Error('Request did not encounter the test lock')
  }
  await suite.test('a session expires while the idempotency key is locked', async () => {
    await t.admin.query(
      'UPDATE auth.session SET "expiresAt"=clock_timestamp()+interval \'1.5 seconds\' WHERE id=$1',
      [owner.sessionId],
    )
    await lock.query('BEGIN')
    try {
      await lock.query('SELECT FROM jobs.request WHERE key=$1 FOR UPDATE', [request])
      const delayed = replay()
      await blocked()
      await wait(1600)
      await lock.query('COMMIT')
      await assert.rejects(delayed, { code: 'not_found' })
    } finally {
      await lock.query('ROLLBACK')
    }
  })
  await suite.test('a module change invalidates a delayed dashboard even if re-enabled', async () => {
    const snapshot = await dashboard(t.app, editor)
    await lock.query('BEGIN')
    try {
      await lock.query('LOCK TABLE jobs.operation IN ACCESS EXCLUSIVE MODE')
      const delayed = dashboard(t.app, editor)
      await blocked()
      await t.admin.query(
        "UPDATE app.organization SET modules_version=modules_version+1,disabled_modules=ARRAY['keywords'] WHERE id=$1",
        [org],
      )
      await t.admin.query(
        "UPDATE app.organization SET modules_version=modules_version+1,disabled_modules='{}' WHERE id=$1",
        [org],
      )
      await lock.query('COMMIT')
      await assert.rejects(delayed, { code: 'conflict' })
      const current = await dashboard(t.app, editor)
      assert.notEqual(current.orgAccess, snapshot.orgAccess)
      assert.equal(current.view, snapshot.view)
    } finally {
      await lock.query('ROLLBACK')
    }
  })
  await suite.test(
    'the dashboard discards its snapshot when a reader loses membership during a lock',
    async () => {
      const { reader } = t.fixture
      assert.ok((await dashboard(t.app, reader)).sites.length)
      await lock.query('BEGIN')
      try {
        await lock.query('LOCK TABLE jobs.operation IN ACCESS EXCLUSIVE MODE')
        const delayed = dashboard(t.app, reader)
        await blocked()
        await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [reader.subject])
        await lock.query('COMMIT')
        await assert.rejects(delayed, { code: 'conflict' })
        assert.deepEqual((await dashboard(t.app, reader)).sites, [])
      } finally {
        await lock.query('ROLLBACK')
      }
    },
  )
  await suite.test('membership changes while reading an older snapshot', async () => {
    const snapshot = await dashboard(t.app, editor)
    assert.ok(snapshot.view)
    await lock.query('BEGIN')
    try {
      await lock.query('LOCK TABLE jobs.operation IN ACCESS EXCLUSIVE MODE')
      const delayed = jobsPage(t.app, editor, { view: snapshot.view, history: false })
      await blocked()
      await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [editor.subject])
      await lock.query('COMMIT')
      await assert.rejects(delayed, { code: 'conflict' })
    } finally {
      await lock.query('ROLLBACK')
    }
  })
})
