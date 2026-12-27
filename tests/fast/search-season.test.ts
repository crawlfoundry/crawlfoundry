import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Trend } from '@crawlfoundry/contracts/evaluations'
import { collectPages } from '../../apps/web/src/collect-pages.ts'
import { trendArea } from '../../apps/web/src/export-trends.ts'
import { translator } from '../../apps/web/src/messages.ts'
import { adviceOf, asOfText, trendAverage } from '../../apps/web/src/search-trends-data.ts'
import { nextSeason, seasonOf, seasonPlan, yearsOf } from '../../packages/core/src/search-season.ts'

// The season behind monthly searches.
const course = (first: number, count: number, volume: (month: number, year: number) => number) =>
  Array.from({ length: count }, (_, n) => {
    const index = first * 12 + n
    const [year, month] = [Math.floor(index / 12), (index % 12) + 1]
    return { month: `${year}-${String(month).padStart(2, '0')}`, volume: volume(month, year) }
  })
const summer = (month: number) => ({ 5: 300, 6: 400, 7: 300 })[month] ?? 50

await test('a summer is found in every year, whatever month the course ends in', () => {
  for (const count of [36, 40, 47]) {
    const found = seasonOf(course(2021, count, summer))
    assert.partialDeepStrictEqual(found, { season: 'strong', starts: 5, peak: 6, ends: 7 })
    assert.deepEqual(found.strong, [6, 5, 7])
    assert.equal(found.index.length, 12)
    assert.equal(found.average, Math.round((9 * 50 + 1000) / 12))
    assert.equal(found.yearChange, 0)
  }
})
await test('a season can lie across the turn of the year', () => {
  const winter = (month: number) => ([11, 12, 1, 2].includes(month) ? 200 + (month === 12 ? 50 : 0) : 80)
  const found = seasonOf(course(2022, 36, winter))
  assert.partialDeepStrictEqual(found, { starts: 11, peak: 12, ends: 2 })
  assert.deepEqual(nextSeason(found, '2026-06'), {
    ...{ prepareFrom: '2026-08', onlineBy: '2026-10', startsIn: '2026-11', peaksIn: '2026-12' },
  })
  // While it lasts, the next one begins a year later.
  assert.equal(nextSeason(found, '2026-12')?.startsIn, '2027-11')
  assert.equal(nextSeason(found, '2026-11')?.startsIn, '2026-11')
})
await test('the next twelve months say when to prepare and when the season runs', () => {
  const winter = { starts: 11, ends: 2 }
  assert.deepEqual(seasonPlan(winter, '2026-07'), [
    { kind: 'prepare', from: '2026-08', to: '2026-10' },
    { kind: 'season', from: '2026-11', to: '2027-02' },
  ])
  // In the middle of a season the rest of it comes first and the next one at the end.
  assert.deepEqual(seasonPlan(winter, '2026-12'), [
    { kind: 'season', from: '2026-12', to: '2027-02' },
    { kind: 'prepare', from: '2027-08', to: '2027-10' },
    { kind: 'season', from: '2027-11', to: '2027-11' },
  ])
  assert.deepEqual(seasonPlan({ starts: null, ends: null }, '2026-12'), [])
})
await test('one odd event makes no season', () => {
  const odd = course(2022, 36, (month, year) => (year === 2023 && month === 4 ? 5000 : 100))
  assert.partialDeepStrictEqual(seasonOf(odd), { season: 'none', strong: [], starts: null })
})
await test('less than two whole years say nothing about a season', () => {
  const short = seasonOf(course(2025, 20, summer))
  assert.deepEqual([short.season, short.index, short.yearChange], ['unknown', [], null])
  assert.ok(short.average)
  assert.deepEqual([seasonOf([]).season, seasonOf([]).average], ['unknown', null])
  assert.equal(seasonOf(course(2022, 36, () => 0)).season, 'unknown')
  // A gap ends the course. What lies before it does not count.
  const gap = course(2021, 48, summer).filter(({ month }) => month !== '2023-08')
  assert.equal(seasonOf(gap).season, 'unknown')
})
await test('an always busy phrase has no beginning and no end', () => {
  assert.equal(seasonOf(course(2022, 36, () => 100)).season, 'none')
  assert.equal(nextSeason(seasonOf(course(2022, 36, () => 100)), '2026-01'), null)
})
await test('years name their strongest month, and an average only when they are whole', () => {
  assert.deepEqual(yearsOf(course(2024, 14, summer)), [
    { year: 2024, months: 12, average: 121, peakMonth: 6 },
    { year: 2025, months: 2, average: null, peakMonth: 1 },
  ])
})

await test('a gap cannot pull a thirteenth month into the average', () => {
  const months = course(2023, 13, (m, y) => (y === 2023 && m === 1 ? 900 : 10))
  assert.equal(seasonOf(months.filter(({ month }) => month !== '2023-08')).average, 10)
})

const t = translator('de')
const empty = Trend.parse({
  id: '00000000-0000-4000-8000-000000000001',
  phrase: 'leer',
  market: 'DE',
  language: 'de',
  at: Date.UTC(2026, 8, 1),
  average: null,
  yearChange: null,
  season: 'unknown',
  strong: [],
  advice: null,
  soon: false,
  prepareFrom: null,
  onlineBy: null,
  startsIn: null,
  peaksIn: null,
  plan: [],
  index: [],
  keywordId: null,
})

await test('the trend chart keeps measured zero and omits unmeasured phrases', () => {
  const area = trendArea({ t, locale: 'de' })
  assert.deepEqual(area.content([empty], 10).charts, [])
  const zero = { ...empty, phrase: 'null', average: 0 }
  assert.deepEqual(area.content([zero, empty], 10).charts[0]?.items, [{ label: 'null', value: 0 }])
})
await test('the trend export restarts on a changed measurement or total', async () => {
  for (const change of [{ stamp: 'new' }, { total: 3 }]) {
    const pages: number[] = []
    const result = await collectPages(
      (page) => {
        pages.push(page)
        return Promise.resolve({
          total: 2,
          stamp: 'old',
          rows: [String(page)],
          ...(pages.length === 2 && change),
        })
      },
      (row) => row,
    )
    assert.deepEqual(pages, [1, 2, 1, 2])
    assert.deepEqual(result, ['1', '2'])
  }
})
await test('a short average and the reason for an unknown season are explicit', () => {
  const row = { ...empty, average: 0, averageMonths: 3, monthCount: 24 }
  assert.equal(trendAverage(row, t, 'de'), '0 (3 Monate)')
  assert.match(adviceOf(row, t, 'de').note, /volle Jahre mit Suchen/)
  assert.match(adviceOf({ ...row, seasonGap: true }, t, 'de').note, /Monate fehlen/)
  assert.equal(adviceOf(empty, t, 'de').note, 'keine Monatswerte erhalten')
})
await test('the date range covers earlier purchases and older final months', () => {
  const text = asOfText(
    {
      measuredAt: Date.UTC(2026, 8, 1),
      oldestAt: Date.UTC(2025, 6, 3),
      through: '2026-08',
      oldestThrough: '2025-06',
      places: [],
    },
    t,
    'de',
  )
  assert.match(text, /Juni 2025.*August 2026/)
  assert.match(text, /2025.*2026.*2025.*2026/)
})
