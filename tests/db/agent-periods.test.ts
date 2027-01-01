// Every area answers for the same days. A period that is only named ends on the last day with
// data, a comparison names its day, and where nothing can be compared the answer says so.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { KeywordId, Results } from '@crawlfoundry/contracts/keywords'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { agentServer, type Reply } from '../agent.ts'
import { prepare as audited } from '../capabilities/audit.ts'
import { prepare as searches } from '../capabilities/search_console.ts'
import { prepare as visitors } from '../capabilities/visitors.ts'
import { setup } from '../setup.ts'
import { buy, date, day, linking, market, openActions } from './market-lists-fixture.ts'
import { through, windows } from './measured-fixture.ts'

const read = <T>(reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  return {
    data: reply.body.data as T,
    missing: reply.body.missing as { fields: string[]; reason: string }[],
    period: reply.body.period as object | null,
  }
}
type Area = {
  area: string
  figures: { name: string; value: number; previous?: number }[]
  period?: { from: string; to: string }
}
const world = async (use: AsyncDisposableStack) => {
  const t = use.use(await setup())
  const server = use.use(await agentServer(t))
  const { a, org, owner, customerA } = t.fixture
  await t.admin.query("UPDATE app.workspace SET domain='garten.example' WHERE id=$1", [a])
  const program = await server.connect('mcp')
  const ask = async <T>(name: string, args: object) => read<T>(await server.call(program, name, args))
  const prepared = { admin: t.admin, app: t.app, owner, site: a, org, customer: customerA }
  return { t, ask, prepared }
}

await test('the overview and its areas count the same days', async () => {
  await using use = new AsyncDisposableStack()
  const { ask, prepared } = await world(use)
  await searches(prepared)
  await visitors(prepared)
  const { data } = await ask<{ areas: Area[] }>('sites_overview', {
    areas: ['search_console', 'visitors'],
  })
  const [found, visited] = data.areas
  assert.deepEqual([found?.period, visited?.period], [windows.current, windows.current])
  assert.equal(windows.current.to, through)
  type Performance = {
    figures: { clicks: number }
    before: object | null
    change: object | null
  }
  const search = await ask<Performance>('search_performance', {})
  assert.partialDeepStrictEqual(search.period, {
    ...windows.current,
    // Compared without being asked.
    compare: windows.previous,
  })
  assert.equal(found?.figures.find(({ name }) => name === 'clicks')?.value, search.data.figures.clicks)
  for (const name of ['search_performance', 'visitors']) {
    const [usual, alone] = [
      await ask<Performance>(name, {}),
      await ask<Performance>(name, { compare: 'none' }),
    ]
    assert.ok(usual.data.before && usual.data.change, name)
    assert.deepEqual([alone.data.before, alone.data.change], [null, null], name)
  }
})

await test('a keyword that fell a month ago is falling everywhere', async () => {
  await using use = new AsyncDisposableStack()
  const { t, ask, prepared } = await world(use)
  const { a, owner } = t.fixture
  await audited(prepared)
  const { ids } = await importKeywords(t.app, owner, a, {
    ...{ ...market, source: 'manual', list: null, tracked: true, maximumCents: 0 },
    entries: [
      { phrase: 'hochbeet', topic: null },
      { phrase: 'ohne kennzahlen', topic: null },
    ],
  })
  const place = (position: number): Results => ({
    depth: 10,
    results: Array.from({ length: 10 }, (_, i) => ({
      ...{ absolute: i + 1, organic: i + 1, title: 'Titel' },
      url: i + 1 === position ? 'https://garten.example/werkzeug' : `https://andere${i}.example/`,
    })),
  })
  const add = (daysAgo: number, reading: object) =>
    addReading(t.app, owner, a, {
      id: ids[0] as KeywordId,
      reading: {
        ...{ source: 'manual', costCents: 0, observedAt: Date.now() - daysAgo * day },
        ...reading,
      } as Parameters<typeof addReading>[3]['reading'],
    })
  await add(10, {
    kind: 'metrics',
    value: { volume: 900, difficulty: 20, competition: null, cpc: null, intent: null, trend: [] },
  })
  // The last measurement alone shows no movement.
  for (const [ago, position] of [
    [40, 3],
    [20, 9],
    [10, 9],
  ] as const)
    await add(ago, { kind: 'serp', value: place(position) })
  type Chances = { reasons: { falling: number }; items: object[] }
  const { data, missing } = await ask<Chances>('keywords_list', { view: 'chances', fields: ['all'] })
  assert.ok(!missing.some((gap) => gap.reason === 'not_measured'))
  assert.partialDeepStrictEqual(data.items[0], { volume: 900, difficulty: 20 })
  assert.equal(data.reasons.falling, 1)
  assert.partialDeepStrictEqual(data.items[0], {
    ...{ position: 9, previousPosition: 3, previousDay: date(40) },
  })
  type Page = {
    sections: Record<'keywords' | 'rankings', { period: object; items: object[] }>
  }
  const page = await ask<Page>('page_details', {
    ...{ url: '/werkzeug', sections: ['keywords', 'rankings'] },
  })
  const { keywords, rankings } = page.data.sections
  assert.deepEqual(keywords.period, rankings.period)
  assert.partialDeepStrictEqual(keywords.items[0], { position: 9, before: 3, beforeDay: date(40) })
  assert.partialDeepStrictEqual(rankings.items[0], { position: 9, change: -6 })
})

await test('links that came and went between the last two complete lists', async () => {
  await using use = new AsyncDisposableStack()
  const { t, ask } = await world(use)
  const { a } = t.fixture
  await openActions(t)
  type Changes = { proof: string; items: { state: string; domain: string }[]; earlier: object | null }
  const changes = () => ask<Changes>('backlinks_list', { view: 'changes', of: 'domains' })
  const list = (ago: number, names: string[], extra: object = {}) =>
    buy(t, a, 'linkReport', ago, {
      ...linking(names.map((domain) => ({ domain, links: 1, rank: 90, first: date(500) }))),
      ...extra,
    })
  await list(80, ['alt.example', 'zeitung.example'])
  // One list proves nothing, and the answer does not look like no change.
  const alone = await changes()
  assert.deepEqual([alone.data.items, alone.data.earlier], [[], null])
  assert.ok(alone.missing.some(({ reason }) => reason === 'no_comparison'))
  await list(9, ['neu.example', 'zeitung.example'])
  const { data, missing, period } = await changes()
  assert.deepEqual(data.items.map(({ state, domain }) => [state, domain]).sort(), [
    ['lost', 'alt.example'],
    ['new', 'neu.example'],
  ])
  assert.deepEqual([data.proof, missing], ['proven', []])
  assert.partialDeepStrictEqual(period, { from: date(80), to: date(9) })
})
