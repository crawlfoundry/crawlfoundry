import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { textBlocks } from '@crawlfoundry/contracts/content-signals'
import {
  canReplace,
  hitsOf,
  looksLikeAddress,
  pieces,
  placeIn,
  replaceAll,
  replaceHit,
  type Compared,
} from '../../apps/web/src/content-places.ts'

const text = [
  '# billig einkaufen',
  '',
  '1. Das ist billig, wirklich billig und kostet 39 €.',
  '2. Der zweite Punkt',
  '',
  'Kein billig hier oben.\r\nNur Drahtesel.',
].join('\n')
const paragraphs = textBlocks(text)
const fact = {
  documentId: DocumentId.parse('11111111-1111-4111-8111-111111111111'),
  ...{ title: 'Profil', quote: 'Profil', updatedAt: 1 },
}
const hit = (paragraph: number, words: string, replacement: string | null, nth = 0) => {
  const block = paragraphs[paragraph - 1] ?? ''
  let start = -1
  for (let i = 0; i <= nth; i++) start = block.indexOf(words, start + 1)
  assert.ok(start >= 0)
  return {
    ...{ paragraph, quote: block, kind: replacement ? ('word' as const) : ('number' as const) },
    ...{ position: { start, length: words.length }, replacement, fact },
  }
}
const compared = (): Compared => ({
  ...{ text, paragraphs },
  // The server names the figure alone, a person reads it with its unit.
  hits: hitsOf(
    [
      hit(2, 'Drahtesel', 'Fahrrad'),
      hit(1, 'billig', 'günstig', 1),
      hit(1, '39', null),
      hit(1, 'billig', 'günstig'),
    ],
    paragraphs,
  ),
})

await test('a word is replaced where it stands, never in a heading or in a figure', () => {
  const before = compared()
  assert.deepEqual(
    before.hits.map(({ paragraph, position }) =>
      paragraphs[paragraph - 1]?.slice(position?.start).slice(0, 4),
    ),
    ['bill', 'bill', '39 €', 'Drah'],
  )
  const [first, second, figure] = before.hits
  assert.ok(first && second && figure)
  const once = replaceHit(before, second)
  assert.ok(once)
  assert.match(once.text, /^# billig einkaufen\n\n1\. Das ist billig, wirklich günstig und/)
  // What follows in the paragraph moves along, and the text still reads the same way.
  assert.deepEqual(once.paragraphs, textBlocks(once.text))
  const moved = once.hits.find(({ id }) => id === figure.id)
  assert.ok(moved?.position)
  assert.equal(once.paragraphs[0]?.slice(moved.position.start).slice(0, 4), '39 €')
  assert.equal(canReplace(figure), false)
  assert.equal(replaceHit(before, figure), undefined)

  const all = replaceAll(before)
  assert.equal(
    all.text,
    text
      .replace('ist billig, wirklich billig', 'ist günstig, wirklich günstig')
      .replace('Drahtesel', 'Fahrrad'),
  )
  assert.deepEqual(all.paragraphs, textBlocks(all.text))
  assert.deepEqual(
    all.hits.map(({ kind }) => kind),
    ['number'],
  )
  assert.deepEqual(before.paragraphs, paragraphs, 'the state before stays for undo')
  const place = placeIn(before, figure)
  assert.ok(place)
  assert.equal(text.slice(place.at, place.at + place.length), '39 €')
})

await test('places overlap or are unknown without breaking the text', () => {
  const [whole, part] = [hit(1, 'wirklich billig', 'sehr günstig'), hit(1, 'billig', 'günstig', 1)]
  const both = { text, paragraphs, hits: hitsOf([whole, part], paragraphs) }
  assert.equal(
    pieces(paragraphs[0] ?? '', both.hits)
      .map((piece) => piece.text)
      .join(''),
    paragraphs[0],
  )
  const [first] = both.hits
  assert.ok(first)
  assert.deepEqual(replaceHit(both, first)?.hits, [])
  const lost = { ...compared(), hits: hitsOf([{ ...part, position: null }], paragraphs) }
  assert.ok(lost.hits[0])
  assert.equal(replaceHit(lost, lost.hits[0]), undefined)
  assert.equal(canReplace(lost.hits[0]), false)
})

await test('a figure is marked with its unit, a year alone', () => {
  const mark = (block: string, words: string) => {
    const place = { start: block.indexOf(words), length: words.length }
    const conflict = { paragraph: 1, quote: block, kind: 'number' as const, position: place }
    const [found] = hitsOf([{ ...conflict, replacement: null, fact }], [block])
    return (
      found?.position && block.slice(found.position.start, found.position.start + found.position.length)
    )
  }
  assert.equal(mark('Ab 1.200 Euro im Jahr.', '1.200'), '1.200 Euro')
  assert.equal(mark('Zu 5% günstiger', '5'), '5%')
  assert.equal(mark('Seit 1987 sind wir da.', '1987'), '1987')
})

await test('one field tells an address from a text', () => {
  for (const address of [
    'garten.example',
    'https://www.garten.example/rosen?a=1',
    ' garten.example/rosen ',
    '/rosen',
    'gärten.example/äpfel',
    'garten.xn--p1ai',
  ])
    assert.ok(looksLikeAddress(address), address)
  for (const words of ['', 'Rosen', 'Rosen schneiden. Im Herbst.', 'garten.example ist schön', '39.90'])
    assert.ok(!looksLikeAddress(words), words)
})
