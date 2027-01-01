// What programs hear about rankings in words: the sentence and the lists say the same, and a keyword
// may be named by its phrase as long as that is clear.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import { agentServer, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { at, iso, keywords, page, today } from './rankings-fixture.ts'

const data = ({ status, body, text }: Reply) => {
  assert.equal(status, 200, text)
  return body.data as Record<string, unknown>
}
type Issue = { path: string; issue: string; matches?: { id: string; name: string }[] }

async function world(use: AsyncDisposableStack) {
  const t = use.use(await setup())
  const { a, owner } = t.fixture
  const server = use.use(await agentServer(t))
  const program = await server.connect('mcp')
  const call = (tool: string, args: object) => server.call(program, tool, args)
  const add = async (phrases: string[], more: object = {}) =>
    (
      await importKeywords(t.app, owner, a, {
        ...keywords(
          phrases.map((phrase) => ({ phrase, topic: null })),
          null,
        ),
        ...more,
      })
    ).ids
  const measure = async (id: KeywordId, day: number, own: number | null, depth = 30) => {
    const results = Array.from({ length: depth }, (_, i) => ({
      ...{ absolute: i + 1, organic: i + 1, title: 'Titel' },
      url: i + 1 === own ? page('rosen') : `https://www.rival${i + 1}.example/`,
    }))
    await addReading(t.app, owner, a, {
      id,
      reading: {
        ...{ kind: 'serp', source: 'manual', costCents: 0, observedAt: at(day) },
        value: { depth, results },
      },
    })
  }
  return { t, server, call, add, measure }
}

await test('the sentence about the rankings counts the same movements as the lists', async () => {
  await using use = new AsyncDisposableStack()
  const { call, add, measure, server, t } = await world(use)
  // Everything moved within the period, nothing since the measurement before the newest.
  const courses = [
    [20, 5, 5],
    [18, 9, 9],
    [3, 12, 12],
    [7, 7, 7],
  ]
  const ids = await add(courses.map((_, n) => `rosen ${n}`))
  for (const [n, places] of courses.entries())
    for (const [i, day] of [today - 40, today - 5, today - 1].entries())
      await measure(ids[n]!, day, places[i]!)

  const span = { from: '2025-03-26', to: '2025-03-28' }
  const course = data(await call('rankings_get', { view: 'timeline', ...span }))
  const api = await server.connect('api')
  const path = `/api/v1/sites/${t.fixture.a}/rankings/timeline?from=${span.from}&to=${span.to}`
  const web = data(await server.rest(api, 'GET', path))
  assert.deepEqual(web.googleUpdates, course.googleUpdates)
  assert.deepEqual(web.googleUpdateCoverage, course.googleUpdateCoverage)
  assert.deepEqual(course.googleUpdateCoverage, { from: '2024-03-05', asOf: '2026-12-09' })
  assert.partialDeepStrictEqual(course.googleUpdates, [
    { name: 'March 2025 core update', from: '2025-03-13', to: '2025-03-27' },
  ])
  const state = data(await call('rankings_get', { period: '1m' }))
  const movers = data(await call('rankings_get', { view: 'movers', period: '1m' }))
  assert.match(String(state.verdict), /2 keywords improved and 1 declined\.$/)
  assert.partialDeepStrictEqual(state, {
    sinceStart: { up: 2, down: 1, new: 0, lost: 0, unchanged: 1 },
    sinceLast: { up: 0, down: 0, new: 0, lost: 0 },
  })
  const { up, down, lost } = state.sinceStart as Record<string, number>
  assert.partialDeepStrictEqual(movers, { counts: { up, down, lost } })
  // The other comparison names the day it means.
  const { comparedWith } = state.sinceLast as { comparedWith: string }
  assert.equal(comparedWith.slice(0, 10), iso(today - 5))
})

