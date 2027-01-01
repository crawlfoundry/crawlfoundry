import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MetricsRequest } from '@crawlfoundry/contracts/connect'
import { KeywordInput, Phrase, Results, normalize } from '@crawlfoundry/contracts/keywords'
import { encodePhrase } from '../../packages/core/src/providers/keyword-data-protocol.ts'
import {
  readSpell,
  resultPage,
  withoutPrivateUrls,
} from '../../packages/core/src/providers/keyword-data-values.ts'

const start = { url: 'https://shop.example/', cut: true }

await test('a published address stays as it is, a private path becomes the host', () => {
  assert.deepEqual(resultPage('https://shop.example/a?x=1'), {
    url: 'https://shop.example/a',
    reduced: true,
    cut: false,
  })
  assert.deepEqual(resultPage('https://shop.example/'), {
    url: 'https://shop.example/',
    reduced: false,
    cut: false,
  })
  for (const raw of [
    'https://shop.example/login',
    'https://shop.example/api/items',
    'https://shop.example/a b',
    'https://shop.example/a%252Fb',
    'https://shop.example/%2e%2e/token',
    'https://shop.example/' + 'a'.repeat(9000),
    // The form in which a stored answer keeps an address we may not publish.
    'https://shop.example/..',
    JSON.parse(JSON.stringify(withoutPrivateUrls('https://shop.example/token/secret'))),
  ])
    for (const domain of [undefined, null, 'shop.example', 'WWW.shop.example']) {
      const page = resultPage(raw, domain)
      assert.deepEqual({ url: page?.url, cut: page?.cut }, start)
    }
})

await test('a page with no readable owner still accounts for every position', () => {
  const unknown = Array.from({ length: 100 }, (_, i) => i + 1)
  const page = { depth: 100, results: [] }
  assert.equal(Results.safeParse({ ...page, unknown }).success, true)
  assert.equal(Results.safeParse(page).success, false)
  assert.equal(Results.safeParse({ ...page, unknown: unknown.slice(1) }).success, false)
  assert.equal(Results.safeParse({ ...page, unknown: unknown.with(0, 2) }).success, false)
})

await test('an address without a certain owner has no page', () => {
  for (const raw of [
    undefined,
    '',
    'shop.example/a',
    'ftp://shop.example/login',
    'javascript:void(0)',
    'http://127.0.0.1/login',
    'https://intranet/login',
    'https://private.lan/..',
    'https://shop.example:8443/login',
    'https://user:word@shop.example/login',
    'https://shop.example\\@other.example/login',
    'https://shop\t.example/login',
    '/url?q=https://shop.example/',
    '/goto?url=x',
    'https://google.de/goto?url=x',
    'https://www.google.com/goto?url=x',
    'https://google.co.uk/url?q=https://shop.example/',
  ])
    assert.equal(resultPage(raw), null, raw)
  assert.equal(resultPage('https://shop.example/login', 'other.example'), null)
  // A complete address does not depend on the stated domain, as before.
  assert.equal(resultPage('https://shop.example/a', 'other.example')?.cut, false)
  assert.equal(resultPage('https://google.example/goto')?.cut, false)
})

await test('a spelling note counts only when the search engine searched something else', () => {
  const own = 'Rosen schneiden'
  for (const raw of [
    null,
    undefined,
    { type: 'did_you_mean', keyword: 'rosen schneider' },
    { type: 'showing_results_for', keyword: ' ROSEN  schneiden' },
  ])
    assert.equal(readSpell(raw, own), null)
  for (const [type, kind] of [
    ['showing_results_for', 'replaced'],
    ['including_results_for', 'included'],
    ['no_results_found_for', 'none'],
    ['something_new', 'adjusted'],
    ['constructor', 'adjusted'],
  ] as const)
    assert.deepEqual(readSpell({ type, keyword: 'rosen  schneider' }, own), {
      kind,
      phrase: 'rosen schneider',
    })
  assert.deepEqual(readSpell({ type: 'showing_results_for', keyword: 'a\nb' }, own), {
    kind: 'replaced',
  })
  // The note says that the own phrase had no results, so another list was shown.
  assert.deepEqual(readSpell({ type: 'no_results_found_for', keyword: 'rosen schneiden' }, own), {
    kind: 'none',
  })
  assert.deepEqual(readSpell('text', own), { kind: 'adjusted' })
})

await test('decomposed umlauts are composed in new keywords and in every request', () => {
  const split = 'Mu\u0308ller m²'
  assert.equal(KeywordInput.parse({ phrase: split, topic: null }).phrase, 'M\u00fcller m²')
  // Stored text stays as it is: tags of open orders and schedules are made of it.
  assert.equal(Phrase.parse(split), split)
  assert.equal(encodePhrase(split), 'M\u00fcller m²')
  assert.equal(normalize(split), normalize('M\u00fcller m²'))
  // An older installation hashed the text it sent, so the relay must not change it.
  const call = MetricsRequest.parse({
    action: 'metrics',
    operation: '11111111-2222-4333-a444-555555555555',
    maximumCents: 5,
    priceVersion: 1,
    market: 'DE',
    language: 'de',
    phrases: [split],
  })
  assert.deepEqual(call.phrases, [split])
})
