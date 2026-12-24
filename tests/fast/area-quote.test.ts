import assert from 'node:assert/strict'
import { test } from 'node:test'
import { areaAmounts } from '../../apps/web/src/area-quote-data.ts'

const quote = {
  maximumRuns: 4,
  maximumCents: null,
  externalUsd: '0.0054',
  totalExternalUsd: '0.0216',
  availability: { budget: { maximumCents: 1 } },
}

await test('the own account sees exact dollars, a balance sees what it pays in euros', () => {
  // The reservation of one cent per run would look almost twice as expensive.
  assert.deepEqual(areaAmounts(quote, false, 'de'), {
    own: true,
    run: '0,0054 USD',
    total: '0,0216 USD',
  })
  assert.deepEqual(areaAmounts(quote, true, 'en'), { own: false, run: '€0.01', total: '€0.04' })
  const cloud = { maximumRuns: 4, maximumCents: 2, externalUsd: null, totalExternalUsd: null }
  assert.deepEqual(areaAmounts(cloud, false, 'en'), { own: false, run: '€0.02', total: '€0.08' })
  // Bought at Crawl Foundry without a price in euros. Dollars must not stand in for it.
  assert.equal(areaAmounts({ ...quote, availability: undefined }, true, 'de').run, null)
})
