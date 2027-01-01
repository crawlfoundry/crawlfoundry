import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { VisibilitySummary } from '@crawlfoundry/contracts/visibility-summary'
import {
  dashboard,
  dashboardStates,
  importKeywords,
  readCitations,
  readVisibilitySummary,
} from '@crawlfoundry/core'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { setup } from '../setup.ts'
import { visibilityRows } from './visibility-rows.ts'

const period = { from: '2026-12-01', to: '2026-12-21' }
const at = (time: string) => Date.parse(time)

await test('visibility measurements follow runs, time zone and access', async (suite) => {
  await using t = await setup()
  const { a, b, org, owner, reader, other, apiKey } = t.fixture
  await t.admin.query("UPDATE app.organization SET time_zone='Europe/Berlin' WHERE id=$1", [org])
  const rows = visibilityRows(t)
  const watched = await rows.question(a, 'Wer bietet Hochbeete an?')
  const loose = await rows.question(a, 'Wie baue ich ein Hochbeet?', false)
  const foreign = await rows.question(b, 'Wer verkauft Räder?')
  await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')

  // 23:30 UTC on the first is already the second of December in Berlin.
  await rows.answer(a, watched, 'openai', at('2026-12-01T23:30:00Z'), {
    response: 'Grünwerk ist bekannt.',
  })
  // Started at 23:50 in Berlin, answered after midnight. Gemini is missing.
  const run = await rows.run(a, 'settled', at('2026-12-08T22:50:00Z'))
  const time = at('2026-12-08T23:10:00Z')
  const text = {
    response: 'GartenHaus und Grünwerk.',
    citations: ['https://garten.example/hochbeet', 'https://gruenwerk.example/'],
  }
  const late = await rows.answer(a, watched, 'openai', time, text, run)
  await rows.answer(a, loose, 'openai', time, { response: 'GartenHaus.' }, run)
  await rows.ask(run, watched, 'openai', time, 'delivered', late)
  await rows.ask(run, watched, 'gemini', time, 'failed')
  // A running run and another website do not count, not even as single answers.
  const open = await rows.run(a, 'running', at('2026-12-10T10:00:00Z'))
  const soon = at('2026-12-10T10:01:00Z')
  const early = await rows.answer(a, watched, 'openai', soon, { response: 'GartenHaus.' }, open)
  await rows.ask(open, watched, 'openai', soon, 'delivered', early)
  await rows.answer(b, foreign, 'openai', at('2026-12-08T10:01:00Z'), { response: 'RadHaus.' })

  const read = (actor: Parameters<typeof readVisibilitySummary>[1], site: typeof a) =>
    readVisibilitySummary(t.app, actor, site, { period })
  const check = (found: VisibilitySummary) => {
    assert.equal(found.questions, 1)
    assert.equal(found.measurements, 2)
    assert.deepEqual([found.waiting, found.counting], [0, false])
    assert.deepEqual([found.origin, found.origins], ['api', [{ origin: 'api', answers: 2 }]])
    assert.deepEqual(found.running, { answers: 1, expected: 1 })
    assert.deepEqual(
      found.points.map((p) => [p.day, p.run, p.answers, p.mentioned, p.cited]),
      [
        ['2026-12-02', null, 1, 0, 0],
        ['2026-12-08', run, 1, 1, 1],
      ],
    )
    assert.deepEqual([found.comparison, found.change], [{ state: 'none' }, null])
    assert.deepEqual(found.total?.assistants, [
      { provider: 'openai', model: 'openai', answers: 2, mentioned: 1, cited: 1 },
    ])
    assert.deepEqual(
      found.share.brands.map((row) => [row.domain, row.mentioned, row.share]),
      [
        ['garten.example', 1, 33],
        ['gruenwerk.example', 2, 67],
      ],
    )
  }

  await suite.test('an answer waits until it is counted', async () => {
    const found = await read(owner, a)
    assert.deepEqual([found.total, found.waiting, found.counting], [null, 2, true])
    await rows.count()
  })
  await suite.test('owner and reader see the same measurements of their website', async () => {
    check(await read(owner, a))
    check(await read(reader, a))
  })
  await suite.test('a campaign counts its own questions only', async () => {
    const campaign = { brand: ' gartenhaus ', market: 'DE', language: 'de' } as const
    const some = await readVisibilitySummary(t.app, owner, a, { period, campaign })
    assert.deepEqual([some.questions, some.total?.answers], [1, 2])
    const brand = { ...campaign, brand: 'Andere' }
    const none = await readVisibilitySummary(t.app, owner, a, { period, campaign: brand })
    assert.deepEqual([none.questions, none.total], [0, null])
  })
  await suite.test('another website keeps its own numbers, strangers get none', async () => {
    const own = await read(owner, b)
    assert.deepEqual([own.questions, own.measurements, own.total?.answers], [1, 1, 1])
    for (const [actor, site] of [
      [reader, b],
      [other, a],
      [apiKey.identity, a],
    ] as const)
      await assert.rejects(read(actor, site))
  })
  await suite.test('the app role reaches the run tables only through the function', async () => {
    const { rows } = await t.admin.query(
      `SELECT has_table_privilege('cf_app','jobs.visibility_ask','SELECT') AS asks,
        has_table_privilege('cf_app','jobs.visibility_batch','SELECT') AS runs,
        has_function_privilege('cf_app','data.visibility_reader(uuid,date,date,integer)','EXECUTE') AS app,
        has_function_privilege('cf_worker','data.visibility_reader(uuid,date,date,integer)','EXECUTE') AS worker`,
    )
    assert.deepEqual(rows, [{ asks: false, runs: false, app: true, worker: false }])
  })
  await suite.test('a period in days ends today where the organization is', async () => {
    const { rows: zones } = await t.admin.query<{ zone: string; today: string }>(
      `SELECT z AS zone,((now() AT TIME ZONE z)::date)::text AS today
       FROM unnest(ARRAY['Pacific/Kiritimati','Pacific/Pago_Pago']) z`,
    )
    // These two never share a day.
    assert.notEqual(zones[0]?.today, zones[1]?.today)
    for (const { zone, today } of zones) {
      await t.admin.query('UPDATE app.organization SET time_zone=$2 WHERE id=$1', [org, zone])
      const found = await readVisibilitySummary(t.app, owner, a, { period: { days: 30 } })
      assert.equal(found.period.to, today)
      assert.equal(found.zone, zone)
      assert.equal(Date.parse(found.period.to) - Date.parse(found.period.from), 30 * 86_400_000)
    }
    await t.admin.query("UPDATE app.organization SET time_zone='Europe/Berlin' WHERE id=$1", [org])
  })
  await suite.test('a deleted answer leaves the measurement', async () => {
    await t.admin.query('DELETE FROM data.document WHERE id=$1', [late])
    const found = await read(owner, a)
    assert.deepEqual(
      found.points.map((p) => p.day),
      ['2026-12-02'],
    )
  })
})