await test('movements come by their weight, and a file holds what the tool shows', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { t, call, add, measure } = await world(use)
  const { a, owner } = t.fixture
  // Eleven fell from place 9 out of the first ten, one from place 3 and one within them.
  const low = Array.from({ length: 11 }, (_, n) => `apfel ${String(n).padStart(2, '0')}`)
  const phrases = [...low, 'zwiebel', 'rose']
  const before = [...low.map(() => 9), 3, 4]
  const ids = await add(phrases)
  for (const [n, id] of ids.entries()) {
    await measure(id, today - 40, before[n]!, 10)
    await measure(id, today - 10, phrases[n] === 'rose' ? 10 : null, 10)
    await measure(id, today - 3, phrases[n] === 'rose' ? 10 : null, 10)
  }
  await addReading(t.app, owner, a, {
    id: ids[10]!,
    reading: {
      ...{ kind: 'metrics', source: 'manual', costCents: 0, observedAt: at(today - 5) },
      value: {
        ...{ volume: 5000, difficulty: null, competition: null, cpc: null, intent: null },
        trend: [],
      },
    },
  })
  await suite.test('the largest loss first, then the place before, then the volume', async () => {
    const { down } = data(await call('rankings_get', { view: 'movers' })) as {
      down: { phrase: string }[]
    }
    assert.deepEqual(
      down.slice(0, 3).map(({ phrase }) => phrase),
      ['zwiebel', 'apfel 10', 'apfel 00'],
    )
  })
  await suite.test('without a period, a baseline or keywords the file covers the same', async () => {
    // Its position was bought once. Nobody watches it.
    const [once] = await add(['kübel'], { tracked: false })
    await measure(once!, today - 3, 5, 10)
    const rows = async (filter?: object, kind = 'rankings.keywords') =>
      data(await call('exports_create', { kind, format: 'json', filter })).rows
    const table = async (args: object) => {
      const { body } = await call('rankings_keywords', args)
      return (body.page as { total: number }).total
    }
    const status = 'down'
    assert.equal(await table({ measured: { status } }), 13)
    assert.equal(await rows({ status }), 13)
    assert.equal(await rows(), await table({}))
    assert.equal(await rows(), 13)
    assert.equal(await rows({ filter: { tracked: false } }), 1)
    assert.equal(await rows({ status, baseline: 'previous' }), 0)
    // The course of a keyword covers three months: three days each.
    assert.equal(await rows(undefined, 'rankings.history'), 39)
  })
})

