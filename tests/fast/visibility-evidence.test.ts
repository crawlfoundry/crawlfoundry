import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId, type Answer } from '@crawlfoundry/contracts/documents'
import { answerFindings, citationPage, linkLimit } from '@crawlfoundry/contracts/visibility'

const answer = (change: Partial<Answer>): Answer => ({
  kind: 'answer',
  prompt: DocumentId.parse(randomUUID()),
  model: 'model',
  observedAt: 1,
  response: 'Foundry und Rivale vergleichen Seiten.',
  citations: [],
  sources: [],
  followUps: [],
  ...change,
})

await test('equal pages share one address, whatever the link carries', () => {
  const page = { page: 'beispiel.de/a', host: 'beispiel.de', domain: 'beispiel.de' }
  for (const url of [
    'https://www.beispiel.de/a#x',
    'https://beispiel.de/a?utm_source=openai',
    'http://BEISPIEL.de/a?gclid=1&utm_medium=x&fbclid=2',
  ])
    assert.deepEqual(citationPage(url), page, url)
  assert.equal(citationPage('https://beispiel.de/a?id=7&utm_source=x').page, 'beispiel.de/a?id=7')
  assert.deepEqual(citationPage('https://shop.beispiel.de/'), {
    page: 'shop.beispiel.de/',
    host: 'shop.beispiel.de',
    domain: 'beispiel.de',
  })
  // Written out, a page may be nine times as long as the link.
  const long = 'https://beispiel.de/' + '漢'.repeat(1000)
  assert.ok(new URL(long).href.length > 8192 && new URL(long).href.length <= linkLimit)
  // Two customers of one host are two domains.
  assert.equal(citationPage('https://anna.github.io/').domain, 'anna.github.io')
})

await test('an address counts once and a citation wins over a source', () => {
  const found = answerFindings(
    answer({
      citations: ['https://beispiel.de/a', 'https://beispiel.de/a', 'https://meinbeispiel.de/'],
      sources: ['https://beispiel.de/a', 'https://shop.rivale.de/b'],
    }),
    { domain: 'beispiel.de', brand: 'Foundry' },
    [{ domain: 'rivale.de', brand: 'Rivale' }, { domain: 'meinbeispiel.de' }, { domain: 'fehlt.de' }],
  )
  assert.deepEqual(
    found.links.map(({ url, kind, place }) => [url, kind, place]),
    [
      ['https://beispiel.de/a', 'cited', 1],
      ['https://meinbeispiel.de/', 'cited', 2],
      ['https://shop.rivale.de/b', 'read', 3],
    ],
  )
  assert.deepEqual([found.mentioned, found.cited], [true, true])
  // A read page is no citation. A brand without any hit has no row.
  assert.deepEqual(found.brands, [
    { domain: 'beispiel.de', own: true, named: true, cited: true, spot: 0, stated: null },
    { domain: 'rivale.de', own: false, named: true, cited: false, spot: 12, stated: null },
    { domain: 'meinbeispiel.de', own: false, named: false, cited: true, spot: null, stated: null },
  ])
})

await test('the place of a name counts from the start of the text, whatever is left out before it', () => {
  const places = (change: Partial<Answer>) =>
    answerFindings(
      answer(change),
      { domain: 'beispiel.de', brand: 'Foundry', spelling: { names: [], excludes: ['Foundry Nord'] } },
      [{ domain: 'rivale.de', brand: 'Rivale' }],
    ).brands.map(({ domain, spot, stated }) => [domain, spot, stated])
  const response = 'Foundry Nord schließt. Rivale liefert, Foundry auch.'
  assert.deepEqual(places({ response, mentionRank: 4 }), [
    ['beispiel.de', response.lastIndexOf('Foundry'), 4],
    ['rivale.de', response.indexOf('Rivale'), null],
  ])
  // A place without the name in the text belongs to nobody.
  assert.deepEqual(places({ response: 'Rivale.', mentionRank: 2 }), [['rivale.de', 0, null]])
})

await test('a website entered with www counts like the one without', () => {
  const found = answerFindings(
    answer({ response: 'Nichts.', citations: ['https://beispiel.de/a', 'https://www.rivale.de/'] }),
    { domain: 'www.beispiel.de', brand: 'Foundry' },
    [{ domain: 'www.rivale.de' }],
  )
  assert.equal(found.cited, true)
  assert.deepEqual(
    found.brands.map((brand) => [brand.own, brand.cited]),
    [
      [true, true],
      [false, true],
    ],
  )
})

await test('a similar domain is not the own one', () => {
  const found = answerFindings(
    answer({ response: 'Nichts.', citations: ['https://meinbeispiel.de/'] }),
    { domain: 'beispiel.de', brand: 'Foundry' },
    [],
  )
  assert.deepEqual([found.mentioned, found.cited, found.brands], [false, false, []])
})
