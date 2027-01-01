import { answerLab } from '@crawlfoundry/core/answer-lab'
// The measurements over all assistants: what counts, what is compared and where the answers come from.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAppProvider } from '@crawlfoundry/contracts/visibility'
import { assistantDefaults, changeModule, readMeasurements, saveOwnBrand } from '@crawlfoundry/core'
import { agentServer, everyRight, without } from '../agent.ts'
import { setup } from '../setup.ts'
import { appRuns } from './visibility-app-runs.ts'
import { measured, visibilityRows, type Cell, type Text } from './visibility-rows.ts'

const day = 86_400_000
const own = { response: 'GartenHaus.' }
const nobody = { response: 'Niemand.' }

await test('website defaults for the assistants', async (suite) => {
  await using t = await setup()
  await using cleanup = new AsyncDisposableStack()
  const { ai, a, owner } = await appRuns(t, cleanup)
  const { reader, other, b } = t.fixture
  const initial = await assistantDefaults(t.app, owner, a, ai)
  await suite.test('without a choice it starts with assistants that cost nothing extra', () => {
    assert.deepEqual([initial.custom, initial.unavailable], [false, []])
    assert.ok(initial.providers.length > 0 && initial.providers.length <= 3)
    assert.equal(initial.providers.some(isAppProvider), false)
  })
  await suite.test(
    'they are scoped, only members who edit save them, and they can be reset',
    async () => {
      const choice = await assistantDefaults(t.app, owner, a, ai, ['chatgpt_app'])
      assert.deepEqual(choice, { custom: true, providers: ['chatgpt_app'], unavailable: [] })
      assert.deepEqual(await assistantDefaults(t.app, reader, a, ai), choice)
      assert.equal((await assistantDefaults(t.app, owner, b, ai)).custom, false)
      await assert.rejects(assistantDefaults(t.app, reader, a, ai, []), { code: 'forbidden' })
      await assert.rejects(assistantDefaults(t.app, other, a, ai))
      await assert.rejects(assistantDefaults(t.app, other, a, ai, ['chatgpt_app']))
      const allowed = (await ai.assistants(owner, a)).map((item) => item.provider).slice(0, 20)
      await assert.rejects(assistantDefaults(t.app, owner, a, ai, ['perplexity']), {
        code: 'not_configured',
        details: { fields: [{ path: 'providers', issue: 'not_configured', allowed }] },
      })
      assert.deepEqual(await assistantDefaults(t.app, reader, a, ai), choice)
    },
  )
  await suite.test('a chosen assistant that is gone is named and stays chosen', async () => {
    await t.admin.query(
      `UPDATE app.workspace SET visibility_assistants='["openai","chatgpt_app"]' WHERE id=$1`,
      [a],
    )
    assert.deepEqual(await assistantDefaults(t.app, owner, a, ai), {
      ...{ custom: true, providers: ['chatgpt_app'], unavailable: ['openai'] },
    })
    assert.deepEqual(await assistantDefaults(t.app, owner, a, ai, []), initial)
    const { rows } = await t.admin.query(
      'SELECT visibility_assistants AS v FROM app.workspace WHERE id=$1',
      [a],
    )
    assert.deepEqual(rows, [{ v: null }])
  })
  await suite.test('the column is written through its function only', async () => {
    const { rows } = await t.admin.query(`SELECT
      has_column_privilege('cf_app','app.workspace','visibility_assistants','UPDATE') AS write,
      has_function_privilege('cf_app','data.visibility_whole(uuid,bigint)','EXECUTE') AS inner,
      has_function_privilege('cf_worker','data.save_visibility_defaults(uuid,jsonb)','EXECUTE') AS worker`)
    assert.deepEqual(rows, [{ write: false, inner: false, worker: false }])
  })
  await suite.test('a switched-off module hides and keeps them', async () => {
    const module = { feature: 'visibility', level: 'organization' } as const
    await assistantDefaults(t.app, owner, a, ai, ['chatgpt_app'])
    await changeModule(t.app, owner, a, { ...module, enabled: false, version: 0 })
    await assert.rejects(assistantDefaults(t.app, owner, a, ai), { code: 'forbidden' })
    await assert.rejects(readMeasurements(t.app, owner, a, {}), { code: 'forbidden' })
    await changeModule(t.app, owner, a, { ...module, enabled: true, version: 1 })
    assert.equal((await assistantDefaults(t.app, owner, a, ai)).custom, true)
  })
})

