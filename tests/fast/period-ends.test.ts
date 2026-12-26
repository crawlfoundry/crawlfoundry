import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Period } from '@crawlfoundry/contracts/agent/common'
import { Window } from '@crawlfoundry/contracts/analytics'
import { measuredCalendar, split } from '@crawlfoundry/contracts/measured-calendar'
import { intervals, ReportPeriod } from '@crawlfoundry/contracts/periods'
import { brake } from '../endless.ts'

// The last day a date field can hold. The day after it is written "+010000-01-01", which sorts
// before every other day.
const last = '9999-12-31'
const steps = ['day', 'week', 'month'] as const

await test('the parts of a period end, also on the last day of the calendar', (t) => {
  brake(t)
  for (const interval of steps)
    for (const parts of [intervals, split]) {
      const all = parts({ from: '9999-12-20', to: last }, interval)
      assert.equal(all[0]?.from, '9999-12-20')
      assert.equal(all.at(-1)?.to, last)
      assert.ok(all.every(({ from, to }) => from <= to))
      assert.deepEqual(parts({ from: last, to: last }, interval), [{ from: last, to: last }])
    }
  assert.equal(intervals({ from: '9999-12-20', to: last }, 'day').length, 12)
})

await test('stored days end, also on the last day of the calendar', (t) => {
  brake(t)
  const period = { from: '9999-12-30', to: last }
  const read = measuredCalendar(
    [
      {
        current: { period, delivered: period, values: { visits: 3 }, days: [{ date: last, visits: 3 }] },
        previous: null,
      },
    ] as never,
    { whole: (row: unknown) => row, sum: () => null } as never,
  )
  assert.ok(read)
})

await test('a period may not reach into another century', () => {
  assert.ok(Window.safeParse({ from: '2099-12-01', to: '2099-12-31' }).success)
  for (const schema of [Window, ReportPeriod])
    for (const to of ['2100-01-01', last])
      assert.equal(schema.safeParse({ from: '2099-12-31', to }).success, false)
  // Answers state days of saved data and are not narrowed.
  assert.ok(Period.safeParse({ from: '2026-01-01', to: '2026-01-02' }).success)
})