await test('origins stay apart and only pairs measured both times are compared', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const rows = visibilityRows(t)
  const [first, second] = [
    await rows.question(a, 'Wer bietet Hochbeete an?'),
    await rows.question(a, 'Wo gibt es Pflanzkübel?'),
  ]
  const yes = { response: 'GartenHaus.' }
  const no = { response: 'Niemand.' }
  const [before, now] = [at('2026-11-20T10:00:00Z'), at('2026-12-10T10:00:00Z')]
  await rows.answer(a, first, 'openai', before, no)
  await rows.answer(a, second, 'openai', before, yes)
  await rows.answer(a, first, 'openai', now, yes)
  await rows.answer(a, first, 'openai', now + 1000, no)
  await rows.answer(a, second, 'openai', now, yes)
  await rows.answer(a, second, 'google_ai_overview', now, no)
  await rows.count()
  const read = (origin?: 'search') =>
    readVisibilitySummary(t.app, owner, a, { period, ...(origin && { origin }) })

  const found = await read()
  assert.deepEqual(found.origins, [
    { origin: 'api', answers: 3 },
    { origin: 'search', answers: 1 },
  ])
  assert.deepEqual([found.origin, found.total?.answers, found.total?.mentioned], ['api', 3, 2])
  assert.deepEqual(found.comparison, { state: 'ready', pairs: 2, coverage: 100 })
  // One question rose from none to half of its answers, the other stayed.
  assert.deepEqual(found.change, { mentioned: 25, cited: 0 })
  const search = await read('search')
  assert.deepEqual([search.total?.answers, search.comparison], [1, { state: 'none' }])

  const fresh = await rows.question(a, 'Wer liefert Erde?')
  await rows.answer(a, fresh, 'openai', now, yes)
  await rows.count()
  const partial = await read()
  assert.deepEqual([partial.comparison, partial.change], [{ state: 'partial', coverage: 66 }, null])
  // An answer of the period before still changes the comparison, but waits for no figure of this one.
  await rows.answer(a, fresh, 'openai', before, no)
  const early = await read()
  assert.deepEqual([early.waiting, early.counting, early.comparison], [0, true, partial.comparison])
  await rows.count()
  const complete = await read()
  assert.deepEqual(
    [complete.counting, complete.comparison],
    [false, { state: 'ready', pairs: 3, coverage: 100 }],
  )
})

