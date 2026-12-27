// Sources, topics and questions over all assistants, also while a run is on its way.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  changeModule,
  changeQuestions,
  exportMeasuredSources,
  readAnswerDetail,
  readMeasuredQuestions,
  readMeasuredSource,
  readMeasuredSources,
  readMeasuredTopics,
  readMeasurements,
  stopMeasurement,
} from '@crawlfoundry/core'
import { agentServer, everyRight, without } from '../agent.ts'
import { setup } from '../setup.ts'
import { measured, visibilityRows, type Text } from './visibility-rows.ts'

const day = 86_400_000
const nobody = { response: 'Niemand.' }
const own = { response: 'GartenHaus.' }
const rival = { response: 'Grünwerk.' }
const both = { response: 'Grünwerk, dann GartenHaus.' }
const links = (text: { response: string }, citations: string[], sources: string[] = []): Text => ({
  ...{ ...text, citations, sources },
})
const page = {
  own: 'https://garten.example/a',
  rival: 'https://gruenwerk.example/a',
  second: 'https://gruenwerk.example/b',
  news: 'https://news.example/x',
}

await test('sources of all assistants', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const rows = visibilityRows(t)
  await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')
  const q1 = await rows.question(a, 'Wer liefert Hochbeete?')
  const q2 = await rows.question(a, 'Wer baut Beete?')
  const now = Date.now() - 10_000
  const list = (query: Parameters<typeof readMeasuredSources>[3] = {}) =>
    readMeasuredSources(t.app, owner, a, query)

  await suite.test('without an answer there is a reason and no row', async () => {
    const empty = await list()
    assert.partialDeepStrictEqual(empty, {
      ...{ reason: 'no_answers', current: null, at: null, answers: 0, total: 0, rows: [], points: [] },
      groups: { own: { answers: 0, percent: null, change: null } },
    })
    const query = { view: 'domains', item: 'garten.example' } as const
    await assert.rejects(readMeasuredSource(t.app, owner, a, query), { code: 'not_found' })
    const file = await exportMeasuredSources(t.app, owner, a, {})
    assert.partialDeepStrictEqual(file, { allowed: true, rows: [] })
  })

  const first = await measured(rows, a, now - day, [
    [q1, 'openai', links(own, [page.own])],
    [q1, 'gemini', links(rival, [page.rival])],
    [q2, 'openai', nobody],
    [q2, 'gemini', nobody],
  ])
  const last = await measured(rows, a, now, [
    [q1, 'openai', links(own, [page.rival, page.second], [page.news])],
    [q1, 'gemini', links(rival, [page.rival], [page.own])],
    [q2, 'openai', links(both, [page.rival])],
    [q2, 'gemini', nobody],
  ])
  await rows.count()

  await suite.test('every page counts once for an answer, with its change and assistants', async () => {
    const found = await list()
    assert.partialDeepStrictEqual(found, {
      ...{ reason: null, current: last, provisional: false, answers: 4, total: 4 },
      comparison: { state: 'ready', id: first },
      counts: { own: 1, rival: 2, other: 1 },
    })
    assert.partialDeepStrictEqual(found.rows[0], {
      ...{ item: 'gruenwerk.example/a', domain: 'gruenwerk.example', owner: 'rival' },
      ...{ answers: 3, cited: 3, read: 0, percent: 75, questions: 2, change: 50 },
      assistants: { 'api:openai': 2, 'api:gemini': 1 },
    })
    const mine = found.rows.find((row) => row.owner === 'own')
    assert.partialDeepStrictEqual(mine, { answers: 1, cited: 0, read: 1, change: 0 })
  })
  await suite.test('own, competitors and others over time', async () => {
    const { groups, points } = await list()
    assert.deepEqual(
      points.map((p) => [p.id, p.answers, p.own, p.rival, p.other]),
      [
        [first, 4, 1, 1, 0],
        [last, 4, 1, 3, 1],
      ],
    )
    assert.deepEqual(groups, {
      own: { answers: 1, percent: 25, change: 0 },
      rival: { answers: 3, percent: 75, change: 50 },
      other: { answers: 1, percent: 25, change: 25 },
    })
  })
  await suite.test('filters, search, order and pages', async () => {
    const items = async (query: Parameters<typeof list>[0]) =>
      (await list(query)).rows.map((r) => r.item)
    const a1 = 'gruenwerk.example/a'
    const rest = ['garten.example/a', 'gruenwerk.example/b', 'news.example/x']
    assert.deepEqual(await items({}), [a1, ...rest])
    assert.deepEqual(await items({ kind: 'cited' }), [a1, 'gruenwerk.example/b'])
    assert.deepEqual(await items({ kind: 'read' }), ['garten.example/a', 'news.example/x'])
    assert.deepEqual(await items({ owner: 'rival' }), [a1, 'gruenwerk.example/b'])
    assert.deepEqual(await items({ domain: 'gruenwerk.example', text: '/B' }), ['gruenwerk.example/b'])
    assert.deepEqual(await items({ sort: 'item', descending: false }), [
      ...rest.slice(0, 1),
      a1,
      ...rest.slice(1),
    ])
    assert.deepEqual((await items({ sort: 'change' }))[0], a1)
    assert.deepEqual((await items({ sort: 'by:api:gemini' })).slice(0, 2), [a1, 'garten.example/a'])
    assert.deepEqual(await items({ view: 'domains' }), [
      ...['gruenwerk.example', 'garten.example', 'news.example'],
    ])
    const one = await list({ assistant: 'api:gemini' })
    assert.deepEqual([one.answers, one.total, one.assistants.length], [2, 2, 2])
    const second = await list({ owner: 'rival', page: 2, size: 10 })
    assert.deepEqual([second.total, second.rows, second.counts.other], [2, [], 1])
  })
  await suite.test('one source names the questions, answers and its course', async () => {
    const found = await readMeasuredSource(t.app, owner, a, {
      view: 'pages',
      item: 'gruenwerk.example/a',
    })
    assert.partialDeepStrictEqual(found, {
      ...{ url: page.rival, owner: 'rival', of: 4, answers: 3, cited: 3, total: 2 },
      points: [
        { id: first, answers: 4, linked: 1 },
        { id: last, answers: 4, linked: 3 },
      ],
    })
    assert.deepEqual(
      found.questions.map((row) => [row.prompt, row.of, row.answers.map((x) => x.assistant)]),
      [
        [q1, 2, ['api:gemini', 'api:openai']],
        [q2, 2, ['api:openai']],
      ],
    )
    const site = await readMeasuredSource(t.app, owner, a, { view: 'domains', item: 'garten.example' })
    assert.partialDeepStrictEqual(site, { url: null, answers: 1, read: 1, total: 1 })
  })
  await suite.test('the file holds the whole list', async () => {
    const file = await exportMeasuredSources(t.app, owner, a, { sort: 'answers' })
    assert.deepEqual([file.allowed, file.answers, file.rows.length], [true, 4, 4])
    const some = await exportMeasuredSources(t.app, owner, a, { items: ['garten.example/a'] })
    assert.deepEqual(
      some.rows.map((row) => row.item),
      ['garten.example/a'],
    )
  })
  await suite.test('only members of the website read them, and only with the module', async () => {
    assert.equal((await readMeasuredSources(t.app, reader, a, {})).total, 4)
    await assert.rejects(readMeasuredSources(t.app, other, a, {}))
    await assert.rejects(exportMeasuredSources(t.app, other, a, {}))
    assert.equal((await readMeasuredSources(t.app, owner, b, {})).total, 0)
    const competition = { feature: 'competition', level: 'organization' } as const
    await changeModule(t.app, owner, a, { ...competition, enabled: false, version: 0 })
    const blind = await list()
    assert.deepEqual([blind.competition, blind.counts.rival, blind.counts.other], [false, 0, 3])
    const module = { feature: 'visibility', level: 'organization' } as const
    await changeModule(t.app, owner, a, { ...module, enabled: false, version: 1 })
    await assert.rejects(list(), { code: 'forbidden' })
  })
})