await test('a comparison counts the keywords measured at both ends and only watched ones', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { t, call, add, measure } = await world(use)
  const { a, owner } = t.fixture
  const [rosen, tulpen] = await add(['Rosen', 'Tulpen'])
  assert.ok(rosen && tulpen)
  for (const day of [today - 40, today - 10]) {
    await measure(rosen, day, 1)
    await measure(tulpen, day, 3)
  }
  type Figures = { measured: number; visibility: number }
  type State = { current: Figures; previous: Figures; compared: Figures | null; verdict: string }
  const read = async (args: object = {}) => data(await call('rankings_get', { period: '1m', ...args }))
  const steady = (await read()) as State & Record<string, unknown>
  const { visibility } = steady.current
  assert.match(steady.verdict, /about the same as before\. 0 keywords improved and 0 declined\.$/)

  // A keyword of the library whose position was bought once.
  const [once] = await add(['Winterharte Kübel'], { tracked: false })
  assert.ok(once)
  await measure(once, today - 2, null)
  await suite.test('a position bought once changes no figure and is no watched keyword', async () => {
    assert.deepEqual(await read(), steady)
    const table = data(await call('rankings_keywords', {})) as { items: { id: string }[] }
    assert.deepEqual(table.items.map(({ id }) => id).sort(), [rosen, tulpen].sort())
    for (const [view, ...counts] of [
      ['competitors', 'sample'],
      ['overlap', 'sample'],
      ['scatter', 'plotted', 'withoutVolume'],
      ['serp_features', 'analyzed', 'unknown'],
    ] as const) {
      const found = await read({ view })
      assert.equal(
        counts.reduce((sum, name) => sum + Number(found[name]), 0),
        2,
        view,
      )
    }
    const { items } = (await read({ filter: { tracked: false }, view: 'heatmap' })) as {
      items: { id: string }[]
    }
    assert.deepEqual(
      items.map(({ id }) => id),
      [once],
    )
  })

  const [fresh] = await add(['Lilien'])
  assert.ok(fresh)
  await measure(fresh, today - 2, null)
  await suite.test('a keyword watched since lowers the figure and is no loss', async () => {
    const now = (await read()) as State & { comparable: number }
    assert.ok(now.current.visibility < visibility)
    assert.deepEqual(
      [now.current.measured, now.previous.measured, now.compared?.measured, now.comparable],
      [3, 2, 2, 2],
    )
    assert.equal(now.compared?.visibility, now.previous.visibility)
    assert.match(
      now.verdict,
      /^Visibility is about the same as before for the 2 keywords measured before and now\. With 1 measured for the first time it is [\d.]+ percent\./,
    )
    assert.match(now.verdict, /0 keywords improved and 0 declined\.$/)

    type Figure = { name: string; value: number | null; previous?: number | null }
    const { areas } = data(await call('sites_overview', { areas: ['rankings'], period: '1m' })) as {
      areas: { figures: Figure[] }[]
    }
    const named = new Map(areas[0]?.figures.map((row) => [row.name, row]))
    assert.equal(named.get('visibility')?.previous ?? null, null)
    assert.equal(named.get('compared_keywords')?.value, 2)
    const both = named.get('compared_visibility')
    assert.deepEqual([both?.value, both?.previous], [visibility, visibility])

    // The app reads the same comparison, and one within the period if nothing is older.
    const service = rankingService(t.app)
    const filter = { tracked: true }
    const period = { from: iso(today - 29), to: iso(today) }
    const { comparison } = await service.summary(owner, a, { period, filter })
    assert.deepEqual([comparison?.day, comparison?.keywords], [iso(today - 30), 2])
    const all = { from: iso(today - 60), to: iso(today) }
    const within = await service.summary(owner, a, { period: all, filter })
    assert.equal(within.previous.measured, 0)
    assert.deepEqual([within.comparison?.day, within.comparison?.keywords], [iso(today - 40), 2])
    assert.equal(within.comparison?.now.visibility, visibility)
  })

  await suite.test(
    'a shallow check without a hit counts and the average names its keywords',
    async () => {
      await measure(tulpen, today - 1, null, 10)
      const { current, verdict } = (await read()) as {
        current: Record<string, number>
        verdict: string
      }
      assert.partialDeepStrictEqual(current, {
        ...{ measured: 3, top100: 1, notFound: 2, averagePosition: 1, averageOf: 1 },
      })
      assert.match(verdict, /The average position is that of the 1 found\./)
      const { items } = (await read({ view: 'groups', by: 'topic' })) as {
        items: Record<string, number>[]
      }
      assert.deepEqual(
        items.map(({ keywords, top10, notFound }) => [keywords, top10, notFound]),
        [[3, 1, 2]],
      )
    },
  )

  await suite.test('a course holds the measured days only', async () => {
    const { points } = (await read({ view: 'timeline' })) as { points: { day: string }[] }
    assert.deepEqual(
      points.map(({ day }) => day),
      [today - 10, today - 2, today - 1].map(iso),
    )
  })

  await suite.test('figures without a search volume name the reason', async () => {
    const { body } = await call('rankings_get', { period: '1m' })
    const { current, demand } = body.data as { current: Record<string, unknown>; demand: unknown }
    assert.deepEqual([current.visibilityByVolume, current.estimatedClicks, demand], [null, null, null])
    assert.partialDeepStrictEqual(body.missing, [
      {
        fields: ['current.visibilityByVolume', 'current.estimatedClicks', 'demand'],
        reason: 'not_measured',
      },
    ])
  })
})