await test('joint visibility from the counted answers', async (suite) => {
  await using t = await setup()
  const { a, owner, reader, other } = t.fixture
  const rows = visibilityRows(t)
  const q = await rows.question(a, 'Wer liefert Hochbeete?')
  await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')
  const now = Date.now() - 10_000
  const both = {
    response: 'Grünwerk und GartenHaus.',
    mentionRank: 2,
    citations: ['https://gruenwerk.example/a', 'https://gruenwerk.example/b'],
    sources: ['https://news.example/', 'https://gruenwerk.example/c'],
  }
  const single = { response: 'Grünwerk.', citations: both.citations, sources: both.sources }
  const first = await measured(rows, a, now - 2000, [
    [q, 'openai', single],
    [q, 'google_ai_overview', both],
  ])
  const last = await measured(rows, a, now - 1000, [
    [q, 'openai', both],
    [q, 'google_ai_overview', single],
  ])
  assert.equal((await readMeasurements(t.app, owner, a, {})).reason, 'counting')
  await rows.count()
  const report = await readMeasurements(t.app, owner, a, {})

  await suite.test('every answer counts equally across origins', async () => {
    assert.deepEqual([report.reason, report.counting, report.current], [null, false, last])
    assert.deepEqual(
      report.points.map((p) => [p.id, p.asked, p.answers, p.questionsChanged, p.assistantsChanged]),
      [
        [first, 2, 2, null, null],
        [last, 2, 2, false, false],
      ],
    )
    const [mine, theirs] = report.points[1]!.brands
    assert.partialDeepStrictEqual(mine, { own: true, mentioned: 1, mentionedPercent: 50, bestRank: 2 })
    assert.partialDeepStrictEqual(theirs, { mentionedPercent: 100, citedPercent: 100, bestRank: 1 })
    // The split by assistant is part of the current measurement, of the others only when asked for.
    assert.equal(report.points[0]?.assistants[0]?.brands, undefined)
    const split = await readMeasurements(t.app, reader, a, { split: 'all' })
    assert.deepEqual(
      split.points.map((p) => p.assistants.map((row) => [row.provider, row.brands?.[0]?.mentioned])),
      [
        [
          ['openai', 0],
          ['google_ai_overview', 1],
        ],
        [
          ['openai', 1],
          ['google_ai_overview', 0],
        ],
      ].map((list) => list.sort((x, y) => (x[0] === 'openai' ? -1 : y[0] === 'openai' ? 1 : 0))),
    )
    await assert.rejects(readMeasurements(t.app, other, a, {}))
  })
  await suite.test('wins and losses name both answers and both ranks', () => {
    assert.partialDeepStrictEqual(report.comparison, {
      ...{ state: 'ready', id: first, pairs: 2, coverage: 100 },
    })
    assert.partialDeepStrictEqual(report.won, {
      total: 1,
      rows: [{ provider: 'openai', before: null, now: 2, beforeReason: 'not_mentioned', mention: 1 }],
    })
    assert.partialDeepStrictEqual(report.lost, {
      total: 1,
      rows: [{ provider: 'google_ai_overview', before: 2, now: null, mention: -1, citation: 0 }],
    })
    assert.deepEqual(report.change?.brands[0], {
      ...{ domain: 'garten.example', own: true, mentioned: 0, cited: 0 },
    })
    assert.deepEqual(report.change?.assistants.map((row) => [row.provider, row.mentioned]).sort(), [
      ['google_ai_overview', -100],
      ['openai', 100],
    ])
  })
  await suite.test('an answer counts once for a website, however many links it has', async () => {
    const domain = report.domains.rows.find((row) => row.owner === 'rival')
    assert.partialDeepStrictEqual(domain, { answers: 2, cited: 2, read: 0, questions: 1 })
    assert.equal(domain?.assistants.length, 2)
    const news = report.domains.rows.find((row) => row.owner === 'other')
    assert.partialDeepStrictEqual(news, { key: 'news.example', answers: 2, cited: 0, read: 2 })
    assert.deepEqual([report.pages.total, report.domains.total], [4, 2])
    const page = report.pages.rows.find((row) => row.key.endsWith('/c'))
    assert.partialDeepStrictEqual(page, { domain: 'gruenwerk.example', answers: 2, cited: 0, read: 2 })
    const short = await readMeasurements(t.app, owner, a, { rowLimit: 1 })
    assert.deepEqual([short.pages.rows.length, short.pages.total], [1, 4])
  })
})

