import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { Connection, SourceState, ConnectResult, Behavior } from '@crawlfoundry/contracts/sources'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { ok, featureClient } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'

await test('monitoring binds the provider, script, reports and authorization to a single site', async (suite) => {
  const { providers, calls, remote, state } = analyticsFixture()
  await using handles = new AsyncDisposableStack()
  const t = handles.use(await local({ providers, worker: false }))
  const owner = await featureClient(t, 'owner'),
    other = await featureClient(t, 'other')
  const reader = await featureClient(t, 'reader'),
    editor = await featureClient(t, 'editor')
  const { a, b, c } = t.fixture
  const root = t.origin + '/api/website-analytics'
  const status = 'sources/monitoring',
    refresh = 'sources/refresh',
    connect = 'sources/connect',
    disconnect = 'sources/disconnect'
  const draft = { request: randomUUID(), input: { provider: 'tracking' } }
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  handles.defer(() => admin.end())
  const age = () =>
    admin.query('UPDATE data.measurement_source SET attempted_at=1 WHERE workspace_id=$1', [a])
  await suite.test(
    'readers and editors cannot run provider calls or get a private installation snippet',
    async () => {
      for (const client of [reader, editor]) {
        await expectProblem(await client.call(connect, draft), 403)
        await expectProblem(
          await client.call('sources/sites', {
            provider: 'umami',
            auth: { kind: 'cloud', token: 'abc' },
          }),
          403,
        )
      }
      await expectProblem(await other.call(connect, draft, a), 404)
      await expectProblem(await owner.call(connect, draft, c), 404)
      await expectProblem(await owner.call(connect, draft, b, { 'X-Crawl-Access': 'invalid' }), 403)
      assert.equal(calls.length, 0)
    },
  )
  const first = ConnectResult.parse(await ok(await owner.call(connect, draft)))
  assert.ok(first.ok && first.state.source && first.state.install)
  const source = Connection.parse(first.state.source)
  const id = source.id,
    proof = first.state.install.proof,
    host = source.label
  const binding = { id, feature: 'monitoring' },
    touch = { ...binding, automatic: false }
  const latest = async () => SourceState.parse(await ok(await owner.call(status))).source
  const diagnostics = async (client = owner, site = a) =>
    (await client.dashboard()).sites.find((row) => row.workspaceId === site)?.indicators?.traffic
      ?.management
  assert.deepEqual(await diagnostics(), {
    provider: 'tracking',
    permitted: true,
    restored: false,
    failure: null,
    receivedAt: null,
  })
  for (const client of [reader, editor, other]) assert.equal(await diagnostics(client), undefined)
  assert.equal(await diagnostics(owner, b), undefined)
  assert.equal(SourceState.parse(await ok(await reader.call(status))).install, null)
  assert.equal(SourceState.parse(await ok(await owner.call(status, undefined, b))).source, null)
  assert.equal(source.snapshot?.kind, 'traffic')
  assert.equal(JSON.stringify(source).includes('private'), false)
  assert.equal(JSON.stringify(source).includes('redacted'), false)
  const previous = calls.length
  const replay = ConnectResult.parse(await ok(await owner.call(connect, draft)))
  assert.ok(replay.ok && replay.state.source?.id === id)
  assert.equal(calls.length, previous)
  await expectProblem(await owner.call(refresh, touch, b), 409)
  await expectProblem(await owner.call(disconnect, binding, b), 409)
  const visit = { type: 'event', payload: { website: id, hostname: host, url: '/garden', proof } }
  const post = (path: string, data: unknown, origin = 'https://' + host) =>
    fetch(root + path, {
      method: 'POST',
      headers: {
        origin,
        'content-type': 'application/json',
        'x-umami-website-id': id,
        'x-umami-hostname': host,
      },
      body: JSON.stringify(data),
    })
  const aggregate = { id, host, proof, path: '/garden', events: [{ event: '50', target: '', count: 1 }] }
  await suite.test(
    'only accepted page views count as received, behavior cannot manufacture a view or collect query strings',
    async () => {
      const revisions = async () => {
        const { sites } = await owner.dashboard()
        return [a, b].map((id) => sites.find((s) => s.workspaceId === id)?.revision)
      }
      const [initial, otherRevision] = await revisions()
      assert.ok(initial !== undefined)
      const send = '/api/send'
      await expectProblem(await post(send, visit, 'https://different.example'), 403)
      await expectProblem(
        await post(send, { type: 'event', payload: { ...visit.payload, proof: 'a'.repeat(64) } }),
        403,
      )
      for (const extra of [
        { url: '/garden?token=redacted' },
        { url: '/admin' },
        { ip: '127.0.0.1' },
        { title: 'private' },
        { referrer: 'https://site.test/path' },
        { id: 'visitor' },
      ]) {
        await expectProblem(
          await post(send, { type: 'event', payload: { ...visit.payload, ...extra } }),
          400,
        )
      }
      await expectProblem(await post('/behavior', aggregate), 403)
      await expectProblem(
        await post('/behavior', { ...aggregate, events: [{ event: 'view', count: 1, target: '' }] }),
        400,
      )
      assert.equal((await latest())?.receivedAt, null)
      assert.deepEqual(await revisions(), [initial, otherRevision])
      assert.deepEqual(await ok(await post(send, visit)), { cache: 'example' })
      assert.ok((await latest())?.receivedAt)
      assert.equal((await diagnostics())?.receivedAt, (await latest())?.receivedAt)
      for (let i = 0; i < 2; i++) assert.equal((await post('/behavior', aggregate)).status, 204)
      const data = Behavior.parse(
        await ok(await reader.call('sources/behavior', { id, page: '/garden' })),
      )
      assert.deepEqual(data.pages, ['/garden'])
      assert.deepEqual(await revisions(), [initial + 1, otherRevision])
      assert.equal(data.summaries, undefined)
      assert.equal(data.events.find((e) => e.event === '50')?.count, 2)
      await expectProblem(await owner.call('sources/behavior', { id, page: null }, b), 404)
      await admin.query('UPDATE app.installation SET enabled=false')
      await expectProblem(await post(send, visit), 403)
      await admin.query('UPDATE app.installation SET enabled=true')
    },
  )
  await suite.test(
    'the top 100 paths use one UTC window without fabricating missing observations',
    async () => {
      const report = async () =>
        Behavior.parse(await ok(await reader.call('sources/behavior', { id, page: null })))
      // A late event may outlive its original view in the 30-day window.
      assert.equal((await post('/behavior', { ...aggregate, path: '/previous-period' })).status, 204)
      const first = await report()
      assert.equal(first.events.find((e) => e.event === '50')?.count, 3)
      assert.deepEqual(first.pages, ['/garden'])
      assert.deepEqual(first.summaries, [
        { path: '/garden', views: 1, scroll75: null, clicks: null, dead: null, rage: null },
      ])
      assert.equal(first.partial, false)
      const start = first.period
      assert.ok(start)
      assert.equal(Date.parse(start.to) - Date.parse(start.from), 29 * 86400_000)
      assert.equal(
        (
          await post('/behavior', {
            ...aggregate,
            events: [
              { event: '75', target: '', count: 1 },
              { event: 'cell', target: '1', count: 5 },
              { event: 'cell', target: '4', count: 3 },
              { event: 'dead', target: '1', count: 2 },
              { event: 'rage', target: '4', count: 1 },
            ],
          })
        ).status,
        204,
      )
      await admin.query(
        `INSERT INTO data.page_behavior(source,day,path,event,target,count)
      SELECT $1,($2::date-DATE '1970-01-01')-d,'/garden','view','',n FROM (VALUES(29,20),(30,99),(-1,43)) x(d,n)
      UNION ALL SELECT $1::uuid,($2::date-DATE '1970-01-01'),'/post-'||n,'view','',1 FROM generate_series(1,111) n`,
        [id, start.to],
      )
      const all = await report()
      assert.equal(all.partial, true)
      assert.equal(all.pages.length, 100)
      assert.deepEqual(all.summaries?.[0], {
        path: '/garden',
        views: 21,
        scroll75: 1,
        clicks: 8,
        dead: 2,
        rage: 1,
      })
      assert.equal(all.events.find((e) => e.event === 'view')?.count, 132)
      assert.equal(all.summaries?.[1]?.clicks, null)
      const single = Behavior.parse(
        await ok(await reader.call('sources/behavior', { id, page: '/post-11' })),
      )
      assert.deepEqual(single.events, [{ event: 'view', target: '', count: 1 }])
      assert.deepEqual(single.pages, all.pages)
      await expectProblem(await other.call('sources/behavior', { id, page: null }, a), 404)
    },
  )
  await suite.test('provider downtime preserves the last successful snapshot', async () => {
    await age()
    state.down = true
    const stale = SourceState.parse(await ok(await owner.call(refresh, touch))).source
    assert.equal(stale?.failure, 'unavailable')
    assert.equal((await diagnostics())?.failure, 'unavailable')
    assert.deepEqual(stale?.snapshot, source.snapshot)
    assert.equal(stale?.fetchedAt, source.fetchedAt)
    state.down = false
  })
  await suite.test(
    'module withdrawal and disconnect invalidate all previous scripts and late provider responses',
    async () => {
      const toggle = 'settings/modules'
      await ok(
        await owner.call(toggle, {
          level: 'organization',
          feature: 'monitoring',
          version: 0,
          enabled: false,
        }),
      )
      await expectProblem(await owner.call(status), 403)
      await expectProblem(await post('/api/send', visit), 403)
      await ok(
        await owner.call(toggle, {
          level: 'organization',
          feature: 'monitoring',
          version: 1,
          enabled: true,
        }),
      )
      const started = Promise.withResolvers<void>(),
        pause = Promise.withResolvers<void>()
      await age()
      state.hold = () => {
        started.resolve()
        return pause.promise
      }
      const job = owner.call(refresh, touch)
      await started.promise
      try {
        const before = calls.length
        await ok(await owner.call(refresh, touch))
        assert.equal(calls.length, before)
        await ok(await owner.call(disconnect, binding))
      } finally {
        pause.resolve()
        delete state.hold
      }
      await expectProblem(await job, 409)
      assert.equal(await latest(), null)
      await expectProblem(await post('/api/send', visit), 403)
      await expectProblem(await post('/behavior', aggregate), 403)
      await expectProblem(await owner.call(connect, draft), 409)
      assert.equal((await admin.query('SELECT FROM data.page_behavior')).rowCount, 0)
      await expectProblem(await reader.call('sources/behavior', { id, page: null }), 404)
    },
  )
  await suite.test(
    'the chosen external website must match, credentials are sealed and private',
    async () => {
      const login = {
        provider: 'umami',
        auth: {
          kind: 'server',
          address: 'https://metrics.example',
          username: 'self',
          password: 'only-inside-service',
        },
      }
      const input = { request: randomUUID(), input: { login, target: remote } }
      assert.deepEqual(await ok(await owner.call(connect, input, b)), { ok: false, issue: 'mismatch' })
      const result = ConnectResult.parse(await ok(await owner.call(connect, input)))
      assert.ok(result.ok && result.state.source?.snapshot)
      const body = JSON.stringify(result)
      assert.equal(body.includes(login.auth.password), false)
      const sealed = (
        await admin.query<{ sealed: string }>(
          'SELECT sealed FROM data.measurement_source WHERE workspace_id=$1',
          [a],
        )
      ).rows[0]?.sealed
      assert.ok(sealed && !sealed.includes(login.auth.password))
      await admin.query(
        "UPDATE data.measurement_source SET sealed=repeat('a',90),attempted_at=1 WHERE workspace_id=$1",
        [a],
      )
      const prior = calls.length
      const failed = SourceState.parse(
        await ok(await owner.call(refresh, { ...touch, id: result.state.source.id })),
      )
      assert.ok(failed.source?.failure)
      assert.equal(calls.length, prior)
    },
  )
})
