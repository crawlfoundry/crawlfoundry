import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vitals, type VitalDetail } from '@crawlfoundry/contracts/monitoring'
import {
  coreMetrics,
  visitorScore,
  vitalReading,
  vitalDays,
  vitalDevicesFor,
} from '../../apps/web/src/visitor-vitals-data.ts'
import { rateVital, vitalLimits } from '../../apps/web/src/audit-vitals.ts'

const detail: VitalDetail = {
  count: 18,
  daily: [
    { date: '2026-03-01', p75: 2400 },
    { date: '2026-02-26', p75: 0 },
    { date: '2026-02-28', p75: 1100 },
    { date: '2026-03-02', p75: 7000 },
  ],
  devices: [
    { device: 'mobile', p75: 2400, count: 4 },
    { device: 'desktop', p75: 1100, count: 10 },
  ],
}
const period = { from: '2026-02-26', to: '2026-03-01' }
const legacy = Vitals.parse({ count: 18, lcp: 1320, inp: 115, cls: 0 })
const unavailable = { count: null, daily: null, devices: null }

await test('visitor scores preserve the original anchors and rate the unrounded measurement', () => {
  for (const metric of coreMetrics) {
    const [good, poor] = vitalLimits[metric]
    assert.equal(visitorScore(metric, 0), 100)
    assert.equal(visitorScore(metric, good), 75)
    assert.equal(visitorScore(metric, poor), 50)
    assert.equal(visitorScore(metric, poor + 2 * (poor - good)), 0)
    assert.equal(visitorScore(metric, poor * 12), 0)
    assert.equal(rateVital(metric, good), 'good')
    assert.equal(rateVital(metric, good + 0.0001), 'medium')
    assert.equal(rateVital(metric, poor), 'medium')
    assert.equal(rateVital(metric, poor + 0.0001), 'poor')
  }
  assert.equal(visitorScore('lcp', 1320), 87)
  assert.equal(visitorScore('cls', 0.02), 95)
  assert.equal(rateVital('fcp', 1800), 'good')
  assert.equal(rateVital('ttfb', 1801), 'poor')
})

await test('old maximum counts stay separate from measured, absent and unknown per-metric counts', () => {
  assert.deepEqual(vitalReading(legacy, 'lcp'), { p75: 1320, count: null })
  assert.deepEqual(vitalReading(legacy, 'cls'), { p75: 0, count: null })
  assert.deepEqual(vitalReading(legacy, 'ttfb'), { p75: null, count: null })
  const data = Vitals.parse({
    ...legacy,
    fcp: 0,
    ttfb: null,
    details: {
      lcp: detail,
      inp: { ...detail, count: null },
      cls: { ...detail, count: 3 },
      fcp: { count: 0, daily: [], devices: [] },
      ttfb: unavailable,
    },
  })
  assert.deepEqual(vitalReading(data, 'lcp'), { p75: 1320, count: 18 })
  assert.deepEqual(vitalReading(data, 'inp'), { p75: 115, count: null })
  assert.deepEqual(vitalReading(data, 'cls'), { p75: 0, count: 3 })
  assert.deepEqual(vitalReading(data, 'fcp'), { p75: null, count: 0 })
  assert.deepEqual(vitalReading(data, 'ttfb'), { p75: null, count: null })
  assert.deepEqual(vitalReading({ ...data, lcp: null }, 'lcp'), { p75: null, count: 18 })
})

await test('a missing daily series is not empty and UTC gaps never inherit summary, adjacent or duplicate values', () => {
  assert.equal(vitalDays(period, unavailable), null)
  assert.deepEqual(vitalDays(period, detail), [
    { date: '2026-02-26', value: 0 },
    { date: '2026-02-27', value: null },
    { date: '2026-02-28', value: 1100 },
    { date: '2026-03-01', value: 2400 },
  ])
  const duplicated = { ...detail, daily: [...(detail.daily ?? []), { date: '2026-02-28', p75: 10 }] }
  assert.equal(vitalDays(period, duplicated)?.[2]?.value, null)
  assert.equal(
    vitalDays(period, { ...detail, count: 0 })?.every((day) => day.value === null),
    true,
  )
  assert.equal(vitalDays(period, { ...detail, daily: [] })?.length, 4)
})

await test('device groups carry their own counts and do not invent a residual group', () => {
  assert.deepEqual(
    vitalDevicesFor(detail)?.map((r) => [r.device, r.count]),
    [
      ['desktop', 10],
      ['mobile', 4],
    ],
  )
  assert.equal(vitalDevicesFor(unavailable), null)
  assert.deepEqual(vitalDevicesFor({ ...detail, devices: [] }), [])
  assert.equal(
    vitalDevicesFor({
      ...detail,
      devices: [...(detail.devices ?? []), { device: 'mobile', p75: 999, count: 1 }],
    }),
    null,
  )
})
