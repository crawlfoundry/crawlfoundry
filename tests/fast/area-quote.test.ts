import assert from 'node:assert/strict'
import { test } from 'node:test'
import { areaAmounts, viaConnect } from '../../apps/web/src/area-quote-data.ts'

await test('local checks through Connect charge per executed lookup', () => {
  assert.equal(viaConnect('selfhost', true), true)
  assert.equal(viaConnect('connect', false), true)
  assert.equal(viaConnect('cloud', false), false)
  assert.equal(viaConnect('selfhost', false), false)
})

const quote = {
  maximumRuns: 4,
  maximumCents: null,
  externalUsd: '0.0054',
  totalExternalUsd: '0.0216',
  availability: { budget: { maximumCents: 1 } },
}

await test('the own account sees euros with the exact dollars apart, a balance only euros', () => {
  assert.deepEqual(areaAmounts(quote, false, 'de'), {
    own: true,
    run: '0,01\u00a0€',
    total: '0,04\u00a0€',
    totalUsd: '0.0216',
  })
  // Without a rate the dollars stay, never below what can be charged.
  assert.partialDeepStrictEqual(areaAmounts({ ...quote, availability: undefined }, false, 'de'), {
    run: '0,01 USD',
    total: '0,03 USD',
  })
  assert.partialDeepStrictEqual(
    areaAmounts({ ...quote, availability: undefined }, false, 'en', 4, '0.95'),
    { run: 'less than €0.01', total: '€0.03', totalUsd: '0.0216' },
  )
  assert.partialDeepStrictEqual(areaAmounts(quote, false, 'en', 4, '0.5'), {
    run: '€0.01',
    total: '€0.04',
  })
  assert.deepEqual(areaAmounts(quote, true, 'en'), {
    own: false,
    run: '€0.01',
    total: '€0.04',
    totalUsd: null,
  })
  const cloud = { maximumRuns: 4, maximumCents: 2, externalUsd: null, totalExternalUsd: null }
  assert.deepEqual(areaAmounts(cloud, false, 'en'), {
    own: false,
    run: '€0.02',
    total: '€0.08',
    totalUsd: null,
  })
  // Bought at Crawl Foundry without a price in euros. Dollars must not stand in for it.
  assert.equal(areaAmounts({ ...quote, availability: undefined }, true, 'de').run, null)
})

await test('the remaining dates set the shown price without changing the offer', () => {
  assert.equal(areaAmounts(quote, false, 'en', 2).total, '€0.02')
  assert.equal(areaAmounts(quote, false, 'en', 2).totalUsd, '0.0108')
  assert.equal(areaAmounts(quote, true, 'en', 2).total, '€0.02')
  assert.equal(quote.totalExternalUsd, '0.0216')
})
