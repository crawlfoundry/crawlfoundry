import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { bingService, Fault, googleAccounts } from '@crawlfoundry/core'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { StorageError, type Principal } from '@crawlfoundry/database'
import { agentServer, without, type Reply } from '../agent.ts'
import { bingApp, bingWorld } from '../bing.ts'
import { setup } from '../setup.ts'
import { signIn } from './route-access-fixture.ts'

const code = (expected: string) => (error: unknown) =>
  (error instanceof Fault || error instanceof StorageError) && error.code === expected

await test('the own website at Bing', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner, customerA } = t.fixture
  const people = await signIn(t)
  const world = bingWorld()
  const key = randomBytes(32)
  const origin = 'https://app.example'
  const service = bingService(t.app, origin, key, { app: () => bingApp, send: world.send })
  const count = async (table: string) => {
    const { rows } = await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)
    return rows[0]?.n
  }
  const accounts = () => count("app.google_account WHERE provider='bing'")
  const ready = () => t.admin.query('UPDATE data.bing_site SET attempted_at=attempted_at-600000')
  async function signInAtBing(actor: Principal, site: WorkspaceId, account: string, shared = false) {
    const { url } = await service.begin(actor, site, { shared })
    const state = new URL(url).searchParams.get('state') ?? ''
    return { state, ...(await service.finish(actor, state, account)) }
  }

  await suite.test('a sign-in is kept only when it covers the website', async () => {
    assert.deepEqual(await service.connect(owner, a), {
      ...{ workspaceId: a, configured: true, connection: null },
    })
    assert.equal((await signInAtBing(owner, a, 'empty')).outcome, 'missing')
    assert.equal((await signInAtBing(owner, a, 'unbekannt')).outcome, 'failed')
    const { url } = await service.begin(owner, a, { shared: false })
    const cancelled = new URL(url).searchParams.get('state') ?? ''
    assert.equal((await service.finish(owner, cancelled, null)).outcome, 'cancelled')
    await assert.rejects(service.finish(owner, cancelled, 'one'), code('forbidden'))
    assert.equal(await accounts(), 0)
    const done = await signInAtBing(owner, a, 'one')
    assert.deepEqual([done.site, done.outcome], [a, 'connected'])
    await assert.rejects(service.finish(owner, done.state, 'one'), code('forbidden'))
    const { connection } = await service.read(owner, a)
    assert.partialDeepStrictEqual(connection, {
      ...{ address: 'http://garten.example/', signedIn: true, usable: true, fetchedAt: null },
    })
    const { rows } = await t.admin.query<{ sealed: string }>('SELECT sealed FROM app.google_account')
    assert.ok(!JSON.stringify(rows).includes('refresh-one'))
  })

  await suite.test('requests of Google and Bing never stand in for each other', async () => {
    const google = googleAccounts(t.app, origin, key, {
      ...{ external: true, externalSend: world.send },
      google: { clientId: 'x.apps.googleusercontent.com', clientSecret: 'fixture', testing: true },
    })
    const state = (url: string) => new URL(url).searchParams.get('state') ?? ''
    const bing = await service.begin(owner, a, { shared: false })
    await assert.rejects(google.finish(owner, state(bing.url), 'one'), code('forbidden'))
    const draft = { provider: 'gsc', label: 'Konto', shared: false } as const
    const other = await google.begin(owner, a, draft)
    await assert.rejects(service.finish(owner, state(other.url), 'one'), code('forbidden'))
  })

  await suite.test('one fetch stores days, weeks and links and rests a minute', async () => {
    const { connection } = await service.refresh(owner, a)
    assert.partialDeepStrictEqual(connection, {
      ...{ failure: null, loading: false, from: '2026-12-19', to: '2026-12-20' },
    })
    assert.ok(connection?.fetchedAt)
    await assert.rejects(service.refresh(owner, a), code('rate_limited'))
    const part = { skip: 0, size: 50 }
    const queries = await service.rows(people.reader, a, 'query', 1, part)
    assert.deepEqual(queries, {
      ...{ total: 2, from: '2026-12-18', to: '2026-12-24', compared: true },
      items: [
        {
          ...{ name: 'rosen schneiden', clicks: 5, impressions: 100, position: 4 },
          ...{ clicksBefore: 2, impressionsBefore: 80 },
        },
        {
          ...{ name: 'beet anlegen', clicks: 1, impressions: 30, position: 9 },
          ...{ clicksBefore: 0, impressionsBefore: 0 },
        },
      ],
    })
    const both = await service.rows(owner, a, 'query', 4, { ...part, search: 'ROSEN' })
    assert.deepEqual(
      [both.total, both.compared, both.items[0]?.clicks, both.items[0]?.position],
      [1, false, 7, 4.9],
    )
    const pages = await service.rows(owner, a, 'page', 4, part)
    assert.deepEqual(
      pages.items.map(({ name, clicks }) => [name, clicks]),
      [['/rosen', 5]],
    )
    assert.equal((await service.links(owner, a, part)).items[0]?.from[0]?.anchor, 'Rosen')
    // Week by week, also a week in which the row is missing.
    const weeks = async (kind: 'query' | 'page', name: string | null) =>
      (await service.course(people.reader, a, kind, name, 4)).map(
        ({ week, clicks, impressions, position }) => [week, clicks, impressions, position],
      )
    assert.deepEqual(await weeks('query', 'beet anlegen'), [
      ['2026-12-11', 0, 0, null],
      ['2026-12-18', 1, 30, 9],
    ])
    assert.deepEqual(await weeks('query', null), [
      ['2026-12-11', 2, 80, 6],
      ['2026-12-18', 6, 130, 5.2],
    ])
    // The days in the shape of a Search Console report, each with the position of its week.
    const { course, index } = await service.summary(people.reader, a, 1)
    assert.partialDeepStrictEqual(course, {
      previous: null,
      current: {
        period: { from: '2026-12-14', to: '2026-12-20' },
        availableFrom: '2026-12-19',
        days: [
          { date: '2026-12-19', clicks: 3, impressions: 40, position: 5.2 },
          { date: '2026-12-20', clicks: 4, impressions: 41, position: 5.2 },
        ],
      },
    })
    assert.partialDeepStrictEqual(index, { now: { day: '2026-12-20', pages: 120 }, before: null })
    // Nothing doubles when Bing delivers the same weeks again, and earlier weeks stay.
    world.answers.GetQueryStats = (world.answers.GetQueryStats as unknown[]).slice(0, 1)
    await ready()
    await service.refresh(owner, a)
    assert.equal((await service.rows(owner, a, 'query', 1, part)).total, 1)
    assert.equal((await service.rows(owner, a, 'query', 4, part)).items[0]?.clicks, 7)
  })

  await suite.test('a failure keeps the values and names its reason', async () => {
    await ready()
    world.state.refuse = 4
    const busy = await service.refresh(owner, a)
    assert.deepEqual([busy.connection?.failure, busy.connection?.to], ['quota', '2026-12-20'])
    delete world.state.refuse
    world.revoked.add('one')
    await ready()
    assert.equal((await service.refresh(owner, a)).connection?.failure, 'access')
    world.revoked.clear()
    // Signing in again repairs the same sign-in for every website that uses it.
    const { rows } = await t.admin.query('SELECT id FROM app.google_account')
    assert.equal((await signInAtBing(owner, a, 'one')).outcome, 'connected')
    assert.deepEqual((await t.admin.query('SELECT id FROM app.google_account')).rows, rows)
    assert.equal((await service.read(owner, a)).connection?.failure, null)
  })

  await suite.test('a colleague uses the sign-in only when it is shared', async () => {
    await t.admin.query("UPDATE app.workspace SET domain='fremd.example' WHERE id=$1", [b])
    assert.equal((await service.connect(people.admin, b)).connection, null)
    const seen = await service.read(people.admin, a)
    assert.deepEqual([seen.connection?.usable, seen.connection?.signedIn], [false, true])
    await t.admin.query('UPDATE app.google_account SET shared=true')
    const linked = await service.connect(people.admin, b)
    assert.partialDeepStrictEqual(linked.connection, { usable: true, failure: null })
    assert.equal(linked.connection?.address, 'https://fremd.example/')
    await service.disconnect(people.admin, b)
    // Another website still reads with it.
    assert.equal(await accounts(), 1)
  })

  await suite.test('roles and foreign organizations', async () => {
    await ready()
    const sent = world.calls.length
    for (const person of [people.reader, people.editor]) {
      assert.ok((await service.read(person, a)).connection)
      for (const run of [
        () => service.refresh(person, a),
        () => service.connect(person, a),
        () => service.begin(person, a, { shared: false }),
        () => service.disconnect(person, a),
      ])
        await assert.rejects(run, code('forbidden'))
    }
    for (const person of [people.client, people.billing, people.foreign])
      for (const run of [
        () => service.read(person, a),
        () => service.refresh(person, a),
        () => service.disconnect(person, a),
        () => service.rows(person, a, 'query', 4, { skip: 0, size: 1 }),
        () => service.summary(person, a, 4),
        () => service.course(person, a, 'query', null, 4),
      ])
        await assert.rejects(run, code('not_found'))
    assert.equal(world.calls.length, sent)
    const switched = { ...bingApp, clientId: 'another-client' }
    const moved = bingService(t.app, origin, key, { app: () => switched, send: world.send })
    assert.equal((await moved.refresh(owner, a)).connection?.failure, 'access')
    const off = bingService(t.app, origin, key, { app: () => undefined, send: world.send })
    assert.equal((await off.read(owner, a)).configured, false)
    await assert.rejects(off.begin(owner, a, { shared: false }), code('unavailable'))
  })

  await suite.test('a connection that ends during a fetch leaves nothing behind', async () => {
    await ready()
    world.state.during = async () => {
      await t.admin.query('DELETE FROM data.bing_site')
      delete world.state.during
    }
    assert.equal((await service.refresh(owner, a)).connection, null)
    assert.equal(await count('data.bing_row'), 0)
    assert.equal(world.calls.at(-1)?.method, 'token')
    assert.equal((await service.connect(owner, a)).connection?.failure, null)
  })

  await suite.test('programs read, fetch and disconnect with their own rights', async () => {
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    const { clientId, clientSecret: secret } = bingApp
    const settings = providerSettingsService(t.app, key, providerHub(t.app, key), undefined, world.send)
    const saved = await settings.save(owner, {
      ...{ kind: 'bing', version: 0, settings: { clientId }, secret },
    })
    assert.ok(saved.ok)
    await using server = await agentServer(t, {
      ...{ connectionKey: key, providers: { external: true, externalSend: world.send } },
    })
    const data = (reply: Reply) => {
      assert.equal(reply.status, 200, reply.text)
      return reply.body.data
    }
    const program = await server.connect('mcp')
    const see = { site: a, view: 'summary', series: true }
    const summary = await server.call(program, 'bing_performance', see)
    assert.partialDeepStrictEqual(data(summary), {
      connection: { state: 'connected', address: 'http://garten.example/', issue: null },
      ...{ figures: { clicks: 7, impressions: 81, ctr: 8.6, position: 4 }, before: null },
      series: [{ date: '2026-12-19', clicks: 3 }, { date: '2026-12-20' }],
      index: { date: '2026-12-20', pages: 120, links: 34, crawlErrors: 2, blockedByRobots: 1 },
    })
    assert.equal(summary.body.source, 'bing')
    assert.ok(!summary.text.includes('refresh-') && !summary.text.includes('access-one'))
    const queries = { site: a, view: 'queries', limit: 1 }
    const list = await server.call(program, 'bing_performance', queries)
    assert.partialDeepStrictEqual(data(list), { items: [{ query: 'rosen schneiden', clicks: 5 }] })
    assert.deepEqual(list.body.untrusted, ['items.query'])
    // Without Search Console every row stands at Bing only.
    const beside = await server.call(program, 'bing_performance', { site: a, view: 'compare' })
    assert.partialDeepStrictEqual(data(beside), {
      ...{ googlePeriod: null, bingPeriod: { to: '2026-12-24' } },
      counts: { all: 1, only: 1 },
      items: [{ query: 'rosen schneiden', page: null, google: null, bing: { clicks: 5, position: 4 } }],
    })
    assert.partialDeepStrictEqual(beside.body.missing, [
      { fields: ['items.google'], reason: 'not_measured' },
    ])
    const row = { site: a, view: 'course', query: 'rosen schneiden' }
    assert.partialDeepStrictEqual(data(await server.call(program, 'bing_performance', row)), {
      items: [{ week: '2026-12-18', clicks: 5, impressions: 100, position: 4 }],
    })
    await ready()
    assert.partialDeepStrictEqual(
      data(await server.call(program, 'search_sync', { action: 'bing', site: a })),
      {
        ...{ state: 'connected', issue: null },
      },
    )

    const sent = world.calls.length
    await ready()
    const reader = await server.connect('mcp', { rights: without('search_console', 'run') })
    assert.equal((await server.call(reader, 'search_sync', { action: 'bing', site: a })).status, 403)
    const keeper = await server.connect('mcp', { rights: without('search_console', 'delete') })
    assert.equal(
      (await server.call(keeper, 'search_disconnect', { action: 'bing', site: a })).status,
      403,
    )
    const elsewhere = await server.connect('api', { customer: customerA, sites: [a] })
    for (const site of [b, c])
      for (const [method, path] of [
        ['GET', ''],
        ['GET', '/queries'],
        ['GET', '/pages'],
        ['GET', '/links'],
        ['GET', '/compare'],
        ['GET', '/course'],
        ['POST', '/runs'],
        ['DELETE', ''],
      ] as const) {
        const at = `/api/v1/sites/${site}/search-console/bing${path}`
        const refused = await server.rest(elsewhere, method, at, method === 'POST' ? {} : undefined)
        assert.deepEqual([refused.status, refused.body.error], [404, 'not_found'], method + path)
      }
    assert.equal(world.calls.length, sent)
    assert.deepEqual(
      data(await server.call(program, 'search_disconnect', { action: 'bing', site: a })),
      {
        disconnected: true,
      },
    )
    assert.deepEqual([await count('data.bing_day'), await accounts()], [0, 0])
    const gone = await server.call(program, 'bing_performance', { site: a, view: 'summary' })
    assert.partialDeepStrictEqual(data(gone), { connection: { state: 'not_connected' } })
    assert.partialDeepStrictEqual(gone.body.missing, [
      { fields: ['figures', 'index'], reason: 'not_connected' },
    ])
  })

  await suite.test('another domain starts without the connection and its sign-in', async () => {
    assert.equal((await signInAtBing(owner, a, 'one')).outcome, 'connected')
    await service.refresh(owner, a)
    await t.admin.query("UPDATE app.workspace SET domain='neu.example' WHERE id=$1", [a])
    assert.deepEqual([await count('data.bing_site'), await count('data.bing_row')], [0, 0])
    assert.equal(await accounts(), 0)
    assert.equal((await service.read(owner, a)).connection, null)
  })
})

