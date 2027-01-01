import { translator } from '../../apps/web/src/messages.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CandidateQuery, Topic } from '@crawlfoundry/contracts/keyword-discovery'
import { aiModels } from '@crawlfoundry/contracts/research'
import type { Search } from '../../apps/web/src/context.ts'
import {
  candidateQuery,
  clearFilters,
  filtered,
  lookOf,
  onlyQuick,
  quickOf,
  topicsShown,
} from '../../apps/web/src/keyword-discovery-view.ts'

await test('one table: quick filters, phrase comparisons and topics become one server query', () => {
  assert.equal(candidateQuery({}).tab, 'all')
  const trend = CandidateQuery.parse(candidateQuery({ kwSort: 'trend', kwTrend: '-50..-10' }))
  assert.equal(trend.sort, 'trend')
  assert.deepEqual(trend.trend, { min: -50, max: -10 })
  assert.equal(CandidateQuery.safeParse({ trend: { min: -101 } }).success, false)
  assert.equal(clearFilters({ kwTrend: '-50..' }).kwTrend, undefined)
  const tabs = (['new', 'questions', 'ai', 'easy', 'volume', 'chances'] as const).map(
    (kwShow) => candidateQuery({ kwShow }).tab,
  )
  assert.deepEqual(tabs, ['new', 'questions', 'fanout', 'easy', 'volume', 'chances'])
  // A quick filter never rewrites a column filter of the same measure.
  assert.deepEqual(candidateQuery({ kwShow: 'easy', kwDifficulty: '40-60' }).difficulty, {
    min: 40,
    max: 60,
  })
  // Old addresses of the removed views open the matching quick filter.
  assert.equal(quickOf({ kwList: 'questions' }), 'questions')
  assert.deepEqual(
    [candidateQuery({ kwShow: 'shared' }).tab, candidateQuery({ kwShow: 'shared' }).multipleModels],
    ['fanout', true],
  )
  assert.equal(quickOf({ kwList: 'ai' }), 'ai')
  assert.equal(quickOf({ kwList: 'topics' }), 'all')
  assert.equal(quickOf({ kwList: 'ai', kwShow: 'new' }), 'new')

  const contains = candidateQuery({ kwText: 'rosen  schneiden', kwOut: 'kaufen' })
  assert.deepEqual(contains.include, ['rosen', 'schneiden'])
  assert.deepEqual(contains.exclude, ['kaufen'])
  const starts = candidateQuery({ kwText: ' rosen schneiden ', kwMatch: 'starts' })
  assert.equal(starts.starts, 'rosen schneiden')
  assert.equal(starts.include, undefined)
  assert.equal(candidateQuery({ kwText: 'rosen', kwMatch: 'exact' }).exact, 'rosen')

  const a = 'a'.repeat(16)
  const b = 'b'.repeat(16)
  assert.deepEqual(candidateQuery({ kwTopic: a + ',' + b }).topics, [a, b])
  assert.equal(candidateQuery({}).topics, undefined)
  // Every query the page builds is one the server accepts.
  for (const search of [
    {},
    { kwShow: 'ai' as const, kwTopic: a, kwCpc: '50-200', kwIntent: 'commercial,transactional' },
    { kwText: 'rosen', kwMatch: 'starts' as const, kwFrom: 'fanout,related', kwSize: 100 as const },
  ])
    assert.ok(CandidateQuery.safeParse(candidateQuery(search)).success)

  assert.equal(onlyQuick({ kwShow: 'ai' }), true)
  assert.equal(onlyQuick({ kwShow: 'ai', kwText: 'rosen' }), false)
  assert.equal(filtered({ kwMatch: 'exact', kwText: 'rosen' }), true)
  assert.deepEqual(clearFilters({ kwRun: 3, kwShow: 'ai', kwTopic: a, kwMatch: 'exact', page: 4 }), {
    kwRun: 3,
    kwShow: undefined,
    kwTopic: undefined,
    kwMatch: undefined,
    kwText: undefined,
    kwOut: undefined,
    kwVolume: undefined,
    kwDifficulty: undefined,
    kwTrend: undefined,
    kwCpc: undefined,
    kwWords: undefined,
    kwIntent: undefined,
    kwFrom: undefined,
    kwOrder: undefined,
    kwList: undefined,
    tcLook: 'keywords',
    page: undefined,
  })
})