await test('competitors without a stored result list are unknown and not 0', async () => {
  await using use = new AsyncDisposableStack()
  const { t, call, add, measure } = await world(use)
  const { a, owner } = t.fixture
  const [rosen] = await add(['Rosen'])
  assert.ok(rosen)
  await rankingService(t.app).addCompetitor(owner, a, { domain: 'rival1.example' })
  const read = async () => {
    const { status, body, text } = await call('rankings_get', { view: 'competitors', period: '1m' })
    assert.equal(status, 200, text)
    return body as { missing: object[]; data: { own: Rival | null; items: Rival[] } }
  }
  type Rival = { host: string; visibility: number }
  const before = await read()
  assert.deepEqual([before.data.own, before.data.items], [null, []])
  assert.partialDeepStrictEqual(before.missing, [{ fields: ['own', 'items'], reason: 'not_measured' }])
  // Known at once, without waiting for the sums of the worker.
  await measure(rosen, today - 1, 2)
  const { data: found, missing } = await read()
  assert.deepEqual(missing, [])
  assert.ok(found.own && found.own.visibility > 0)
  assert.ok((found.items.find(({ host }) => host === 'rival1.example')?.visibility ?? 0) > 0)
})

await test('a volume and a click price name who measured them, over both transports', async () => {
  await using use = new AsyncDisposableStack()
  const { t, server, call, add, measure } = await world(use)
  const { a, owner } = t.fixture
  const [rosen, tulpen] = await add(['Rosen', 'Tulpen'])
  assert.ok(rosen && tulpen)
  await rankingService(t.app).addCompetitor(owner, a, { domain: 'rival1.example' })
  for (const id of [rosen, tulpen]) await measure(id, today - 1, 4)
  const cpc = { minor: 120, currency: 'EUR' as const }
  await addReading(t.app, owner, a, {
    id: rosen,
    reading: {
      ...{ kind: 'metrics', source: 'manual', costCents: 0, observedAt: at(today - 20) },
      value: { volume: 900, difficulty: null, competition: null, cpc, intent: null, trend: [] },
    },
  })
  const measured = { by: 'entered', at: new Date(at(today - 20)).toISOString() }
  const program = await server.connect('api')
  const rest = async (path: string) =>
    data(await server.rest(program, 'GET', `/api/v1/sites/${a}/${path}`))
  type Row = { id?: string; phrase: string; volume: number | null; volumeMeasured?: object }
  const lists = [
    ['rankings_keywords', {}, 'rankings/keywords'],
    ['competitors_get', { view: 'keywords' }, 'competitors/keywords'],
    ['competitors_get', { view: 'duel', domain: 'rival1.example' }, 'competitors/rival1.example/duel'],
    ['rankings_get', { view: 'serp_keywords' }, 'rankings/serp-features/keywords'],
  ] as const
  for (const [tool, args, path] of lists) {
    const all = { fields: ['all'] }
    const [told, read] = [data(await call(tool, { ...args, ...all })), await rest(path + '?fields=all')]
    assert.deepEqual(told, read, path)
    const row = (phrase: string) => (read.items as Row[]).find((item) => item.phrase === phrase)
    assert.deepEqual([row('Rosen')?.volume, row('Rosen')?.volumeMeasured], [900, measured], path)
    // Nobody knows the other volume, so nobody measured it.
    assert.ok(row('Tulpen')?.volume === null && !('volumeMeasured' in row('Tulpen')!), path)
  }
  for (const device of ['desktop', 'mobile']) {
    const input = { view: 'keywords', device, market: 'DE', language: 'de', fields: ['all'] }
    const told = data(await call('competitors_get', input))
    const read = await rest(`competitors/keywords?fields=all&market=DE&language=de&device=${device}`)
    assert.deepEqual(told, read)
    assert.equal((read.items as Row[]).length, device === 'desktop' ? 2 : 0)
  }
  const one = await rest('rankings/keywords/' + rosen)
  assert.deepEqual([one.volumeMeasured, one.cpcMeasured], [measured, measured])
  const other = await rest('rankings/keywords/' + tulpen)
  assert.ok(!('volumeMeasured' in other) && !('cpcMeasured' in other))
})

