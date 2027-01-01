// Calculations that the page and the services share. The numbers are those the page showed
// before they moved here.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { monthChange, slotOf, summaryOf, thinned } from '@crawlfoundry/contracts/keyword-insights'
import { nextOffset, sortBy, sorted } from '@crawlfoundry/contracts/keyword-answer'
import {
  aiModels,
  difficultyBand,
  orderTopics,
  readSeeds,
  regionOptions,
  relatedTo,
  startQueries,
  subqueries,
  trendChange,
} from '@crawlfoundry/contracts/research'
import { candidateFilter } from '../../packages/core/src/keyword-discovery-enrich.ts'
import * as page from '../../apps/web/src/keyword-library-data.ts'
import * as shared from '@crawlfoundry/contracts/keyword-insights'

await test('the page uses the shared calculations and keeps none of its own', () => {
  assert.equal(page.estimateClicks, shared.estimateClicks)
  assert.equal(page.expectedClicks, shared.expectedClicks)
  assert.equal(page.monthChange, shared.monthChange)
  assert.equal(shared.estimateClicks(1000, 1), 276)
  assert.equal(shared.estimateClicks(null, 1), null)
  assert.equal(shared.estimateClicks(1000, 11), null)
})

await test('positive filters must retain a search key', () => {
  for (const filter of [{ exact: '%' }, { starts: '~' }, { include: ['Rosen', '%'] }])
    assert.throws(() => candidateFilter(filter), { code: 'invalid_request' })
  assert.equal(candidateFilter({}).starts, undefined)
  assert.deepEqual(candidateFilter({ include: ['50 %', 'Öl'] }).include, ['50', 'oel'])
})

await test('seeds, countries, bands and changes', () => {
  const terms = Array.from({ length: 21 }, (_, i) => 'Rose ' + i)
  assert.deepEqual(readSeeds([...terms, 'ROSE 0'].join(',')), terms)
  assert.deepEqual(readSeeds(' Rosen,  rosen ;Rosen  schneiden\n\nTulpen '), [
    'Rosen',
    'Rosen schneiden',
    'Tulpen',
  ])
  assert.deepEqual(regionOptions(['DE', 'US', 'FR']), [
    { market: 'DE', language: 'de' },
    { market: 'DE', language: 'en' },
    { market: 'US', language: 'en' },
    { market: 'FR', language: 'fr' },
    { market: 'FR', language: 'en' },
  ])
  assert.deepEqual([0, 29, 30, 59, 60].map(difficultyBand), ['easy', 'easy', 'medium', 'medium', 'hard'])
  const months = Array.from({ length: 14 }, (_, i) => ({
    month: new Date(Date.UTC(2024, i, 1)).toISOString().slice(0, 10),
    volume: i === 1 ? 200 : i === 13 ? 300 : 90,
  }))
  assert.equal(trendChange(months), 50)
  assert.equal(trendChange(months.slice(1)), 50)
  assert.equal(trendChange(months.slice(2)), 233)
  assert.equal(trendChange(months.slice(3)), null)
  assert.equal(trendChange(months.slice(0, 1)), null)
  assert.equal(trendChange(months.toSpliced(1, 2)), null)
  assert.equal(trendChange(months.with(1, { ...months[1]!, volume: 0 })), null)
  assert.equal(
    monthChange([
      { month: '2026-10-01', volume: 100 },
      { month: '2026-11-01', volume: 150 },
    ]),
    50,
  )
})

await test('topics, starting queries and related keywords keep their order', () => {
  const topic = (name: string, count: number, volume: number | null) =>
    ({ name, count, volume, difficulty: null, opportunity: { score: count } }) as never
  const topics = [topic('b', 2, null), topic('a', 9, 10), topic('c', 5, 70)]
  const names = (sort?: Parameters<typeof orderTopics>[1]) =>
    orderTopics(topics, sort).map((row) => row.name)
  assert.deepEqual(names(), ['a', 'c', 'b'])
  assert.deepEqual(names('-volume'), ['c', 'a', 'b'])
  assert.deepEqual(names('volume'), ['a', 'c', 'b'])
  assert.deepEqual(names('name'), ['a', 'b', 'c'])

  const query = (phrase: string, clicks: number, impressions: number) => ({
    phrase,
    clicks,
    impressions,
    position: 9,
    page: null,
  })
  assert.deepEqual(
    startQueries({
      top: [query('x', 5, 10), query('y', 1, 10)],
      near: [query('x', 5, 10), query('z', 1, 90)],
    }).map((row) => row.phrase),
    ['x', 'z', 'y'],
  )
  const row = (key: string) => ({ key }) as never
  const near = relatedTo({ related: [row('1'), row('2')], questions: [row('2'), row('3')] }, 5)
  assert.deepEqual(near.questions, [{ key: '3' }])
  assert.deepEqual(relatedTo(undefined, 5), { related: [], questions: [] })
})

await test('AI models: what ran a search wins over what only named it', () => {
  const origin = (source: string, model?: string) => ({ source, model }) as never
  assert.deepEqual(
    aiModels([
      origin('fanout_stated', 'openai/gpt-6'),
      origin('fanout', 'openai/gpt-6'),
      origin('fanout_stated', 'google/gemini'),
      origin('autocomplete'),
    ]),
    [
      { model: 'gpt-6', origin: 'observed' },
      { model: 'gemini', origin: 'stated' },
    ],
  )
  const seen = (model: number, prompt: number) => ({ model, prompt })
  const rows = subqueries({
    models: [{ model: 'openai/gpt-6' }, { model: 'google/gemini' }],
    prompts: ['p', 'q'],
    queries: [
      { key: 'k1', query: 'einmal', origin: 'stated', volume: 5, seen: [seen(1, 0)] },
      { key: 'k2', query: 'oft', origin: 'observed', volume: null, seen: [seen(0, 0), seen(1, 1)] },
    ],
  } as never)
  assert.deepEqual(
    rows.map((row) => [row.query, row.models, row.seen]),
    [
      ['oft', ['gpt-6', 'gemini'], 2],
      ['einmal', ['gemini'], 1],
    ],
  )
})

await test('a long history keeps its best and worst days and one value per week or month', () => {
  const at = (day: string) => Date.parse(day + 'T06:00:00Z')
  // Monday and Sunday of one week, then the next Monday.
  assert.equal(slotOf(at('2026-12-21'), 'week'), slotOf(at('2026-12-27'), 'week'))
  assert.notEqual(slotOf(at('2026-12-27'), 'week'), slotOf(at('2026-12-28'), 'week'))
  assert.equal(slotOf(at('2026-12-01'), 'month'), slotOf(at('2026-12-31'), 'month'))
  const points = ['2026-12-01', '2026-12-09', '2026-12-31'].map((day) => ({
    at: at(day),
    position: 4,
    url: null,
    depth: 10,
    source: 'manual' as const,
  }))
  assert.deepEqual(
    thinned(points, 'month').map((point) => point.at),
    [at('2026-12-31')],
  )
  assert.equal(summaryOf([]), null)
})

await test('sorting and paging of every answer', () => {
  const Sort = sortBy('volume', 'name')
  assert.deepEqual(Sort.options, ['volume', '-volume', 'name', '-name'])
  assert.deepEqual(sorted('-volume'), { by: 'volume', desc: true })
  assert.deepEqual(sorted('name'), { by: 'name', desc: false })
  assert.deepEqual(
    [nextOffset(0, 10, 25), nextOffset(20, 5, 25), nextOffset(30, 0, 25)],
    [10, null, null],
  )
})