await test('a run opens with its topics, whatever asks for keywords shows those', () => {
  assert.equal(lookOf({ kwRun: 7 }), 'topics')
  assert.equal(lookOf({ kwRun: 7, tcOpen: 'a'.repeat(16), page: 2 }), 'topics')
  assert.equal(lookOf({ tcLook: 'keywords' }), 'keywords')
  for (const search of [
    { kwText: 'rosen' },
    { kwList: 'ai' as const },
    { kwTopic: 'none' },
    { kwSort: 'difficulty' as const },
    { kwSize: 100 as const },
    { kbPlace: 1004437 },
  ]) {
    assert.equal(lookOf(search), 'keywords', JSON.stringify(search))
    assert.equal(lookOf({ ...search, tcLook: 'topics' }), 'topics')
  }
  assert.equal(lookOf({ kwList: 'topics' }), 'topics')
  // The keywords of a purchase are never hidden behind the topics.
  const kwOrder = '6f1c0b5e-4c1d-4a3a-9a11-3c0e2d1b7a07'
  assert.equal(lookOf({ kwOrder, tcLook: 'topics' }), 'keywords')
  // Without a filter left, the table of the keywords stays open.
  assert.equal(lookOf(clearFilters({ kwRun: 7, kwText: 'rosen' })), 'keywords')
  assert.deepEqual(candidateQuery({ kwTopic: 'none,' + 'a'.repeat(16) }).topics, [null, 'a'.repeat(16)])
})

await test('topics are filtered and ordered in the browser, unknown figures come last', () => {
  const topic = (name: string, count: number, volume: number | null, score: number | null) =>
    Topic.parse({
      ...{ id: name.length.toString(16).padStart(16, '0'), name, count, volume, measured: count },
      difficulty: score === null ? null : 100 - score,
      opportunity: {
        ...{ score, status: score === null ? 'unmeasured' : score < 70 ? 'medium' : 'high' },
        next: score === null ? 'load_metrics' : score < 70 ? 'plan_content' : 'create_content',
        parts: { volume: score, ease: score, position: 100 },
      },
      examples: [name + ' kaufen'],
    })
  const all = [
    topic('Rosen', 4, 100, 50),
    topic('Hecke', 9, null, null),
    topic('Rasen mähen', 12, null, null),
    topic('Beet', 7, 900, 80),
  ]
  const names = (search: Search) => topicsShown(all, search).map(({ name }) => name)
  assert.deepEqual(names({}), ['Beet', 'Rosen', 'Rasen mähen', 'Hecke'])
  assert.deepEqual(names({ tcSort: 'opportunity' }), ['Rosen', 'Beet', 'Rasen mähen', 'Hecke'])
  assert.deepEqual(names({ tcSort: 'name' }), ['Beet', 'Hecke', 'Rasen mähen', 'Rosen'])
  assert.deepEqual(names({ tcText: 'kaufen ros' }), ['Rosen'])
  assert.deepEqual(names({ tcStep: 'load_metrics' }), ['Rasen mähen', 'Hecke'])
  // A topic without a figure lies in no range.
  assert.deepEqual(names({ tcVolume: '0-500' }), ['Rosen'])
  assert.deepEqual(names({ tcDifficulty: '-30' }), ['Beet'])
})

await test('AI rows name the models that ran or only named the search', () => {
  assert.deepEqual(
    aiModels([
      { source: 'autocomplete', seed: 'rosen' },
      { source: 'fanout_stated', provider: 'openrouter', model: 'google/gemini-3.8-flash' },
      { source: 'fanout', provider: 'openrouter', model: 'openai/gpt-6-luna' },
      { source: 'fanout_stated', provider: 'openrouter', model: 'openai/gpt-6-luna' },
      { source: 'fanout', provider: 'openrouter', model: 'google/gemini-3.8-flash' },
    ]),
    [
      { model: 'gemini-3.8-flash', origin: 'observed' },
      { model: 'gpt-6-luna', origin: 'observed' },
    ],
  )
  assert.deepEqual(aiModels([{ source: 'fanout_stated', model: 'gpt-6-luna' }]), [
    { model: 'gpt-6-luna', origin: 'stated' },
  ])
  assert.deepEqual(aiModels([{ source: 'related', seed: 'rosen' }]), [])
})

await test('one input, row or keyword uses the singular in both languages', () => {
  for (const locale of ['de', 'en'] as const) {
    const t = translator(locale)
    const labels = (count: number) =>
      (['kdSeedLength', 'kaRows', 'klAppliesTo'] as const).map((key) => t(key, { count }))
    const [input, rows, keywords] = labels(1)
    assert.match(input!, locale === 'de' ? /Eine Eingabe ist/ : /one entry/)
    assert.equal(rows, locale === 'de' ? '1 Zeile' : '1 row')
    assert.equal(keywords, locale === 'de' ? 'Gilt für 1 Keyword' : 'Applies to 1 keyword')
    assert.match(
      labels(2).join(' '),
      locale === 'de' ? /2 Eingaben sind.*2 Zeilen.*2 Keywords/ : /2 entries.*2 rows.*2 keywords/,
    )
  }
})