await test('topics of all assistants', async (suite) => {
  await using t = await setup()
  const { a, b, owner, other } = t.fixture
  const rows = visibilityRows(t)
  await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')
  const beds = await rows.question(a, 'Wer liefert Hochbeete?')
  const kits = await rows.question(a, 'Welcher Bausatz taugt etwas?')
  const loose = await rows.question(a, 'Was kostet ein Gärtner?')
  await changeQuestions(t.app, owner, a, { action: 'topic', prompts: [beds, kits], topic: 'Beete' })
  const now = Date.now() - 10_000
  const first = await measured(rows, a, now - day, [
    [beds, 'openai', own],
    [kits, 'google_ai_overview', own],
    [loose, 'openai', nobody],
  ])
  const last = await measured(rows, a, now, [
    [beds, 'openai', both],
    [kits, 'google_ai_overview', rival],
    [loose, 'openai', own],
  ])
  await rows.count()
  const read = (query = {}) => readMeasuredTopics(t.app, owner, a, query)

  await suite.test('share, change and leader of each topic', async () => {
    const found = await read()
    assert.partialDeepStrictEqual(found, {
      ...{ current: last, mentionedPercent: 67, demand: 'open', comparison: { id: first } },
    })
    assert.partialDeepStrictEqual(found.topics, [
      {
        ...{ topic: 'Beete', questions: 2, answers: 2, mentioned: 1, mentionedPercent: 50, change: -50 },
        leader: { domain: 'gruenwerk.example', own: false, mentionedPercent: 100 },
        points: [{ mentionedPercent: 100 }, { mentionedPercent: 50 }],
      },
      { topic: null, mentionedPercent: 100, change: 100, leader: { own: true }, stakes: [] },
    ])
    // The share as in the overview of the measurement.
    const [mine] = (await readMeasurements(t.app, owner, a, {})).points.at(-1)!.brands
    assert.equal(mine?.mentionedPercent, found.mentionedPercent)
  })
  await suite.test('every brand of one topic over time', async () => {
    const { chosen } = await read()
    assert.equal(chosen?.topic, 'Beete')
    assert.deepEqual(
      chosen.brands.map((row) => [row.domain, row.mentionedPercent, row.change]),
      [
        ['garten.example', 50, -50],
        ['gruenwerk.example', 100, 100],
      ],
    )
    assert.deepEqual(
      chosen.points.map((point) => point.brands.map((row) => row.mentionedPercent)),
      [
        [100, 0],
        [50, 100],
      ],
    )
    assert.equal((await read({ topic: 'beete' })).chosen?.topic, 'Beete')
    assert.equal((await read({ topic: null })).chosen?.topic, null)
    assert.equal((await read({ topic: 'Fremd' })).chosen, null)
  })
  await suite.test('one assistant alone', async () => {
    const { topics } = await read({ assistant: 'api:openai' })
    assert.deepEqual(
      topics.map((row) => [row.topic, row.answers, row.mentionedPercent, row.change]),
      [
        ['Beete', 1, 100, 0],
        [null, 1, 100, 100],
      ],
    )
  })
  await suite.test('other websites stay apart', async () => {
    await assert.rejects(readMeasuredTopics(t.app, other, a, {}))
    assert.deepEqual((await readMeasuredTopics(t.app, owner, b, {})).topics, [])
  })
})

