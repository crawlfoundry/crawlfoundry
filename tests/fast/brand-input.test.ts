import assert from 'node:assert/strict'
import { test } from 'node:test'
import { brandOfDomain, ownSites, readBrandInput } from '../../apps/web/src/brand-input.ts'

const sites = [
  { domain: 'www.gartenwerk.example', displayName: 'Gartenwerk GmbH' },
  { domain: 'rad-haus.example' },
]

await test('one field reads a brand, any website or an own website', () => {
  assert.equal(readBrandInput('  ', sites), null)
  assert.deepEqual(readBrandInput('Dr. Testkorn', sites), {
    brand: 'Dr. Testkorn',
    domain: null,
    guessed: false,
  })
  assert.deepEqual(readBrandInput('https://www.blatt-gold.example/ueber-uns', sites), {
    brand: 'Blatt Gold',
    domain: 'blatt-gold.example',
    guessed: true,
  })
  const own = { brand: 'Gartenwerk GmbH', domain: 'gartenwerk.example', guessed: false }
  assert.deepEqual(readBrandInput('gartenwerk.example', sites), own)
  assert.deepEqual(readBrandInput('gartenwerk gmbh', sites), own)
  assert.equal(brandOfDomain('shop.garten-werk.co.uk'), 'Garten Werk')
})

await test('suggests own websites until one is entered', () => {
  assert.deepEqual(ownSites('', sites), ['gartenwerk.example', 'rad-haus.example'])
  assert.deepEqual(ownSites('GmbH', sites), ['gartenwerk.example'])
  assert.deepEqual(ownSites('rad-haus.example', sites), [])
  assert.deepEqual(ownSites('fremd.example', sites), [])
})
