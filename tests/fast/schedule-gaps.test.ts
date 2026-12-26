import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dayIn, upcomingRuns } from '@crawlfoundry/core/automation-schedule'

for (const [timezone, timeOfDay, date, expected] of [
  ['Asia/Beirut', '00:00', '2027-03-28', '2027-03-27T22:00:00Z'],
  ['Asia/Beirut', '00:15', '2027-03-28', '2027-03-27T22:00:00Z'],
  ['Africa/Cairo', '00:00', '2027-04-30', '2027-04-29T22:00:00Z'],
  ['Europe/Berlin', '02:30', '2027-03-28', '2027-03-28T01:00:00Z'],
  ['America/Santiago', '00:00', '2027-09-05', '2027-09-05T04:00:00Z'],
  ['Australia/Lord_Howe', '02:15', '2027-10-03', '2027-10-02T15:30:00Z'],
] as const) {
  await test(`${timezone} ${timeOfDay} runs daily in 2027 at the first valid minute`, () => {
    const rhythm = {
      frequency: 'daily' as const,
      timezone,
      timeOfDay,
      startDate: '2027-01-01',
      endDate: '2027-12-31',
    }
    const runs = upcomingRuns(rhythm, Date.UTC(2026, 11, 31), 366)
    assert.equal(runs.length, 365)
    for (const [i, run] of runs.entries()) {
      const day = new Date(Date.UTC(2027, 0, i + 1)).toISOString().slice(0, 10)
      assert.equal(dayIn(timezone, run), day)
      if (i > 0) assert.ok(run > runs[i - 1]!)
      if (day === date) assert.equal(run, Date.parse(expected))
    }
  })
}