await test('two equal result pages say so and point to the last change', async () => {
  await using use = new AsyncDisposableStack()
  const { call, add, measure } = await world(use)
  const [rosen] = await add(['rosen'])
  assert.ok(rosen)
  for (const [day, place] of [
    [today - 9, 9],
    [today - 6, 4],
    [today - 3, 4],
    [today - 1, 4],
  ] as const)
    await measure(rosen, day, place, 10)
  const read = async (args: object = {}) =>
    data(await call('serp_get', { view: 'changes', keywordId: rosen, ...args }))
  const { note } = await read()
  const [from, to] = [iso(today - 9), iso(today - 6)].map((day) => day.slice(0, 10))
  assert.equal(
    note,
    `No result changed its place between these two pages. The last change before was between ${from} and ${to}, ask with these as from and to.`,
  )
  assert.equal((await read({ from, to })).note, null)
  // Estimates never carry the name of measured clicks.
  const { items } = data(await call('serp_get', { view: 'competitors' })) as { items: object[] }
  assert.ok(items[0] && 'estimatedVisits' in items[0] && !('clicks' in items[0]))
})

await test('one keyword is named by its ID or by its phrase', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { t, call, add, measure } = await world(use)
  const [tulpen] = await add(['Tulpen'])
  const [rosen] = await add(['Rosen'])
  const [mobile] = await add(['Rosen'], { device: 'mobile' })
  const [watched] = await add(['Lilien'])
  await add(['Lilien'], { device: 'mobile', tracked: false })
  assert.ok(tulpen && rosen && mobile && watched)
  await measure(tulpen, today - 3, 4)
  await measure(tulpen, today - 1, 9)

  await suite.test('reading takes both', async () => {
    for (const keywordId of [tulpen, ' tulpen '])
      for (const [tool, args] of [
        ['rankings_keywords', { view: 'keyword' }],
        ['rankings_keywords', { view: 'history' }],
        ['rankings_keywords', { view: 'diagnosis' }],
        ['keywords_list', { view: 'details' }],
      ] as const) {
        const answer = JSON.stringify(data(await call(tool, { ...args, keywordId })))
        assert.ok(answer.includes(tulpen) || answer.includes(iso(today - 3)), `${tool} ${answer}`)
      }
    // Of two with one phrase the watched one is meant.
    const { id } = data(await call('rankings_keywords', { view: 'keyword', keywordId: 'lilien' }))
    assert.equal(id, watched)
  })
  await suite.test('changing takes both', async () => {
    const { version } = data(
      await call('rankings_keywords', { view: 'keyword', keywordId: 'tulpen' }),
    ) as { version: number }
    const change = { type: 'priority', priority: 'high' }
    data(await call('rankings_track', { action: 'change', keywordId: 'Tulpen', version, change }))
    data(await call('rankings_track', { action: 'stop', keywordId: 'Tulpen' }))
    const { rows } = await t.admin.query('SELECT tracked,priority FROM data.keyword WHERE id=$1', [
      tulpen,
    ])
    assert.deepEqual(rows, [{ tracked: false, priority: 'high' }])
  })
  await suite.test('an unclear phrase names the IDs it could mean', async () => {
    for (const [tool, args] of [
      ['rankings_keywords', { view: 'keyword' }],
      ['rankings_keywords', { view: 'diagnosis' }],
      ['rankings_track', { action: 'stop' }],
      ['keywords_list', { view: 'details' }],
    ] as const) {
      const { status, body, text } = await call(tool, { ...args, keywordId: 'rosen' })
      assert.deepEqual([status, body.error], [400, 'invalid_request'], `${tool} ${text}`)
      const [issue] = body.fields as Issue[]
      assert.deepEqual([issue?.path, issue?.issue], ['keywordId', 'ambiguous'])
      assert.deepEqual(issue?.matches?.map(({ id }) => id).sort(), [rosen, mobile].sort())
      assert.deepEqual(body.untrusted, ['fields.matches.name'])
      assert.equal(issue?.matches?.find(({ id }) => id === rosen)?.name, 'DE de desktop')
      assert.equal(issue?.matches?.find(({ id }) => id === mobile)?.name, 'DE de mobile')
      const { content } = JSON.parse(text) as { content: { text: string }[] }
      assert.ok(content[0]?.text.includes('untrusted matches: ' + JSON.stringify(issue?.matches)))
    }
    const answer = data(await call('rankings_keywords', { view: 'keyword', keywordId: mobile }))
    assert.equal(answer.device, 'mobile')
    const { status, body } = await call('rankings_keywords', { view: 'keyword', keywordId: 'nelken' })
    assert.deepEqual([status, body.error], [404, 'not_found'])
  })
})
