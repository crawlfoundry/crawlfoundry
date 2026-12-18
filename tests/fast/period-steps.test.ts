import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pageSearch, periodKind, periodStart, periodStep } from '../../apps/web/src/period.ts'

const day = 86400000
const now = Date.parse('2026-12-18T10:30:00Z')
const days = (zeit: Parameters<typeof periodStart>[0]) =>
  (Date.parse('2026-12-19T00:00:00Z') - periodStart(zeit, now)) / day

await test('four and twelve weeks count 28 and 84 days, the stored steps keep calendar months', () => {
  assert.equal(days('7'), 7)
  assert.equal(days('28'), 28)
  assert.equal(days('84'), 84)
  // One and three calendar months back from 19 December: 30 and 91 days.
  assert.equal(days('30'), 30)
  assert.equal(days('90'), 91)
})

await test('every page reads an address in its own steps and always marks one', () => {
  assert.equal(periodKind('/domains', {}), 'days')
  assert.equal(periodKind('/gebiet', {}), 'days')
  assert.equal(periodKind('/backlinks', {}), 'days')
  // This tab reads stored Search Console reports.
  assert.equal(periodKind('/backlinks', { ansicht: 'seiten' }), 'months')
  for (const path of ['/dashboard', '/uebersicht', '/domain', '/content', '/berichte'] as const)
    assert.equal(periodKind(path, {}), 'months', path)
  const steps = (kind: 'days' | 'months') =>
    (['7', '28', '30', '60', '84', '90', '180', '365', '480', 'all'] as const).map((zeit) =>
      periodStep(kind, zeit),
    )
  assert.deepEqual(steps('days'), ['7', '28', '28', '84', '84', '84', '180', '365', '480', '28'])
  assert.deepEqual(steps('months'), ['7', '30', '30', '90', '90', '90', '180', '365', '480', '30'])
  // Fixed-day pages always have a period. Stored reports keep "nothing chosen".
  assert.equal(periodStep('days', undefined), '28')
  assert.equal(periodStep('months', undefined), undefined)
  const chosen = { zeit: '90', term: 'shop.example' } as const
  assert.deepEqual(pageSearch('/domains', chosen), { zeit: '84', term: 'shop.example' })
  assert.equal(pageSearch('/domain', chosen), chosen)
})