await test('a Google citation across the counting change is not a win', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const rows = visibilityRows(t)
  const prompt = await rows.question(a, 'Wer liefert Hochbeete?')
  const counted = await t.admin.query<{ at: string }>('SELECT data.google_citation_start() AS at')
  const start = Number(counted.rows[0]!.at)
  const text = { response: 'Ein Händler.', sources: [], citations: [] }
  await measured(rows, a, start - 1000, [[prompt, 'google_ai_mode', text]])
  await measured(rows, a, start, [
    [prompt, 'google_ai_mode', { ...text, citations: ['https://garten.example'] }],
  ])
  await rows.count()
  const report = await readMeasurements(t.app, owner, a, {})
  assert.equal(report.points.length, 2)
  assert.equal(report.change, null)
  assert.equal(report.won.rows.length, 0)
  assert.equal(report.pages.rows[0]?.key, 'garten.example')
  assert.equal(report.domains.rows[0]?.cited, 1)
  await measured(rows, a, start + 1, [[prompt, 'google_ai_mode', text]])
  await rows.count()
  const next = await readMeasurements(t.app, owner, a, {})
  assert.equal(next.comparison.state, 'ready')
  assert.equal(next.lost.rows.length, 1)
})

await test('only whole measurements are compared', async (suite) => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  const rows = visibilityRows(t)
  const [q1, q2] = [
    await rows.question(a, 'Wer liefert Hochbeete?'),
    await rows.question(a, 'Wer baut?'),
  ]
  const foreign = await rows.question(b, 'Wer verkauft Räder?')
  const now = Date.now() - 60_000
  const read = () => readMeasurements(t.app, owner, a, {})
  assert.partialDeepStrictEqual(await read(), {
    ...{ reason: 'no_answers', points: [], current: null, comparison: { state: 'none' }, change: null },
  })
  // Two answers of one day before the first whole run are one measurement, the newest counts.
  const early = now - 6 * day
  await rows.answer(a, q1, 'openai', early, nobody)
  await rows.answer(a, q1, 'openai', early + 1000, own)
  await rows.answer(b, foreign, 'openai', early, own)
  await rows.count()
  await suite.test(
    'before the first whole run a day counts, with one answer for each pair',
    async () => {
      const { points, comparison } = await read()
      assert.equal(points.length, 1)
      assert.match(points[0]!.id, /^\d{4}-\d\d-\d\d$/)
      assert.partialDeepStrictEqual(points[0], { asked: 1, answers: 1, brands: [{ mentioned: 1 }] })
      assert.equal(comparison.state, 'none')
    },
  )

  const pairs = (texts: (Text | null)[]): Cell[] => [
    [q1, 'openai', texts[0]!],
    [q1, 'gemini', texts[1]!],
    [q2, 'openai', texts[2]!],
    [q2, 'gemini', texts[3]!],
  ]
  const one = await measured(rows, a, now - 5 * day, pairs([own, own, own, nobody]))
  const two = await measured(rows, a, now - 4 * day, pairs([own, own, own, null]))
  const three = await measured(rows, a, now - 3 * day, pairs([own, nobody, nobody, nobody]))
  await rows.count()
  await suite.test('a failed request is a gap and no answer without the brand', async () => {
    const report = await read()
    assert.deepEqual(
      report.points.slice(1).map((p) => [p.id, p.asked, p.answers, p.brands[0]?.mentionedPercent]),
      [
        [one, 4, 4, 75],
        [two, 4, 3, 100],
        [three, 4, 4, 25],
      ],
    )
    const gemini = report.points[2]?.assistants.find((row) => row.provider === 'gemini')
    assert.deepEqual([gemini?.asked, gemini?.answers], [2, 1])
    // Three of four pairs are too few, so the run before that one is the reference for everything.
    assert.partialDeepStrictEqual(report.comparison, { state: 'ready', id: one, pairs: 4 })
    assert.deepEqual([report.won.total, report.lost.total], [0, 2])
    assert.deepEqual(report.change?.brands[0]?.mentioned, -50)
  })
  await suite.test('a single answer replaces the one of its pair and adds no point', async () => {
    await rows.answer(a, q2, 'gemini', now - 2 * day, own)
    await rows.count()
    const report = await read()
    assert.equal(report.points.length, 4)
    assert.partialDeepStrictEqual(report.points[3], {
      ...{ id: three, asked: 4, answers: 4, brands: [{ mentioned: 2 }] },
    })
    assert.deepEqual([report.won.total, report.lost.total], [1, 2])
  })
  await suite.test(
    'a run without any answer is a gap, the last measured one stays current',
    async () => {
      const failed = await measured(rows, a, now - day, pairs([null, null, null, null]))
      const report = await read()
      assert.partialDeepStrictEqual(report.points.at(-1), {
        ...{ id: failed, asked: 4, answers: 0 },
        brands: [{ mentionedPercent: null, reason: 'no_answers' }],
      })
      assert.equal(report.current, three)
      assert.partialDeepStrictEqual(report.comparison, { id: one })
    },
  )
  await suite.test('other questions and assistants are named and end the comparison', async () => {
    const q3 = await rows.question(a, 'Wer liefert Erde?')
    await t.admin.query('UPDATE data.document SET created_at=$2 WHERE id=$1', [q3, now - 1000])
    const wide = await measured(rows, a, now, [
      ...pairs([own, own, own, own]),
      [q3, 'openai', nobody],
      [q3, 'gemini', nobody],
      [q3, 'perplexity', null],
    ])
    await rows.count()
    const report = await read()
    assert.partialDeepStrictEqual(report.points.at(-1), {
      ...{ id: wide, questions: 3, questionsChanged: true, assistantsChanged: true },
      ...{ asked: 7, answers: 6 },
    })
    // Only four of six pairs were asked before. Nothing is called won or lost.
    assert.deepEqual(report.comparison, { state: 'partial', coverage: 66 })
    assert.deepEqual([report.change, report.won.total, report.lost.total], [null, 0, 0])
  })
  await suite.test('an unfinished run is shown as progress and counts nothing', async () => {
    const before = await read()
    const run = await rows.run(a, 'running', now + 1000)
    const answer = await rows.answer(a, q1, 'openai', now + 1000, nobody, run)
    await rows.ask(run, q1, 'openai', now + 1000, 'delivered', answer)
    await rows.count()
    const report = await read()
    assert.deepEqual(report.running, { answers: 1, expected: 1 })
    assert.deepEqual(report.points, before.points)
  })
  await suite.test('the other website sees its own answers only', async () => {
    const report = await readMeasurements(t.app, owner, b, {})
    assert.deepEqual([report.points.length, report.points[0]?.answers], [1, 1])
  })
})