await test('single and repeated answers complete the last whole measurement', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const rows = visibilityRows(t)
  const [first, second] = [
    await rows.question(a, 'Wer bietet Hochbeete an?'),
    await rows.question(a, 'Wo gibt es Pflanzkübel?'),
  ]
  const yes = { response: 'GartenHaus.' }
  const no = { response: 'Niemand.' }
  const day = (n: number) => at(`2026-12-0${n}T10:00:00Z`)
  const read = (from = period.from) =>
    readVisibilitySummary(t.app, owner, a, { period: { from, to: period.to } })
  const course = async (from?: string) =>
    (await read(from)).points.map((p) => [p.day, p.run, p.answers, p.mentioned])

  // Before the first whole measurement the day counts.
  await rows.answer(a, first, 'openai', day(1), no)
  await rows.count()
  assert.deepEqual(await course(), [['2026-12-01', null, 1, 0]])

  const whole = await rows.run(a, 'settled', day(2), 'schedule')
  const kept = await rows.answer(a, first, 'openai', day(2), yes, whole)
  await rows.ask(whole, first, 'openai', day(2), 'delivered', kept)
  await rows.ask(whole, second, 'openai', day(2), 'failed')
  await rows.count()
  const start = ['2026-12-01', null, 1, 0]
  assert.deepEqual(await course(), [start, ['2026-12-02', whole, 1, 1]])

  // The failed question is asked again: the same measurement, now complete.
  const again = await rows.run(a, 'settled', day(3))
  const late = await rows.answer(a, second, 'openai', day(3), yes, again)
  await rows.ask(again, second, 'openai', day(3), 'delivered', late)
  await rows.count()
  assert.deepEqual(await course(), [start, ['2026-12-02', whole, 2, 2]])

  // A single question replaces its answer, one for another assistant is no part of the measurement.
  await rows.answer(a, first, 'openai', day(4), no)
  await rows.answer(a, first, 'gemini', day(4), yes)
  await rows.count()
  assert.deepEqual(await course(), [start, ['2026-12-02', whole, 2, 1]])
  const found = await read()
  assert.deepEqual([found.total?.answers, found.total?.mentioned, found.measurements], [5, 3, 2])
  assert.equal((await readCitations(t.app, owner, a, { period })).measurements, 2)
  // Behind the measurement they draw no point of their own.
  const rest = await read('2026-12-03')
  assert.deepEqual([rest.points, rest.total?.answers], [[], 3])

  // By hand with everything the schedule asks: a new measurement.
  const manual = await rows.run(a, 'settled', day(5))
  for (const prompt of [first, second]) {
    const id = await rows.answer(a, prompt, 'openai', day(5), yes, manual)
    await rows.ask(manual, prompt, 'openai', day(5), 'delivered', id)
  }
  await rows.count()
  assert.deepEqual((await course()).at(-1), ['2026-12-05', manual, 2, 2])
  assert.equal((await read()).measurements, 3)
})