await test('questions against all assistants while a run is on its way', async (suite) => {
  await using t = await setup()
  const { a, owner, other } = t.fixture
  const rows = visibilityRows(t)
  await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')
  const q1 = await rows.question(a, 'Wer liefert Hochbeete?')
  const q2 = await rows.question(a, 'Wer baut Beete?')
  await rows.question(a, 'Wie tief ist ein Beet?', false)
  const now = Date.now() - 60_000
  const read = (query: Parameters<typeof readMeasuredQuestions>[3] = {}) =>
    readMeasuredQuestions(t.app, owner, a, query)
  const cellsOf = async (prompt: string) => {
    const { rows: found } = await read()
    const cells = found.find((row) => row.prompt === prompt)!.cells
    return Object.fromEntries(cells.map((cell) => [cell.assistant, cell]))
  }

  await suite.test('before the first run every question is there without a cell', async () => {
    const found = await read()
    assert.partialDeepStrictEqual(found, { reason: 'no_answers', total: 2, assistants: [], track: null })
    assert.deepEqual(
      found.rows.map((row) => [row.cells, row.mentionedPercent]),
      [
        [[], null],
        [[], null],
      ],
    )
    assert.equal((await read({ tracked: false })).total, 1)
  })

  const start = now - 2 * day
  const run = await rows.run(a, 'running', start)
  await suite.test('answers of the first run appear one by one, without asking again', async () => {
    const answer = await rows.answer(a, q1, 'openai', start, both, run)
    await rows.ask(run, q1, 'openai', start, 'delivered', answer)
    await rows.ask(run, q1, 'gemini', start, 'waiting')
    await rows.ask(run, q2, 'openai', start, 'failed', null, 'balance')
    await rows.ask(run, q2, 'gemini', start, 'unresolved')
    assert.partialDeepStrictEqual(await cellsOf(q1), {
      'api:openai': { state: 'counting', answer: null },
      'api:gemini': { state: 'waiting', reason: null, answer: null },
    })
    await rows.count()
    const cells = await cellsOf(q1)
    assert.partialDeepStrictEqual(cells['api:openai'], {
      state: 'answered',
      answer: { id: answer, mentioned: true, rank: 2, rankReason: null, provisional: true },
    })
    assert.partialDeepStrictEqual(await cellsOf(q2), {
      'api:openai': { state: 'failed', reason: 'balance' },
      'api:gemini': { state: 'unresolved' },
    })
    const report = await readMeasurements(t.app, owner, a, {})
    assert.partialDeepStrictEqual(report, {
      ...{ reason: null, provisional: true, current: run, running: { answers: 1, expected: 4 } },
      points: [{ answers: 1, brands: [{ mentionedPercent: 100, bestRank: 2 }, {}] }],
      comparison: { state: 'none' },
    })
    assert.partialDeepStrictEqual(await read(), { provisional: true, counts: { all: 2, open: 2 } })
  })
  await suite.test('once it is finished the same answers are the measurement', async () => {
    await t.admin.query(
      `UPDATE jobs.visibility_batch SET state='settled',cost_cents=0,finished_at=measured_at WHERE id=$1`,
      [run],
    )
    await t.admin.query(
      `UPDATE jobs.visibility_ask SET state='failed',reason='busy',actual_micros=0 WHERE state IN ('waiting','unresolved')`,
    )
    const report = await readMeasurements(t.app, owner, a, {})
    assert.partialDeepStrictEqual(report, { provisional: false, current: run, running: null })
    assert.partialDeepStrictEqual((await cellsOf(q1))['api:gemini'], { state: 'failed', reason: 'busy' })
  })

  const second = await measured(rows, a, now - day, [
    [q1, 'openai', own],
    [q1, 'gemini', nobody],
    [q2, 'openai', nobody],
    [q2, 'gemini', own],
  ])
  const third = await measured(rows, a, now, [
    [q1, 'openai', rival],
    [q1, 'gemini', links(both, [page.own])],
    [q2, 'openai', nobody],
    [q2, 'gemini', nobody],
  ])
  await rows.count()
  await suite.test('newest answers with rank, change and course', async () => {
    const found = await read({ sort: 'text', descending: false })
    assert.partialDeepStrictEqual(found, { current: third, comparison: { state: 'ready', id: second } })
    const [build, supply] = found.rows
    assert.partialDeepStrictEqual(supply, {
      ...{ prompt: q1, answers: 2, mentioned: 1, cited: 1, mentionedPercent: 50, change: 0 },
      points: [
        { id: run, answers: 1, mentioned: 1 },
        { id: second, answers: 2, mentioned: 1 },
        { id: third, answers: 2, mentioned: 1 },
      ],
    })
    assert.partialDeepStrictEqual(build, { prompt: q2, mentionedPercent: 0, change: -50 })
    assert.partialDeepStrictEqual((await cellsOf(q1))['api:openai'], {
      answer: { mentioned: false, rank: null, rankReason: 'not_mentioned', counted: true },
      before: { mentioned: true, rank: 1 },
    })
  })
  await suite.test('filters count the same questions they list', async () => {
    const { counts } = await read()
    assert.deepEqual(counts, { all: 2, missing: 1, won: 1, lost: 2, open: 0 })
    for (const show of ['all', 'missing', 'won', 'lost', 'open'] as const)
      assert.equal((await read({ show })).total, counts[show], show)
    assert.deepEqual(
      (await read({ show: 'missing' })).rows.map((row) => row.prompt),
      [q2],
    )
    assert.deepEqual(
      (await read({ text: 'hochbeete' })).rows.map((row) => row.prompt),
      [q1],
    )
    assert.deepEqual(
      (await read({ sort: 'by:api:gemini' })).rows.map((row) => row.prompt),
      [q1, q2],
    )
    assert.deepEqual((await read({ sort: 'share', descending: false })).rows[0]?.prompt, q2)
    assert.equal((await read({ topic: null })).total, 2)
    assert.equal((await read({ topic: 'Beete' })).total, 0)
  })
  await suite.test('one question with the rank of every answer', async () => {
    const { track, rows: found } = await read({ prompts: [q1], track: true })
    assert.equal(found.length, 1)
    assert.deepEqual(
      track?.map((step) => step.answers.map((row) => [row.assistant, row.rank, row.rankReason])),
      [
        [['api:openai', 2, null]],
        [
          ['api:gemini', null, 'not_mentioned'],
          ['api:openai', 1, null],
        ],
        [
          ['api:gemini', 2, null],
          ['api:openai', null, 'not_mentioned'],
        ],
      ],
    )
    const answer = track.at(-1)!.answers.find((row) => row.rank === 2)!
    const detail = await readAnswerDetail(t.app, owner, a, answer.id)
    assert.deepEqual(
      [detail.rank, detail.brands?.map((row) => [row.domain, row.rank])],
      [
        2,
        [
          ['garten.example', 2],
          ['gruenwerk.example', 1],
        ],
      ],
    )
    assert.throws(() => read({ track: true }))
  })
  await suite.test('a later run shows its answers beside the finished measurement', async () => {
    const next = await rows.run(a, 'running', now + 1000)
    const answer = await rows.answer(a, q1, 'openai', now + 1000, own, next)
    await rows.ask(next, q1, 'openai', now + 1000, 'delivered', answer)
    await rows.ask(next, q1, 'gemini', now + 1000, 'waiting')
    await rows.count()
    const cells = await cellsOf(q1)
    assert.partialDeepStrictEqual(cells['api:openai'], {
      answer: { id: answer, provisional: true, counted: false },
      before: { mentioned: false },
    })
    assert.partialDeepStrictEqual(cells['api:gemini'], {
      ...{ state: 'waiting', answer: { mentioned: true, provisional: false } },
    })
    const report = await readMeasurements(t.app, owner, a, {})
    assert.deepEqual([report.current, report.provisional], [third, false])
  })
  await suite.test('other people see nothing', async () => {
    await assert.rejects(readMeasuredQuestions(t.app, other, a, {}))
  })
})

