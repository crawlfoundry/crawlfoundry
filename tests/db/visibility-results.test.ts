import assert from 'node:assert/strict'
import { test } from 'node:test'
import { observationLimit } from '@crawlfoundry/contracts/visibility'
import {
  readAnswerChanges,
  readAnswerDetail,
  readAnswerHistory,
  readAnswerResults,
  readBrandReport,
  readTopics,
  readVisibilitySummary,
  readVoiceCourse,
  changeQuestions,
  visibility,
} from '@crawlfoundry/core'
import { byAssistant, latestAnswers } from '../../apps/web/src/visibility-data.ts'
import { setup } from '../setup.ts'
import { visibilityRows } from './visibility-rows.ts'

const day = 86_400_000
const at = (time: string) => Date.parse(time)
const period = { from: '2026-12-01', to: '2026-12-21' }
const named = { response: 'GartenHaus ist gut.', mentionRank: 2 }
const silent = { response: 'Niemand.' }
const linked = { response: 'Niemand.', citations: ['https://garten.example/a'] }

await test('the matrix and the changes come from every answer, with the figures of the page before', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const rows = visibilityRows(t)
  const first = await rows.question(a, 'Wer bietet Hochbeete an?')
  const second = await rows.question(a, 'Wo gibt es Pflanzkübel?')
  await rows.question(a, 'Noch ohne Antwort?')
  await rows.answer(a, first, 'openai', at('2026-12-10T08:00:00Z'), named)
  await rows.answer(a, second, 'openai', at('2026-12-10T08:01:00Z'), named)
  await rows.answer(a, first, 'gemini', at('2026-12-10T08:02:00Z'), silent)
  // Half past midnight in Berlin, still the day before in UTC.
  await rows.answer(a, first, 'openai', at('2026-12-11T23:30:00Z'), silent)
  // The later answer of a day wins, whatever case its model is written in.
  const newest = await rows.answer(
    a,
    first,
    'openai',
    at('2026-12-12T09:00:00Z'),
    { ...named, mentionRank: 1 },
    null,
    'OpenAI',
  )
  await rows.answer(a, second, 'openai', at('2026-12-12T09:01:00Z'), linked)
  const read = (query = {}) => readAnswerResults(t.app, owner, a, { period, ...query })

  await suite.test('an answer that waits to be counted is missing, not negative', async () => {
    const found = await read()
    assert.deepEqual([found.questions, found.waiting, found.total, found.days], [3, 6, 0, []])
    await rows.count()
  })

  await suite.test('the newest answers equal what the browser worked out', async () => {
    const found = await read()
    const page = await visibility(t.app, owner, a, { page: 1, tracked: true })
    const latest = latestAnswers(page.observations)
    assert.deepEqual(
      found.cells.map((c) => [c.id, c.mentioned, c.cited, c.mentionRank, c.citations, c.localRun]),
      latest.map((o) => [o.id, o.mentioned, o.cited, o.mentionRank, o.citations, o.localRun]),
    )
    assert.deepEqual(
      found.models.map((m) => [m.model, m.answers, m.mentioned, m.cited]),
      byAssistant(latest).map((m) => [m.name, m.total, m.mentions, m.cited]),
    )
    assert.deepEqual([found.days, found.day], [['2026-12-12', '2026-12-10'], null])
    assert.equal(found.previous, '2026-12-10')
    // The first question was named both times, the second one no more.
    assert.deepEqual(
      found.models.map((m) => [m.model.toLowerCase(), m.change]),
      [
        ['openai', { pairs: 2, mentioned: -1, cited: 1 }],
        ['gemini', null],
      ],
    )
    assert.deepEqual(
      found.trends.map((line) => [
        line.model.toLowerCase(),
        line.points.map((p) => [p.day, p.answers, p.mentioned]),
      ]),
      [
        ['gemini', [['2026-12-10', 1, 0]]],
        [
          'openai',
          [
            ['2026-12-10', 2, 2],
            ['2026-12-12', 2, 1],
          ],
        ],
      ],
    )
    const track = found.tracks.find((row) => row.prompt === first)
    assert.deepEqual(track?.points.at(-1), {
      day: '2026-12-12',
      answers: 1,
      mentioned: 1,
      answer: newest,
    })
    assert.deepEqual(track?.points[0]?.answers, 2)
  })

  await suite.test('one day, one question and one topic narrow the matrix', async () => {
    const earlier = await read({ day: '2026-12-10' })
    assert.deepEqual([earlier.day, earlier.total, earlier.previous], ['2026-12-10', 3, null])
    assert.equal(earlier.trends[0]?.points.length, 1)
    const nothing = await read({ day: '2026-12-11' })
    assert.deepEqual([nothing.day, nothing.total], [null, 3])
    assert.equal((await read({ prompts: [second] })).total, 1)
    assert.equal((await read({ prompts: [] })).total, 0)
    await changeQuestions(t.app, owner, a, { action: 'topic', prompts: [second], topic: 'Töpfe' })
    assert.deepEqual(
      (await read({ topic: 'töpfe' })).cells.map((c) => c.prompt),
      [second],
    )
    assert.equal((await read({ topic: 'Beete' })).questions, 0)
  })

  await suite.test('the stored answers come page by page with the figures of the newest', async () => {
    const history = (query = {}, actor = owner, site = a) =>
      readAnswerHistory(t.app, actor, site, { prompts: [first, second], ...query })
    const all = await history()
    assert.deepEqual([all.total, all.rows.length, all.waiting], [6, 6, 0])
    assert.equal(all.rows[0]?.prompt, second)
    // Question and assistant count once, the day before that counts its own newest answers.
    assert.deepEqual(all.newest, { answers: 3, mentioned: 1, cited: 1 })
    assert.deepEqual(
      all.days.map((row) => [row.day, row.answers, row.mentioned]),
      [
        ['2026-12-10', 3, 2],
        ['2026-12-12', 2, 1],
      ],
    )
    assert.deepEqual(
      all.models.map((name) => name.toLowerCase()),
      ['gemini', 'openai'],
    )
    assert.deepEqual(all.domains, [{ domain: 'garten.example', citations: 1, sources: 0 }])
    const gemini = await history({ model: 'GEMINI' })
    assert.deepEqual([gemini.total, gemini.newest.answers, gemini.days.length], [1, 1, 1])
    assert.equal(gemini.models.length, 2)
    // A day lists the newest answer of each pair, like the figures above it.
    const day = await history({ day: '2026-12-12' })
    assert.deepEqual([day.total, day.newest.answers, day.rows[1]?.id], [2, 2, newest])
    assert.equal((await history({ domain: 'garten.example' })).total, 1)
    assert.equal((await history({ result: 'mentioned' })).total, 3)
    assert.equal((await history({ result: 'missing' })).total, 3)
    assert.equal((await history({ result: 'cited' })).total, 1)
    const beyond = await history({ page: 2 })
    assert.deepEqual([beyond.rows.length, beyond.newest.answers], [0, 3])
    // Another website shows nothing of it, and nobody without access gets in.
    assert.deepEqual((await history({}, owner, b)).rows, [])
    assert.equal((await history({}, reader)).total, 6)
    await assert.rejects(history({}, other), { code: 'not_found' })
  })

  await suite.test('changes compare two measured days', async () => {
    const found = await readAnswerChanges(t.app, owner, a, { period })
    assert.deepEqual([found.day, found.base, found.pairs], ['2026-12-12', '2026-12-10', 2])
    assert.deepEqual(
      [found.mentioned, found.cited, found.rank],
      [
        { won: 0, lost: 1 },
        { won: 1, lost: 0 },
        { won: 1, lost: 0 },
      ],
    )
    assert.deepEqual(
      found.rows.map((row) => [row.question, row.now.mentioned, row.before.mentioned]),
      [
        ['Wo gibt es Pflanzkübel?', false, true],
        ['Wer bietet Hochbeete an?', true, true],
      ],
    )
    const single = await readAnswerChanges(t.app, owner, a, { period, day: '2026-12-10' })
    assert.deepEqual([single.day, single.base, single.pairs], ['2026-12-10', null, 0])
  })

  await suite.test('one answer shows its origin and everything found in it', async () => {
    const found = await readAnswerDetail(t.app, reader, a, newest)
    assert.deepEqual(
      [found.record.body.model, found.origin, found.provider, found.mentioned, found.cited],
      ['OpenAI', 'api', 'openai', true, false],
    )
    // The place a person read in the assistant counts, also without a competitor beside it.
    assert.deepEqual(
      [found.rank, found.brands],
      [1, [{ domain: 'garten.example', named: true, cited: false, rank: 1 }]],
    )
    assert.equal(found.localRun, 'once')
    await assert.rejects(readAnswerDetail(t.app, owner, b, newest), { code: 'not_found' })
    await assert.rejects(readAnswerDetail(t.app, owner, a, first), { code: 'not_found' })
  })

  await suite.test('strangers read nothing', async () => {
    assert.equal((await readAnswerResults(t.app, reader, a, { period })).total, 3)
    for (const run of [readAnswerResults, readAnswerChanges, readVoiceCourse, readTopics])
      await assert.rejects(run(t.app, other, a, { period }))
    await assert.rejects(readBrandReport(t.app, other, a, { brand: 'GartenHaus' }))
    assert.equal((await readAnswerResults(t.app, owner, b, { period })).total, 0)
  })

  await suite.test('more answers than a page of the browser still count', async () => {
    const start = at('2026-12-13T00:00:00Z')
    for (let i = 0; i <= observationLimit; i++)
      await rows.answer(a, first, 'perplexity', start + i * 1000, i ? silent : named)
    await rows.count()
    const found = await read()
    assert.equal(found.total, 4)
    assert.equal(found.models.find((m) => m.model === 'gemini')?.answers, 1)
    const page = await visibility(t.app, owner, a, { page: 1, tracked: true })
    assert.ok(!page.observations.some((o) => o.model === 'gemini'))
  })
})