await test('another model of the same installation is no part of the measurement', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const rows = visibilityRows(t)
  const asked = await rows.question(a, 'Wer bietet Hochbeete an?')
  const yes = { response: 'GartenHaus.' }
  const no = { response: 'Niemand.' }
  const day = (n: number) => at(`2026-12-0${n}T10:00:00Z`)
  const course = async () =>
    (await readVisibilitySummary(t.app, owner, a, { period })).points.map((p) => [
      p.day,
      p.run,
      p.answers,
      p.mentioned,
    ])
  const whole = await rows.run(a, 'settled', day(2), 'schedule')
  const first = await rows.answer(a, asked, 'local', day(2), yes, whole, 'modell-a')
  await rows.ask(whole, asked, 'local', day(2), 'delivered', first)
  await rows.answer(a, asked, 'local', day(3), no, null, 'modell-b')
  await rows.count()
  assert.deepEqual(await course(), [['2026-12-02', whole, 1, 1]])
  // The same model, written differently, replaces its answer.
  await rows.answer(a, asked, 'local', day(4), no, null, 'Modell-A')
  await rows.count()
  assert.deepEqual(await course(), [['2026-12-02', whole, 1, 0]])
})

await test('a brand name comes from the pool, else from saved result titles', async () => {
  await using t = await setup()
  const { a, b, owner, other } = t.fixture
  const pool = competitorPoolService(t.app)
  const domain = 'garten-bluehte.example'
  const { ids } = await importKeywords(t.app, owner, a, {
    entries: [{ phrase: 'hochbeet', topic: null }],
    tracked: true,
    maximumCents: 0,
    source: 'manual',
    list: 'Kern',
    market: 'DE',
    language: 'de',
    engine: 'google',
    device: 'desktop',
    location: null,
  })
  assert.equal((await pool.brand(owner, a, { domain })).name, null)
  // Without a profile, like an import. A page bought through another account stays hidden.
  await t.admin.query(
    `INSERT INTO data.rank_serp_page(workspace_id,keyword_id,profile,observed_at,items) VALUES ($1,$2,'',1,$3)`,
    [a, ids[0], JSON.stringify([{ host: 'www.' + domain, title: 'Hochbeete kaufen | Garten Blühte' }])],
  )
  assert.equal((await pool.brand(owner, a, { domain })).name, 'Garten Blühte')
  assert.equal((await pool.brand(owner, b, { domain })).name, null)
  await assert.rejects(pool.brand(other, a, { domain }))
})

await test('services count the same settled answers as visibility', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const rows = visibilityRows(t)
  const prompt = await rows.question(a, 'Wo gibt es Töpfe?')
  const at = Date.now() - 60000
  await rows.answer(a, prompt, 'openai', at, { response: 'GartenHaus.' })
  await rows.answer(a, prompt, 'gemini', at + 1000, { response: 'Anderswo.' })
  await rows.count()
  const { view } = await dashboard(t.app, owner)
  assert.ok(view)
  const { items } = await dashboardStates(t.app, owner, { view, workspaceId: a, figures: '1' })
  const { total } = await readVisibilitySummary(t.app, owner, a, { period: { days: 29 } })
  assert.ok(total)
  assert.equal(total.answers, 2)
  assert.equal(total.mentioned, 1)
  assert.deepEqual(items?.[0]?.services.visibility, { value: 50, asOf: at + 1000, previous: null })
})