await test('Bing proves the saved revision only after the exchange', async () => {
  await using t = await setup()
  const { owner, other, a } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const origin = 'https://app.example'
  const hub = providerHub(t.app, key, { origin })
  const probe = bingWorld()
  const service = providerSettingsService(t.app, key, hub, undefined, probe.send)
  const world = bingWorld()
  let missing = false
  const bing = bingService(t.app, origin, key, {
    app: () => hub.profile().bing,
    send: async (request) => (missing ? '{"access_token":"echo-this"}' : world.send(request)),
  })
  const save = async (version: number, secret: string) =>
    service.save(owner, { kind: 'bing', version, settings: { clientId: bingApp.clientId }, secret })
  const login = async () => {
    const setup = await service.setup(owner, 'bing')
    assert.doesNotMatch(JSON.stringify(setup), /echo-this|refresh-one|fixture-client-secret|access-one/)
    return setup.steps.find((s) => s.id === 'login')
  }
  const begin = async () => {
    const params = new URL((await bing.begin(owner, a, { shared: false })).url).searchParams
    assert.equal(params.get('redirect_uri'), origin + '/api/v1/bing/callback')
    return params.get('state') ?? ''
  }
  assert.deepEqual(await save(0, 'wrong-secret'), { ok: false, issue: 'invalid_client' })
  assert.equal(hub.profile().bing, undefined)
  assert.ok((await save(0, bingApp.clientSecret)).ok)
  assert.deepEqual(await save(1, 'wrong-secret'), { ok: false, issue: 'invalid_client' })
  const client = (await service.setup(owner, 'bing')).steps.find((s) => s.id === 'client')
  assert.equal(client?.reason, 'invalid_client')
  assert.ok(hub.profile().bing?.clientSecret === bingApp.clientSecret)
  const unclear = providerSettingsService(t.app, key, hub, undefined, () =>
    Promise.resolve('{"error":"unknown"}'),
  )
  assert.deepEqual(
    await unclear.save(owner, {
      kind: 'bing',
      version: 1,
      settings: { clientId: bingApp.clientId },
      secret: 'ambiguous-answer',
    }),
    { ok: false, issue: 'check_inconclusive' },
  )
  probe.state.during = () => Promise.reject(new ProviderResponse(503))
  assert.deepEqual(await save(1, 'offline-secret'), { ok: false, issue: 'check_unavailable' })
  delete probe.state.during
  assert.ok(hub.profile().bing?.clientSecret === bingApp.clientSecret)
  // The provider may revoke a working pair after the free check.
  world.state.during = () => Promise.reject(new ProviderResponse(401, '{"error":"invalid_client"}'))
  assert.equal((await login())?.state, 'open')
  assert.equal(world.calls.length, 0)
  const state = await begin()
  await assert.rejects(bing.finish(other, state, 'one'), code('forbidden'))
  await bing.finish(owner, state, 'one')
  delete world.state.during
  assert.equal((await login())?.reason, 'invalid_client')
  const pending = await begin()
  assert.ok((await save(1, bingApp.clientSecret)).ok)
  await assert.rejects(bing.finish(owner, pending, 'one'), code('forbidden'))
  await bing.finish(owner, await begin(), null, 'redirect_uri_mismatch')
  assert.equal((await login())?.reason, 'redirect_mismatch')
  await bing.finish(owner, await begin(), null, 'access_denied')
  assert.equal((await login())?.reason, 'cancelled')
  // The browser of another manager cannot report a failure to the operator.
  const appoint = 'UPDATE app.installation SET operator_id=$1'
  await t.admin.query(appoint, [other.subject])
  await bing.finish(owner, await begin(), null, 'redirect_uri_mismatch')
  await t.admin.query(appoint, [owner.subject])
  assert.equal((await login())?.reason, 'cancelled')
  missing = true
  await bing.finish(owner, await begin(), 'one')
  assert.equal((await login())?.reason, 'missing_refresh')
  missing = false
  assert.equal((await bing.finish(owner, await begin(), 'empty')).outcome, 'missing')
  const proof = await login()
  assert.equal(proof?.state, 'done')
  assert.ok(proof?.checkedAt)
  assert.equal((await bing.finish(owner, await begin(), 'one')).outcome, 'connected')
  assert.deepEqual(await login(), proof)
  assert.deepEqual((await service.preview(owner, { kind: 'bing', clientId: null })).impact, {
    accounts: 1,
    connections: 1,
  })
  assert.ok((await save(2, bingApp.clientSecret)).ok)
  assert.equal((await login())?.state, 'open')
})