await test('share of voice over time and by topic follows the figure of the period', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const rows = visibilityRows(t)
  await rows.competitor(a, 'gruenwerk.example', 'Grünwerk')
  const beds = await rows.question(a, 'Wer bietet Hochbeete an?')
  const pots = await rows.question(a, 'Wo gibt es Pflanzkübel?')
  // It names the brand itself, so its mentions say nothing about the share.
  const brand = await rows.question(a, 'Ist GartenHaus gut?')
  await changeQuestions(t.app, owner, a, { action: 'topic', prompts: [beds], topic: 'Beete' })
  const both = { response: 'GartenHaus und Grünwerk.' }
  await rows.answer(a, beds, 'openai', at('2026-12-02T10:00:00Z'), both)
  await rows.answer(a, beds, 'openai', at('2026-12-09T10:00:00Z'), named)
  await rows.answer(a, pots, 'openai', at('2026-12-09T10:00:00Z'), { response: 'Grünwerk.' })
  await rows.answer(a, brand, 'openai', at('2026-12-09T10:00:00Z'), named)
  await rows.count()

  const found = await readVoiceCourse(t.app, owner, a, { period, interval: 'week' })
  const summary = await readVisibilitySummary(t.app, owner, a, { period })
  assert.deepEqual(found.share, summary.share)
  assert.deepEqual(
    found.points.map((p) => [p.from, p.answers, p.brands.map((b) => [b.mentioned, b.share])]),
    [
      [
        '2026-11-30',
        1,
        [
          [1, 50],
          [1, 50],
        ],
      ],
      [
        '2026-12-07',
        2,
        [
          [1, 50],
          [1, 50],
        ],
      ],
    ],
  )
  const month = await readVoiceCourse(t.app, owner, a, { period, interval: 'month', topic: 'beete' })
  assert.deepEqual(
    month.points.map((p) => [p.from, p.brands.map((b) => b.share)]),
    [['2026-12-01', [67, 33]]],
  )
  const topics = await readTopics(t.app, owner, a, { period })
  assert.deepEqual(
    topics.topics.map((row) => [row.topic, row.questions, row.answers, row.mentioned, row.share]),
    [
      ['Beete', 1, 2, 2, 67],
      [null, 2, 2, 1, 0],
    ],
  )
  // Without the module of the competitors there is nothing to share with.
  await t.admin.query("UPDATE app.organization SET disabled_modules='{competition}'")
  const alone = await readTopics(t.app, owner, a, { period })
  assert.deepEqual([alone.reason, alone.topics[0]?.share], ['module', null])
})

await test('the brand report counts the newest answer to every stored question of a brand', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const rows = visibilityRows(t)
  const watched = await rows.question(a, 'Wer bietet Hochbeete an?')
  const loose = await rows.question(a, 'Wo gibt es Pflanzkübel?', false)
  const now = Date.now() - day
  await rows.answer(a, watched, 'openai', now - 1000, named)
  await rows.answer(a, watched, 'openai', now, silent)
  await rows.answer(a, loose, 'gemini', now, named)
  await rows.count()
  const found = await readBrandReport(t.app, owner, a, { brand: 'gartenhaus' })
  assert.deepEqual(
    [found.questions, found.models.map((m) => [m.model, m.mentioned, m.answers])],
    [
      2,
      [
        ['gemini', 1, 1],
        ['openai', 0, 1],
      ],
    ],
  )
  assert.equal(found.models[0]?.evidence[0]?.question.text, 'Wo gibt es Pflanzkübel?')
  const none = await readBrandReport(t.app, owner, a, { brand: 'Garten' })
  assert.deepEqual([none.questions, none.models], [0, []])
})