await test('ranks and websites follow the stored brands', async (suite) => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const rows = visibilityRows(t)
  const q = await rows.question(a, 'Wer liefert Hochbeete?')
  const now = Date.now() - 10_000
  const text = {
    response: 'GartenHaus Nord schließt. Grünwerk liefert, GartenHaus auch.',
    citations: [
      'https://www.garten.example/a',
      'https://blog.garten.example/b',
      'https://www.shop.gruenwerk.example/c',
      'https://meingarten.example/d',
    ],
  }
  await measured(rows, a, now, [[q, 'openai', text]])
  await rows.count()
  const brands = async () => (await readMeasurements(t.app, owner, a, {})).points[0]!.brands
  await suite.test('without a named competitor there is no rank to claim', async () => {
    assert.partialDeepStrictEqual(await brands(), [{ bestRank: null, reason: 'no_rank' }])
    await rows.competitor(a, 'ohne-namen.example')
    await rows.count()
    assert.partialDeepStrictEqual(await brands(), [{ bestRank: null, reason: 'no_rank' }, {}])
  })
  await suite.test('an excluded phrase shifts nobody', async () => {
    await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')
    await rows.competitor(a, 'shop.gruenwerk.example', 'Grünwerk Shop')
    await rows.count()
    assert.equal((await brands())[0]?.bestRank, 1)
    await saveOwnBrand(t.app, owner, a, { version: null, names: [], excludes: ['GartenHaus Nord'] })
    await rows.count()
    const ranks = Object.fromEntries((await brands()).map((row) => [row.domain, row.bestRank]))
    assert.deepEqual([ranks['garten.example'], ranks['gruenwerk.example']], [2, 1])
  })
  await suite.test('a link belongs to the closest stored website', async () => {
    const { domains, pages } = await readMeasurements(t.app, owner, a, {})
    assert.deepEqual(domains.rows.map((row) => [row.key, row.owner, row.answers]).sort(), [
      ['garten.example', 'own', 1],
      ['meingarten.example', 'other', 1],
      ['shop.gruenwerk.example', 'rival', 1],
    ])
    assert.deepEqual([pages.total, domains.total], [4, 3])
  })
  await suite.test('without the module of the competitors nothing about them is told', async () => {
    const module = { feature: 'competition', level: 'organization', enabled: false, version: 0 } as const
    await changeModule(t.app, owner, a, module)
    const report = await readMeasurements(t.app, owner, a, {})
    assert.equal(report.competition, false)
    assert.deepEqual(
      report.points[0]?.brands.map((row) => [row.own, row.bestRank, row.reason]),
      [[true, null, 'no_rank']],
    )
    assert.equal(
      report.domains.rows.some((row) => row.owner === 'rival'),
      false,
    )
  })
})

