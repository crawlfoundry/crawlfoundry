import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PeriodSeries, reportSpans } from '@crawlfoundry/contracts/monitoring'
import { boundPeriod } from '../../packages/core/src/sources.ts'
import { periodStart } from '../../apps/web/src/period.ts'

await test('saved snapshots use an inclusive UTC date window across the new year', () => {
  const now = Date.parse('2026-01-03T23:59:59Z')
  assert.equal(periodStart('7', now), Date.parse('2025-12-28T00:00:00Z'))
  assert.equal(periodStart('all', now), 0)
  assert.equal(periodStart(undefined, now), 0)
})

await test('the seven display ranges use calendar boundaries and include the source cutoff day', () => {
  const end = Date.parse('2026-04-30T23:59:59Z')
  assert.deepEqual(
    reportSpans.map((span) => new Date(periodStart(`${span}`, end)).toISOString().slice(0, 10)),
    ['2026-04-24', '2026-04-01', '2026-03-01', '2026-02-01', '2025-11-01', '2025-05-01', '2025-01-01'],
  )
  assert.equal(periodStart('30', Date.parse('2024-02-29')), Date.parse('2024-02-01'))
  assert.equal(periodStart('30', Date.parse('2026-03-31')), Date.parse('2026-03-01'))
  assert.equal(periodStart('60', Date.parse('2026-03-31')), Date.parse('2026-02-01'))
})

await test('a large window preserves daily totals and marks only clipped Google lists', () => {
  const values = { clicks: 2, impressions: 4, position: 1 }
  const current = {
    period: { from: '2026-01-01', to: '2026-01-07' },
    days: [{ date: '2026-01-07', ...values }],
    values,
  }
  const pair = {
    name: 'Ö'.repeat(800),
    page: 'https://garten.example/' + 'x'.repeat(890),
    ...values,
    previous: values,
  }
  const entry = { name: 'garden', ...values, previous: null }
  const report = boundPeriod(
    PeriodSeries.parse({
      kind: 'search',
      current,
      previous: null,
      breakdown: {
        groups: { query: [entry] },
        partial: true,
        queryPages: Array.from({ length: 300 }, () => pair),
      },
    }),
  )
  assert.ok(report.kind === 'search' && report.breakdown?.queryPages?.length)
  assert.ok(Buffer.byteLength(JSON.stringify(report)) <= 384 * 1024)
  assert.deepEqual(report.current, current)
  assert.deepEqual(report.breakdown.groups.query, [entry])
  assert.deepEqual(report.breakdown.limited, ['queryPage'])
  assert.deepEqual(PeriodSeries.parse(report), report)
  const legacy = { kind: 'search', current, previous: null }
  assert.deepEqual(PeriodSeries.parse(legacy), legacy)
})
