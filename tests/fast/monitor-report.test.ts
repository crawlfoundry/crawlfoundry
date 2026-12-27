import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  deliveredWindow,
  change,
  comparison,
  days,
  searchEntry,
  sortEntries,
} from '../../apps/web/src/monitor-report-data.ts'
import { googleFixture, trafficFixture } from '../analytics-fixture.ts'

await test('Google labels both windows only up to the last delivered day', () => {
  for (const series of [googleFixture.current, googleFixture.previous]) {
    assert.ok(series)
    const availableTo = series.period.from
    assert.deepEqual(deliveredWindow({ ...series, availableTo }), { from: availableTo, to: availableTo })
    assert.deepEqual(deliveredWindow(series), series.period)
  }
})

await test('monitoring distinguishes unavailable, zero, percent, percentage points and places gained', () => {
  assert.equal(change('clicks', 2, null), null)
  assert.equal(change('clicks', null, 2), null)
  assert.equal(change('visitors', 2, 0), null)
  assert.equal(change('visits', 0, 0), 0)
  assert.equal(change('impressions', 0, 1), -100)
  assert.equal(change('views', 6, 4), 50)
  assert.equal(change('ctr', 3, 2), 1)
  assert.equal(change('bounce', 20, 33), -13)
  assert.equal(change('duration', 17, 0), 17)
  assert.equal(change('position', 3, 9), 6)
  assert.equal(change('position', 9, 3), -6)
})

await test('calendar gaps preserve dates and a differently sized or overlapping comparison is rejected', () => {
  const values = { clicks: 0, impressions: 0, position: null }
  const sparse = {
    values,
    period: { from: '2024-02-28', to: '2024-03-01' },
    days: [
      { ...values, date: '2024-02-28' },
      { ...values, date: '2024-03-01', impressions: 4, position: 1 },
    ],
  }
  const clipped = { ...sparse, availableFrom: '2024-02-29' }
  assert.deepEqual(
    days(clipped).map((r) => [r.date, r.values?.clicks]),
    [
      ['2024-02-29', undefined],
      ['2024-03-01', 0],
    ],
  )
  assert.deepEqual(
    days({ ...sparse, availableFrom: '2024-03-01' }).map((r) => r.values?.clicks),
    [0],
  )
  const series = days(sparse)
  assert.deepEqual(
    series.map((day) => day.date),
    ['2024-02-28', '2024-02-29', '2024-03-01'],
  )
  assert.deepEqual(
    series.map((day) => day.values?.clicks),
    [0, undefined, 0],
  )
  assert.deepEqual(
    series.map((day) => day.values?.ctr),
    [null, undefined, 0],
  )
  assert.equal(comparison({ ...googleFixture, current: sparse, previous: null }), null)
  assert.equal(comparison({ ...googleFixture, current: sparse, previous: sparse }), null)
  assert.equal(
    comparison({
      ...googleFixture,
      current: sparse,
      previous: { ...sparse, period: { from: '2024-02-23', to: '2024-02-25' } },
    })?.period.to,
    '2024-02-25',
  )
  assert.equal(
    comparison({
      ...googleFixture,
      current: sparse,
      previous: { ...sparse, period: { from: '2024-02-26', to: '2024-02-27' } },
    }),
    null,
  )
})

await test('search sort orders all rows before paging and keeps unknown movement below real zeros', () => {
  const rows = Array.from({ length: 12 }, (_, i) =>
    searchEntry({
      name: 'term ' + i,
      clicks: i,
      impressions: 100,
      position: i === 0 ? null : i,
      previous: i === 0 ? null : { clicks: 4, impressions: 100, position: 4 },
    }),
  )
  const sort = (column: string, descending: boolean) => sortEntries(rows, { column, descending }, 'de')
  assert.equal(sort('clicks', true)[0]?.name, 'term 11')
  assert.equal(sort('name', false)[2]?.name, 'term 2')
  assert.equal(sort('clicksChange', false).at(-1)?.name, 'term 0')
  assert.equal(sort('positionChange', true).at(-1)?.name, 'term 0')
  assert.equal(sort('positionChange', true)[0]?.name, 'term 1')
  assert.equal(rows[4]?.positionChange, 0)
  assert.equal(rows[0]?.name, 'term 0')
})

await test('the report fixtures add their daily series up to the totals', () => {
  assert.equal(
    googleFixture.current.days.reduce((n, r) => n + r.clicks, 0),
    googleFixture.current.values.clicks,
  )
  assert.equal(
    trafficFixture.current.days.reduce((n, r) => n + (r.views ?? 0), 0),
    trafficFixture.current.values.views,
  )
})
