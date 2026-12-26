import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { websiteSources } from '@crawlfoundry/core'
import { adapters } from '@crawlfoundry/core/providers'
import { agentServer, without, type Program, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { analyticsFixture } from '../tracking.ts'
import { connectSearch } from './index-fixture.ts'
import {
  aiVisits,
  connectVisitors,
  savePeriod,
  search,
  storeReport,
  traffic,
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
      const year = await ask('search_performance', { compare: 'year', interval: 'week' })
      const { before, seriesBefore } = dataOf<Record<string, unknown>>(year)
      assert.deepEqual([before, seriesBefore], [null, null])
      assert.deepEqual(year.body.missing, [{ fields: ['before', 'change'], reason: 'no_comparison' }])
      const missing = await ask('search_performance', { view: 'queries', period: '12m' })
      assert.equal((missing.body.missing as { reason: string }[])[0]?.reason, 'not_measured')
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

  const ai = dataOf<{ value: number; withoutPage: number }>(await ask({ view: 'ai' }))
  assert.deepEqual([ai.value, ai.withoutPage], [9, 3])
  assert.deepEqual(why(await ask({ view: 'breakdown', by: 'referrer', search: 'bing' })), [
    ['not_delivered', 'The connected source does not deliver referrer. It splits by page, channel.'],
  ])
  const [[reason, next] = []] = why(await ask({ view: 'conversions' }))
  assert.equal(reason, 'not_delivered')
  assert.match(next ?? '', /Google Analytics/)
})