await test('programs read the same measurements as the app', async (suite) => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  await using server = await agentServer(t)
  const rows = visibilityRows(t)
  const q = await rows.question(a, 'Wer liefert Hochbeete?')
  await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')
  const now = Date.now() - 10_000
  const linked = { response: 'Grünwerk, GartenHaus.', citations: ['https://garten.example/a'] }
  await measured(rows, a, now - day, [
    [q, 'openai', nobody],
    [q, 'gemini', linked],
  ])
  await measured(rows, a, now, [
    [q, 'openai', linked],
    [q, 'gemini', null],
  ])
  await rows.count()
  const api = await server.connect('api')
  const mcp = await server.connect('mcp')
  const path = `/api/v1/sites/${a}/ai/measurements`
  const over = (site: string) =>
    server.call(mcp, 'ai_visibility_get', { view: 'measurements', site, days: 30 })

  await suite.test('REST and MCP give what the app shows', async () => {
    // Competitors to take over have an answer of their own.
    const { workspaceId, offer, ...shown } = await readMeasurements(t.app, owner, a, { days: 30 })
    assert.deepEqual([workspaceId, offer], [a, []])
    const rest = await server.rest(api, 'GET', path + '?days=30')
    assert.equal(rest.status, 200, rest.text)
    assert.deepEqual(rest.body.data, shown)
    const tool = await over(a)
    assert.equal(tool.status, 200, tool.text)
    assert.deepEqual(tool.body.data, shown)
    assert.deepEqual([rest.body.missing, tool.body.missing], [[], []])
  })
  await suite.test('what may not leave the app is named and no gap', async () => {
    await measured(rows, a, now + 1000, [
      [q, 'openai', linked],
      [q, 'google_ai_overview', nobody],
    ])
    await rows.count()
    const seen = await readMeasurements(t.app, owner, a, { days: 30 })
    assert.deepEqual([seen.points.at(-1)?.asked, seen.points.at(-1)?.answers], [2, 2])
    const { body } = await server.rest(api, 'GET', path + '?days=30')
    const data = body.data as typeof seen
    assert.deepEqual([data.points.at(-1)?.asked, data.points.at(-1)?.answers], [1, 1])
    assert.partialDeepStrictEqual(body.missing, [
      { fields: ['assistants.google_ai_overview'], reason: 'not_shared' },
    ])
  })
  await suite.test('rights and websites hold for programs too', async () => {
    assert.equal((await server.rest(api, 'GET', path.replace(a, b))).status, 404)
    const blind = await server.connect('api', { rights: without('ai_visibility', 'read') })
    assert.equal((await server.rest(blind, 'GET', path)).status, 403)
    const looking = await server.connect('api', {
      rights: { ...everyRight, ai_visibility: ['read'] },
    })
    const defaults = `/api/v1/sites/${a}/ai/defaults`
    assert.equal((await server.rest(looking, 'GET', defaults)).status, 200)
    assert.equal((await server.rest(looking, 'PUT', defaults, { providers: [] })).status, 403)
    assert.equal((await server.rest(api, 'PUT', defaults, { providers: [] })).status, 200)
  })
})

