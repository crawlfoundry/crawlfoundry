import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Missing } from '@crawlfoundry/contracts/agent/common'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'
import { connectSearch } from './index-fixture.ts'
import {
  connectVisitors,
  daily,
  savePeriod,
  search,
  searchSeries,
  storeReport,
  traffic,
  windows,
} from './measured-fixture.ts'

await test('period figures and missing measurements', async (context) => {
  await using use = new AsyncDisposableStack()
  const t = use.use(await setup())
  const server = use.use(await agentServer(t))
  const program = await server.connect('mcp')
  const { a, owner } = t.fixture
  const ask = async (name: string, input: object = {}) => {
    const reply = await server.call(program, name, input)
    assert.equal(reply.status, 200, reply.text)
    const missing = reply.body.missing as Missing[]
    return {
      data: reply.body.data as Record<string, unknown>,
      fields: (reason: Missing['reason']) =>
        missing.flatMap((item) => (item.reason === reason ? item.fields : [])),
    }
  }

  await context.test('index figures without Search Console are unknown', async () => {
    const { data, fields } = await ask('index_status', { view: 'page', url: '/rosen' })
    assert.partialDeepStrictEqual(data, { clicks: null, impressions: null })
    assert.deepEqual(fields('not_connected'), ['status', 'clicks', 'impressions'])
  })

  const source = await connectSearch(t, a, owner.subject)
  const visitors = await connectVisitors(t, a)
  const { current, previous } = windows
  await context.test('unequal known days stop only the visitor comparison', async () => {
    const empty = { visitors: null, visits: null, views: null, bounce: null, duration: null }
    const days = daily(previous, { visitors: 2, visits: 2, views: 3, bounce: 50, duration: 30 })
    await storeReport(t, visitors, {
      ...traffic,
      previous: {
        period: previous,
        values: { ...traffic.current.values, visits: 40, views: 60 },
        days: days.map((row, i) => (i < 10 ? { ...row, ...empty } : row)),
      },
    })
    const trafficRead = await ask('visitors')
    assert.partialDeepStrictEqual(trafficRead.data, { before: { visits: 40 }, change: null })
    assert.deepEqual(trafficRead.fields('no_comparison'), ['change'])

    const sparse = searchSeries(previous, 10)
    sparse.days = sparse.days.slice(-5)
    sparse.values = { clicks: 50, impressions: 500, position: 6 }
    await storeReport(t, source, { ...search, current: searchSeries(current, 10), previous: sparse })
    const clicks = await ask('search_performance')
    assert.partialDeepStrictEqual(clicks.data, { knownBefore: 5, change: { clicks: 500 } })
  })

  await context.test('partial and absent comparisons explain the missing fields', async () => {
    const to = shiftDay(current.to, -2)
    await storeReport(t, source, {
      ...search,
      current: searchSeries(current, 10, to),
      previous: searchSeries(previous, 20, shiftDay(previous.to, -2)),
    })
    const partial = await ask('search_performance', { from: current.from, to, compare: 'previous' })
    assert.partialDeepStrictEqual(partial.data, {
      before: { clicks: 520 },
      knownBefore: 26,
      change: null,
    })
    assert.deepEqual(partial.fields('no_comparison'), ['change'])
    const absent = await ask('search_performance', { period: '3m' })
    assert.partialDeepStrictEqual(absent.data, { before: null, change: null })
    assert.deepEqual(absent.fields('no_comparison'), ['before', 'change'])
  })

  await context.test('the own counter explains every unavailable figure', async () => {
    const days = daily(current, { visitors: 2, visits: null, views: 3, bounce: null, duration: null })
    await storeReport(t, visitors, { ...traffic, current: { ...traffic.current, days } })
    const { data, fields } = await ask('visitors', {
      from: shiftDay(current.from, 1),
      to: shiftDay(current.from, 25),
    })
    assert.deepEqual(data.figures, {
      visitors: null,
      visits: null,
      views: 75,
      bounceRate: null,
      seconds: null,
    })
    assert.deepEqual(fields('not_delivered'), [
      'figures.visitors',
      'figures.visits',
      'figures.bounceRate',
      'figures.seconds',
    ])
  })

  await context.test('one AI service excludes totals, pages and days of other services', async () => {
    const service = { id: 'perplexity', value: 10, before: 15 }
    await savePeriod(t, visitors, 30, {
      kind: 'traffic',
      current: traffic.current,
      previous: traffic.previous,
      ai: {
        unit: 'visits',
        value: 60,
        before: 20,
        days: Array.from({ length: 30 }, () => 2),
        services: [{ id: 'chatgpt', value: 50, before: 5 }, service],
        pages: [{ path: '/scheren', value: 60, before: 20 }],
      },
    })
    const { data, fields } = await ask('visitors', { view: 'ai', service: service.id })
    assert.partialDeepStrictEqual(data, { value: 10, before: 15, withoutPage: null })
    assert.deepEqual(data.services, [service])
    assert.deepEqual(data.items, [])
    assert.deepEqual(data.days, [])
    assert.deepEqual(fields('not_delivered'), ['items', 'withoutPage', 'days'])
  })
})
