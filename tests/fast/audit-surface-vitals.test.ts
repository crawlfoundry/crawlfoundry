import assert from 'node:assert/strict'
import { test } from 'node:test'
import { displayVital, vitalRating } from '../../apps/web/src/audit-vitals.ts'
await test('field metrics keep their units and inclusive thresholds and distinguish missing measurements from zero', () => {
  const empty = { count: 20, cls: null, lcp: null, inp: null }
  for (const [metric, good, poor] of [
    ['lcp', 2500, 4000],
    ['inp', 200, 500],
    ['cls', 0.1, 0.25],
    ['fcp', 1800, 3000],
    ['ttfb', 800, 1800],
  ] as const) {
    assert.equal(vitalRating(empty, metric), null)
    assert.equal(vitalRating({ ...empty, count: 0, [metric]: 0 }, metric), null)
    assert.equal(vitalRating({ ...empty, [metric]: 0 }, metric), 'good')
    assert.equal(vitalRating({ ...empty, [metric]: good }, metric), 'good')
    assert.equal(vitalRating({ ...empty, [metric]: good + 0.01 }, metric), 'medium')
    assert.equal(vitalRating({ ...empty, [metric]: poor }, metric), 'medium')
    assert.equal(vitalRating({ ...empty, [metric]: poor + 0.01 }, metric), 'poor')
  }
  const known = { count: null, daily: null, devices: null }
  const details = { lcp: known, inp: known, cls: { ...known, count: 0 }, fcp: known, ttfb: known }
  const metrics = { ...empty, count: null, lcp: 1250, cls: 0, details }
  assert.equal(vitalRating(metrics, 'lcp'), 'good')
  assert.equal(vitalRating(metrics, 'cls'), null)
  assert.equal(vitalRating({ ...metrics, details: { ...details, cls: known } }, 'cls'), 'good')
  assert.equal(displayVital('cls', 0, 'en'), '0')
  assert.equal(displayVital('cls', 0.00001, 'de'), '< 0,0001')
  assert.equal(displayVital('cls', 0.00009, 'en'), '< 0.0001')
  assert.equal(displayVital('cls', 0.0001, 'en'), '0.0001')
  assert.equal(displayVital('lcp', 1320, 'de'), '1,32 s')
  assert.equal(displayVital('inp', 115, 'en'), '115 ms')
  assert.equal(displayVital('fcp', 1520, 'de'), '1,52 s')
  assert.equal(displayVital('ttfb', 725, 'en'), '725 ms')
})
