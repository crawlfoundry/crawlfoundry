import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Competitor } from '@crawlfoundry/contracts/documents'
import { knownBrand } from '../../packages/core/src/known-brand.ts'
import { brandField, competitorBody } from '../../apps/web/src/competitor-brand.ts'

await test('a brand name comes only from titles that spell the domain', () => {
  for (const [domain, titles, expected] of [
    [
      'garten-bluehte.example',
      ['Rosen kaufen | Garten Blühte', 'Garten Blühte: Stauden'],
      'Garten Blühte',
    ],
    ['shop.tak.example', ['TAK Shop – Baumarkt', 'Bohrer bei TAK'], 'TAK'],
    ['musterhaus.co.uk', ['Sofas - Musterhaus'], 'Musterhaus'],
    ['xn--bcher-kva.example', ['Bücher | Lesen'], 'Bücher'],
    ['blumen.github.io', ['Blumen'], 'Blumen'],
    ['holzfeld.example', ['rasen bei holzfeld', 'rasen holzfeld', 'HOLZFELD'], 'HOLZFELD'],
    // Neither a longer word nor the domain itself is a name.
    ['tak.example', ['Taktisch Rasen mähen', 'tak.example'], null],
    ['radhaus.example', ['Fahrräder kaufen'], null],
    ['radhaus.example', [], null],
  ] as const)
    assert.equal(knownBrand(titles, domain), expected, domain)
})

const saved = Competitor.parse({
  kind: 'competitor',
  domain: 'radhaus.example',
  brand: 'Radhaus Nord',
  market: 'DE',
  note: null,
})

await test('editing a competitor keeps its saved brand name', () => {
  // Opened and saved with a new note, while the product knows another name.
  const shown = brandField(undefined, saved, saved.domain, 'Radhaus')
  assert.equal(shown, 'Radhaus Nord')
  const next = Competitor.parse(competitorBody(saved.domain, shown, saved.market, 'Neu'))
  assert.equal(next.brand, 'Radhaus Nord')
  assert.equal(next.note, 'Neu')
})

await test('the offered name can be changed or emptied and never follows to another domain', () => {
  assert.equal(brandField(undefined, undefined, 'radhaus.example', 'Radhaus'), 'Radhaus')
  assert.equal(brandField('Mein Name', saved, saved.domain, 'Radhaus'), 'Mein Name')
  assert.equal(brandField('', saved, saved.domain, 'Radhaus'), '')
  assert.equal(brandField(undefined, saved, 'garten.example', null), '')
  assert.equal('brand' in competitorBody('garten.example', '  ', 'DE', ''), false)
})