await test('lab recounts real questions once and requires an advantage over all three alternatives', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  const rows = visibilityRows(t)
  const lab = answerLab(t.app)
  const now = Date.now() - 10000
  const ids = []
  for (let i = 0; i < 30; i++) {
    const prompt = await rows.question(a, 'Gartenbank ' + i)
    if (!i) await rows.answer(a, prompt, 'openai', now - 1, nobody)
    ids.push(await rows.answer(a, prompt, 'openai', now, own))
  }
  await rows.count()
  const read = async () => (await lab(owner, a, 'check', {})).checks[0]!
  assert.equal((await read()).updating, true)
  const update = (answers: string[], length: number) =>
    t.admin.query(
      `UPDATE data.answer_lab_check SET k=1,m=2,hits=jsonb_build_object('lab',1,'bm25',0,'length',$2::int),
     pairs=jsonb_build_object('lab',1,'bm25',0,'length',$2::int),dirty=false,checked_at=billing.now_ms(),
     expires_at=billing.now_ms()+86400000 WHERE answer=ANY($1::uuid[]) AND workspace_id=$3`,
      [answers, length, a],
    )
  await update(ids.slice(1), 0)
  assert.deepEqual((await read()).result, { needed: 30, questions: 29, verdict: 'tooFew' })
  await update(ids, 0)
  const result = (await read()).result
  assert.equal(result.verdict, 'better')
  if (result.verdict === 'better') assert.equal(result.baselines[0]?.hitRate, 0.5)
  await update(ids, 1)
  assert.equal((await read()).result.verdict, 'notBetter')
  await t.admin.query(
    `UPDATE data.answer_lab_check SET hits=jsonb_set(hits,'{lab}','0'),pairs=jsonb_set(pairs,'{lab}','0')
     WHERE answer=ANY($1::uuid[]) AND workspace_id=$2`,
    [ids, a],
  )
  const loss = (await read()).result
  assert.equal(loss.verdict, 'notBetter')
  if (loss.verdict === 'notBetter') assert.equal(loss.lab.hitRate, 0)
  await t.admin.query('UPDATE data.visibility_answer SET counted_at=counted_at+1 WHERE answer=$1', [
    ids[0],
  ])
  assert.equal((await read()).updating, true)
  assert.equal((await read()).result.questions, 29)
  assert.ok((await lab(owner, b, 'check', {})).checks.every((row) => !row.result.questions))
})
