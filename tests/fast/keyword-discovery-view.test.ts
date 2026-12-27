import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CandidateQuery } from '@crawlfoundry/contracts/keyword-discovery'
import { aiModels } from '@crawlfoundry/contracts/research'
import {
  candidateQuery,
  clearFilters,
  filtered,
  onlyQuick,
  quickOf,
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
    page: undefined,
  })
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
