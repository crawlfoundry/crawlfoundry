import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { SignedCall } from '@crawlfoundry/contracts/connect-link'
import { websiteSources } from '@crawlfoundry/core'
import { contexts, exportKey, identity, signed } from '@crawlfoundry/core/connect-relay'
import { providerKey, sealLinkKey } from '@crawlfoundry/core/provider-settings'
import { adapters } from '@crawlfoundry/core/providers'
import { connectedTracking } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { dashboardWindows } from '../../packages/core/src/providers/periods.ts'
import { agentServer, without, type Program, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { analyticsFixture } from '../tracking.ts'
import { hash, role } from './connect-link-fixture.ts'
import { connectSearch } from './index-fixture.ts'
import {
  aiVisits,
  connectVisitors,
  daily,
  savePeriod,
  search,
  searchSeries,
  storeReport,
  traffic,
  windows,
} from './measured-fixture.ts'

const dataOf = <T>(reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  return reply.body.data as T
}
const codeOf = ({ status, body }: Reply) => [status, body.error]
type Synced = { updated: boolean; issue: string | null; fetchedAt: string | null }
type Sources = {
  items: { id: string; state: string; periods: string[]; daily: { mode: string } }[]
}

await test('a connection reads, pauses and disconnects sources', async (suite) => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  const { providers, calls } = analyticsFixture()
  const connectionKey = randomBytes(32)
  await using server = await agentServer(t, { providers, connectionKey })
  const program = await server.connect('mcp')
  const rest = await server.connect('api')
  const ask = (name: string, args: object, by: Program = program) =>
    server.call(by, name, { site: a, ...args })
  // A person connects the counter in the app, a connection only passes on where.
  const app = websiteSources(t.app, {
    ...{ origin: 'http://127.0.0.1:3100', key: connectionKey },
    ...adapters(providers),
  })
  const sources = () => ask('visitors', { view: 'sources' })

  await suite.test('nothing is connected', async () => {
    assert.deepEqual(dataOf<Sources>(await sources()).items, [])
    const summary = await ask('visitors', { view: 'summary' })
    assert.equal(summary.status, 200)
    assert.equal((summary.body.missing as { reason: string }[])[0]?.reason, 'not_connected')
    const path = `/api/v1/sites/${a}/visitor-sources/${randomUUID()}`
    assert.deepEqual(codeOf(await server.rest(rest, 'POST', path + '/runs', {})), [404, 'not_found'])
    assert.deepEqual(codeOf(await server.rest(rest, 'DELETE', path)), [404, 'not_found'])
    const { url } = dataOf<{ url: string }>(await ask('visitor_source_save', { action: 'connect' }))
    assert.match(url, /^http:\/\/127\.0\.0\.1:3100\/o\//)
  })

  const result = await app.connect(owner, a, {
    request: randomUUID(),
    input: { provider: 'tracking' },
  })
  assert.ok(result.ok && result.state.source)
  const { id: sourceId } = result.state.source

  await suite.test('new values and a whole period', async () => {
    const reader = await server.connect('mcp', { rights: without('visitors', 'run') })
    const before = calls.length
    const refused = await ask('visitors_sync', { action: 'refresh', sourceId }, reader)
    assert.deepEqual(codeOf(refused), [403, 'forbidden'])
    const other = `/api/v1/sites/${b}/visitor-sources/${sourceId}/runs`
    assert.equal((await server.rest(rest, 'POST', other, {})).status, 404)
    assert.equal(calls.length, before)
    const read = dataOf<Synced>(
      await ask('visitors_sync', { action: 'refresh', sourceId, period: '3m' }),
    )
    assert.equal(read.issue, null)
    assert.ok(read.fetchedAt)
    assert.ok(calls.length > before)
    const [source] = dataOf<Sources>(await sources()).items
    assert.equal(source?.state, 'ready')
    assert.ok(source.periods.includes('3m'))
  })

  await suite.test('the daily read is switched, twice with the same result', async () => {
    for (const [dailyFetch, mode] of [
      [true, 'on'],
      [true, 'on'],
      [false, 'off'],
      [false, 'off'],
    ] as const) {
      const args = { action: 'change', sourceId, dailyFetch }
      const [source] = dataOf<Sources>(await ask('visitor_source_save', args)).items
      assert.equal(source?.daily.mode, mode)
    }
    const reply = await ask('visitor_source_save', { action: 'change', sourceId })
    assert.deepEqual(codeOf(reply), [400, 'invalid_request'])
  })

  await suite.test('a source goes only with the right to delete', async () => {
    const path = `/api/v1/sites/${a}/visitor-sources/${sourceId}`
    const keeper = await server.connect('api', { rights: without('visitors', 'delete') })
    assert.deepEqual(codeOf(await server.rest(keeper, 'DELETE', path)), [403, 'forbidden'])
    assert.equal(dataOf<Sources>(await sources()).items.length, 1)
    assert.deepEqual(dataOf(await server.rest(rest, 'DELETE', path)), { disconnected: true })
    assert.deepEqual(dataOf<Sources>(await sources()).items, [])
    assert.deepEqual(codeOf(await server.rest(rest, 'DELETE', path)), [404, 'not_found'])
  })

  await suite.test(
    'Search Console without a sign-in names the reason and keeps its report',
    async () => {
      const gsc = await connectSearch(t, a, owner.subject)
      await storeReport(t, gsc, search)
      const count = calls.length
      const read = dataOf<Synced>(await ask('search_sync', { action: 'google' }))
      assert.deepEqual([read.updated, read.issue], [false, 'setup'])
      assert.equal(calls.length, count)
      const { items } = dataOf<{ items: { query: string; clicks: number }[] }>(
        await ask('search_performance', { view: 'queries', focus: 'near' }),
      )
      assert.deepEqual(
        items.map(({ query, clicks }) => [query, clicks]),
        [['rosen schneiden', 30]],
      )
      // The figures of a query count every page, pageImpressions the one that is named.
      type Chance = { query: string; page: string; impressions: number; pageImpressions: number }
      const chances = dataOf<{ items: Chance[] }>(await ask('search_opportunities', {})).items
      const shared = chances.find(({ query }) => query === 'gartenschere kaufen')
      assert.deepEqual(shared && [shared.impressions > 600, shared.pageImpressions], [true, 600])
      // The year before was never read, which is a reason and no silence.
      const range = { from: '2025-03-26', to: '2025-03-28', interval: 'day' }
      const series = await ask('search_performance', range)
      const path = `/api/v1/sites/${a}/search-console/series?from=${range.from}&to=${range.to}&interval=day`
      const web = await server.rest(rest, 'GET', path)
      const updates = (reply: Reply) => dataOf<{ googleUpdates: unknown[] }>(reply).googleUpdates
      assert.deepEqual(updates(web), updates(series))
      for (const reply of [web, series])
        assert.deepEqual(dataOf<Record<string, unknown>>(reply).googleUpdateCoverage, {
          from: '2024-03-05',
          asOf: '2026-12-09',
        })
      assert.partialDeepStrictEqual(updates(web), [{ name: 'March 2025 core update' }])
      const year = await ask('search_performance', { compare: 'year', interval: 'week' })
      const { before, seriesBefore } = dataOf<Record<string, unknown>>(year)
      assert.deepEqual([before, seriesBefore], [null, null])
      assert.deepEqual(year.body.missing, [
        { fields: ['before', 'change'], reason: 'no_comparison', availableFrom: windows.previous.from },
      ])
      const missing = await ask('search_performance', { view: 'queries', period: '12m' })
      assert.equal((missing.body.missing as { reason: string }[])[0]?.reason, 'not_measured')
      assert.equal('searchAi' in dataOf<object>(series), false)
      const period = { from: '2026-12-01', to: '2026-12-28' }
      const values = { clicks: 28, impressions: 224 }
      const searchAi = {
        status: 'ready',
        current: { period, values },
        previous: null,
        days: daily(period, { clicks: 1, impressions: 8 }),
        pages: [{ name: 'https://garten.example/rosen', ...values, previous: null }],
        limited: false,
      }
      await storeReport(t, gsc, {
        ...search,
        searchAi,
        previous: null,
        current: searchSeries({ ...period, to: '2026-12-30' }, 4, period.to),
      })
      const route = '/search-console/series?from=2026-12-01&to=2026-12-28&interval=day'
      const api = (site: string) => server.rest(rest, 'GET', '/api/v1/sites/' + site + route)
      const mcp = await ask('search_performance', { ...period, interval: 'day' })
      for (const reply of [mcp, await api(a)]) {
        const data = dataOf<{ figures: { clicks: number }; searchAi: unknown }>(reply)
        assert.equal(data.figures.clicks, 112)
        assert.deepEqual(data.searchAi, searchAi)
      }
      assert.equal((await api(b)).status, 404)
      const limited = await server.connect('mcp', { rights: without('search_console', 'delete') })
      assert.deepEqual(codeOf(await ask('search_disconnect', { action: 'google' }, limited)), [
        403,
        'forbidden',
      ])
      dataOf(await ask('search_disconnect', { action: 'google' }))
      const { rowCount } = await t.admin.query('SELECT FROM data.measurement_source WHERE id=$1', [gsc])
      assert.equal(rowCount, 0)
    },
  )
})

await test('REST and MCP can use an installed Connect counter without receiving or creating its script', async () => {
  await using stack = new AsyncDisposableStack()
  const t = stack.use(await setup())
  const { owner, org, a, b } = t.fixture
  const call = await role(stack, t.urls.app, t.epoch)
  const link = randomUUID()
  const sourceId = randomUUID()
  const offer = { domain: 'garten.example', origin: 'https://stats.example', location: 'Germany' }
  const script = { websiteId: randomUUID(), proof: hash('proof') }
  const connectionKey = randomBytes(32)
  const peer = identity(),
    relay = identity()
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await call(owner, 'billing.connect_local_store($1,$2)', [
    {
      id: link,
      installation: randomUUID(),
      keyHash: peer.keyHash,
      publicKey: peer.publicKey,
      monthlyLimit: 1000,
      payer: 'Studio Nord',
      origin: 'https://relay.example',
    },
    sealLinkKey(providerKey(connectionKey), exportKey(peer.privateKey)),
  ])
  await t.admin.query(
    `UPDATE billing.connect_local SET status='{"state":"active"}',status_at=billing.now_ms() WHERE grant_id=$1`,
    [link],
  )
  assert.equal(await call(owner, 'billing.connect_share_set($1,$2,0,1)', [link, org]), 'changed')
  await moduleCommand('monitoring', t.app, owner, a, async (tx, s) => {
    assert.equal(await connectedTracking.attach(tx, s, sourceId, hash(sourceId), link, offer), sourceId)
  })

  const calls: string[] = []
  await using server = await agentServer(t, {
    connectionKey,
    connectLink: {
      access: {
        cloud: 'https://relay.example',
        keys: [relay.publicKey],
        post: (_, raw) => {
          const { envelope } = SignedCall.parse(raw)
          const { call, nonce } = envelope
          assert.equal(call.action, 'tracking')
          const { query } = call
          calls.push(query.mode)
          assert.ok('offer' in query && query.source === sourceId)
          assert.deepEqual(query.offer, offer)
          let body
          if (query.mode === 'check') body = { mode: query.mode, ...script }
          else if (query.mode === 'report') body = { mode: query.mode, data: traffic }
          else if (query.mode === 'changes')
            body = {
              mode: query.mode,
              data: { after: 0, next: 0, receivedAt: null, more: false, rows: [] },
            }
          else {
            assert.equal(query.mode, 'period')
            const { current } = dashboardWindows(query.through, query.span)
            const { values } = traffic.current
            body = {
              mode: query.mode,
              data: {
                kind: 'traffic',
                measuredThrough: query.measuredAt,
                current: { period: current, values, days: daily(current, values) },
                previous: null,
              },
            }
          }
          const reply = { nonce, at: Date.now(), body }
          return Promise.resolve({
            status: 200,
            body: { reply, key: relay.keyHash, signature: signed(relay, contexts.reply, reply) },
          })
        },
      },
    },
  })
  const rest = await server.connect('api')
  const program = await server.connect('mcp')
  const reader = await server.connect('mcp', { rights: without('visitors', 'run') })
  const refresh = (by: Program) =>
    server.call(by, 'visitors_sync', { site: a, action: 'refresh', sourceId, period: '3m' })
  const run = (site = a) =>
    server.rest(rest, 'POST', `/api/v1/sites/${site}/visitor-sources/${sourceId}/runs`, {})
  assert.equal(dataOf<Synced>(await run()).issue, 'setup')
  assert.equal(await connectedTracking.install(t.app, sourceId, a, offer.domain, link, script), true)
  assert.deepEqual(codeOf(await refresh(reader)), [403, 'forbidden'])
  assert.deepEqual(codeOf(await run(b)), [404, 'not_found'])
  assert.deepEqual(calls, [])

  const response = await refresh(program)
  assert.equal(dataOf<Synced>(response).issue, null)
  assert.deepEqual(calls.splice(0), ['check', 'report', 'changes', 'period'])
  const changed = await server.call(program, 'visitor_source_save', {
    site: a,
    action: 'change',
    sourceId,
    dailyFetch: true,
  })
  assert.equal(dataOf<Sources>(changed).items[0]?.daily.mode, 'on')
  await t.admin.query('UPDATE data.measurement_source SET attempted_at=NULL WHERE id=$1', [sourceId])
  const result = await run()
  assert.equal(dataOf<Synced>(result).issue, null)
  assert.deepEqual(calls.splice(0), ['check', 'report', 'changes'])
  for (const { text } of [response, changed, result])
    for (const hidden of [script.proof, script.websiteId, offer.origin])
      assert.ok(!text.includes(hidden))

  assert.equal(await call(owner, 'billing.connect_local_end($1)', [link]), true)
  assert.ok(dataOf<Synced>(await run()).issue)
  assert.deepEqual(calls, [])
})

await test('an answer about visitors names its rest and what the source splits by', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a } = t.fixture
  const source = await connectVisitors(t, a)
  await storeReport(t, source, { ...traffic, goals: undefined })
  const { current, previous } = traffic
  await savePeriod(t, source, 30, { kind: 'traffic', current, previous, ai: { ...aiVisits, value: 9 } })
  const program = await server.connect('mcp')
  const ask = (args: object) => server.call(program, 'visitors', { site: a, ...args })
  const why = ({ body }: Reply) =>
    (body.missing as { reason: string; next?: string }[]).map(({ reason, next }) => [reason, next])

  const year = await ask({ view: 'summary', compare: 'year', interval: 'week' })
  assert.partialDeepStrictEqual(year.body.data, { before: null, change: null, seriesBefore: null })
  assert.partialDeepStrictEqual(year.body, {
    missing: [
      { fields: ['before', 'change'], reason: 'no_comparison', availableFrom: windows.previous.from },
    ],
  })
  const api = await server.connect('api', { rights: { visitors: ['read'] } })
  const path = '/api/v1/sites/' + a + '/visitors/summary'
  const answer = await server.rest(api, 'GET', path + '?compare=year&interval=week')
  assert.deepEqual(answer.body.data, year.body.data)
  assert.deepEqual(answer.body.missing, year.body.missing)
  const half = await ask({ view: 'summary', period: '6m', compare: 'year' })
  assert.partialDeepStrictEqual(half.body.data, { days: 180, before: null, change: null })
  const quarter = await server.rest(api, 'GET', path + '?from=2025-07-01&to=2025-09-30&compare=year')
  assert.partialDeepStrictEqual(quarter.body.data, { days: 92, before: null })
  const ai = dataOf<{ value: number; withoutPage: number }>(await ask({ view: 'ai' }))
  assert.deepEqual([ai.value, ai.withoutPage], [9, 3])
  assert.deepEqual(why(await ask({ view: 'breakdown', by: 'referrer', search: 'bing' })), [
    ['not_delivered', 'The connected source does not deliver referrer. It splits by page, channel.'],
  ])
  const [[reason, next] = []] = why(await ask({ view: 'conversions' }))
  assert.equal(reason, 'not_delivered')
  assert.match(next ?? '', /Google Analytics/)
})
