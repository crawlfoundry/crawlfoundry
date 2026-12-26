// Days and months are counted in the zone their data counts in, whatever UTC says.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { automationSchedule } from '@crawlfoundry/core'
import { thisMonth } from '../../apps/server/src/capabilities/automation.ts'

await test('the month of the schedule limits changes at midnight in their zone', () => {
  assert.equal(thisMonth(Date.parse('2026-12-31T22:59:59Z')), '2026-12')
  assert.equal(thisMonth(Date.parse('2026-12-31T23:00:00Z')), '2027-01')
  assert.equal(thisMonth(Date.parse('2026-07-31T22:00:00Z')), '2026-08')
})

await test('a day belongs to its zone on both sides of UTC', () => {
  const noon = Date.parse('2026-12-31T10:30:00Z')
  assert.equal(automationSchedule.dayIn('Pacific/Kiritimati', noon), '2027-01-01')
  assert.equal(automationSchedule.dayIn('UTC', noon), '2026-12-31')
  assert.equal(automationSchedule.dayIn('Pacific/Pago_Pago', noon), '2026-12-30')
})