await test('programs read the same lists as the app', async (suite) => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  await using server = await agentServer(t)
  const rows = visibilityRows(t)
  const q = await rows.question(a, 'Wer liefert Hochbeete?')
  await changeQuestions(t.app, owner, a, { action: 'topic', prompts: [q], topic: 'Beete' })
  await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')
  const now = Date.now() - 10_000
  const run = await measured(rows, a, now, [
    [q, 'openai', links(both, [page.own, page.rival])],
    [q, 'gemini', nobody],
  ])
  await rows.count()
  const api = await server.connect('api')
  const mcp = await server.connect('mcp')
  const base = `/api/v1/sites/${a}/ai/measurements`
  type Data = Record<string, unknown> & { items: Record<string, unknown>[] }
  const views = {
    measured_questions: '/questions',
    measured_topics: '/topics',
    measured_sources: '/sources',
    measured_source: '/source?item=garten.example/a',
  }
  await suite.test('REST and MCP give the same figures', async () => {
    for (const [view, path] of Object.entries(views)) {
      const rest = await server.rest(api, 'GET', base + path)
      assert.equal(rest.status, 200, rest.text)
      const input = view === 'measured_source' ? { item: 'garten.example/a' } : {}
      const tool = await server.call(mcp, 'ai_visibility_get', { view, site: a, ...input })
      assert.equal(tool.status, 200, tool.text)
      const [one, two] = [rest.body.data, tool.body.data] as [Data, Data]
      assert.equal(one.measurement, run)
      assert.equal(two.measurement, run)
      if (view === 'measured_source') assert.deepEqual(one, two)
      else assert.equal(one.items.length, two.items.length)
    }
    const { rows: shown } = await readMeasuredSources(t.app, owner, a, {})
    const { body } = await server.rest(api, 'GET', base + '/sources?fields=all')
    assert.equal((body.data as Data).items.length, shown.length)
  })
  await suite.test('a program gets the rank of every answer', async () => {
    const { body } = await server.rest(api, 'GET', `${base}/questions?promptId=${q}&course=true`)
    const data = body.data as { course: { answers: object[] }[] }
    assert.partialDeepStrictEqual(data.course[0]?.answers, [
      { rank: null, rankReason: 'not_mentioned' },
      { rank: 2, rankReason: null },
    ])
  })
  await suite.test('what may not leave the app is named and no gap', async () => {
    await measured(rows, a, now + 1000, [
      [q, 'openai', links(both, [page.own])],
      [q, 'google_ai_overview', links(own, [page.news])],
    ])
    await rows.count()
    for (const path of ['/questions', '/topics', '/sources']) {
      const { body, text } = await server.rest(api, 'GET', base + path)
      assert.partialDeepStrictEqual(
        body.missing,
        [{ fields: ['assistants.google_ai_overview'], reason: 'not_shared' }],
        path + text,
      )
      assert.equal(text.includes('news.example'), false)
      assert.equal(text.includes('search:google_ai_overview'), false)
    }
    assert.equal((await readMeasuredSources(t.app, owner, a, {})).answers, 2)
  })
  await suite.test('rights and websites hold for programs too', async () => {
    const blind = await server.connect('api', { rights: without('ai_visibility', 'read') })
    const looking = await server.connect('api', { rights: { ...everyRight, ai_visibility: ['read'] } })
    for (const path of Object.values(views)) {
      assert.equal((await server.rest(api, 'GET', (base + path).replace(a, b))).status, 404, path)
      assert.equal((await server.rest(blind, 'GET', base + path)).status, 403, path)
      assert.equal((await server.rest(looking, 'GET', base + path)).status, 200, path)
    }
    const unknown = await server.rest(api, 'GET', base + '/topics?topic=Fremd')
    assert.equal(unknown.status, 404)
  })
})

await test('stopping a measurement on its way', async () => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const rows = visibilityRows(t)
  const prompt = await rows.question(a, 'Wer liefert Hochbeete?')
  const at = Date.now() - 60_000
  const run = await rows.run(a, 'running', at)
  await rows.ask(run, prompt, 'openai', at, 'waiting')
  const state = { workspaceId: a, run }
  const ask = (actor: typeof owner, stop?: true) =>
    stopMeasurement(t.app, actor, a, { run, ...(stop && { stop }) })
  assert.deepEqual(await ask(owner), { ...state, cancellable: true, stopping: false })
  assert.equal((await ask(reader)).cancellable, false)
  await assert.rejects(ask(reader, true), { code: 'forbidden' })
  await assert.rejects(ask(other), { code: 'not_found' })
  await assert.rejects(stopMeasurement(t.app, owner, b, { run }), { code: 'not_found' })
  assert.deepEqual(await ask(owner, true), { ...state, cancellable: false, stopping: true })
})
