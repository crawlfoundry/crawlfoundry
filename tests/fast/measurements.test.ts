import assert from 'node:assert/strict'
import { test } from 'node:test'
import { search, visits, period } from '../measurements.ts'
import {
  searchSummary,
  visitorSummary,
  daySeries,
  entries,
  totals,
  comparable,
  opportunity,
} from '../../apps/web/src/analytics-data.ts'
import { csvCell } from '../../apps/web/src/delimited.ts'

const domain = 'garten.example'
const report = search(domain)
const traffic = visits(domain)
await test('position is impression-weighted, CTR is recomputed, absent or overlapping data never produces false totals', () => {
  const rows = report.rows
  assert.deepEqual(totals(report), { clicks: 6, impressions: 150, ctr: 4, position: 8 })
  assert.equal(searchSummary([...rows, { clicks: 1, impressions: 5, position: null }]).position, null)
  assert.equal(searchSummary([{ clicks: 0, impressions: 0, position: null }]).ctr, null)
  assert.equal(opportunity(searchSummary(rows)), 'near')
  assert.equal(opportunity(searchSummary(rows.slice(1))), 'lowCtr')
  assert.deepEqual(totals({ ...report, dimension: 'appearance' }), {})
  assert.deepEqual(totals(traffic), { visits: 25, visitors: null, views: 36, bounce: 32, duration: 6.4 })
  assert.equal(visitorSummary(traffic.rows, 'page').visits, null)
  assert.equal(
    visitorSummary(
      traffic.rows.map((r) => ({ ...r, seconds: null })),
      'date',
    ).duration,
    null,
  )
  const dates = daySeries({ ...period, to: '2025-01-03' }, entries(traffic), 'visitors')
  assert.deepEqual(
    dates.map((r) => r.value),
    [10, 2, null],
  )
  const before = { ...report, period: { from: '2024-12-30', to: '2024-12-31' } }
  assert.ok(comparable(report, before))
  assert.equal(comparable(report, { ...before, searchType: 'image' }), false)
  assert.equal(comparable(report, { ...before, period: { ...before.period, to: period.from } }), false)
})
await test('spreadsheets never treat exported text as a formula', () => {
  assert.equal(csvCell(' =HYPERLINK("x")'), '"\' =HYPERLINK(""x"")"')
  assert.equal(csvCell(-12), '"-12"')
})
