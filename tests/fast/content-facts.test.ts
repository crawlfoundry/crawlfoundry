import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ContentGate } from '@crawlfoundry/contracts/agent/content'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { factConflicts, type Fact } from '../../packages/core/src/content-facts.ts'
import { changedParagraphs } from '../../packages/core/src/content-paragraphs.ts'

const fact = (text: string): Fact => ({
  ...{ documentId: DocumentId.parse(randomUUID()), title: 'Notiz', text, updatedAt: 1 },
})
const found = (text: string, facts: string[], brand?: string) =>
  factConflicts([text], facts.map(fact), brand).map(({ kind, quote }) => [kind, quote])

await test('preferred phrases protect only the words inside them', () => {
  const words = [
    { avoid: 'Mail', use: 'E-Mail' },
    { avoid: 'App', use: 'Crawl Foundry App' },
  ]
  const blocks = ['E-Mail. Crawl Foundry App.', 'E-Mail oder Mail?', 'Crawl Foundry App und APP.']
  const profile = { ...fact('Profil'), words }
  const used = new Set<Fact>()
  const hits = factConflicts(blocks, [profile, fact('Other')], undefined, used)
  assert.deepEqual([...used], [profile])
  assert.deepEqual(
    hits.map(({ paragraph, avoid }) => [paragraph, avoid]),
    [
      [2, 'Mail'],
      [3, 'App'],
    ],
  )
})

await test('a saved review without positions still opens alongside word conflicts', () => {
  const profile = { ...fact('Profil'), words: [{ avoid: 'billig', use: 'günstig' }] }
  const [hit] = factConflicts(['billig'], [profile], undefined)
  assert.ok(hit)
  const page = 'index.html'
  const conflicts = [
    { page, paragraph: 1, quote: 'Alte Marke', kind: 'brand', fact: hit.fact },
    { page, ...hit },
  ]
  const review = ContentGate.parse({
    state: 'review',
    reason: 'conflict',
    checksum: 'a'.repeat(64),
    conflicts,
    unproven: [],
  })
  assert.deepEqual(review.conflicts, conflicts)
})

await test('both spellings normalize accents and spaces but require the exact word form', () => {
  const words = [
    { avoid: 'Öko', use: 'Grüne Öko' },
    { avoid: 'fu\u0308r alle', use: null },
    { avoid: 'billig', use: null },
  ]
  const blocks = ['Gru\u0308ne\nO\u0308ko und billige Waren', 'O\u0308KO', 'Für \n  alle']
  const hits = factConflicts(blocks, [{ ...fact('Profil'), words }], undefined)
  assert.deepEqual(
    hits.map(({ paragraph, avoid }) => [paragraph, avoid]),
    [
      [2, 'Öko'],
      [3, 'fu\u0308r alle'],
    ],
  )
})

await test('word hints do not take any of the fifty places for numbers and brands', () => {
  const words = [{ avoid: 'billig', use: null }]
  const blocks = [
    ...Array<string>(54).fill('billig'),
    ...Array<string>(25).fill('CrawlFoundry kostet 8 Euro.'),
  ]
  const hits = factConflicts(
    blocks,
    [{ ...fact('CrawlFoundry kostet 5 Euro.'), words }],
    'Crawl Foundry',
  )
  assert.equal(hits.length, 100)
  assert.equal(hits[0]?.paragraph, 55)
  assert.deepEqual(
    hits.slice(0, 50).map((hit) => hit.kind),
    Array(25).fill(['number', 'brand']).flat(),
  )
  assert.ok(hits.slice(50).every((hit) => hit.kind === 'word'))
})

await test('a full word list finds the last short paragraph of a long draft', () => {
  const words = Array.from({ length: 100 }, (_, i) => ({ avoid: 'Wort' + i, use: null }))
  const blocks = [...Array<string>(49_997).fill('a'), 'Wort99']
  const hits = factConflicts(blocks, [{ ...fact('Profil'), words }], undefined)
  assert.deepEqual(
    hits.map(({ paragraph, avoid }) => [paragraph, avoid]),
    [[49_998, 'Wort99']],
  )
  assert.deepEqual(hits[0]?.position, { start: 0, length: 6 })
})

await test('positions select the original characters of every occurrence in one paragraph', () => {
  const words = [
    { avoid: 'Öko', use: 'Bio' },
    { avoid: 'sehr billig', use: null },
  ]
  const block =
    '🌱 Gru\u0308n: O\u0308ko ÖKO, sehr \n billig. GrünHaus und Gru\u0308n-Haus. Der Versand kostet 1.200 Euro.'
  const profile = { ...fact('Grün Haus. Der Versand kostet 5 Euro.'), words }
  const hits = factConflicts(['Einleitung', block], [profile], 'Grün Haus')
  assert.deepEqual(
    hits.map(({ paragraph, position, replacement, kind }) => {
      assert.equal(paragraph, 2)
      assert.ok(position)
      return [kind, block.slice(position.start, position.start + position.length), replacement]
    }),
    [
      ['number', '1.200', null],
      ['brand', 'GrünHaus', 'Grün Haus'],
      ['brand', 'Gru\u0308n-Haus', 'Grün Haus'],
      ['word', 'O\u0308ko', 'Bio'],
      ['word', 'ÖKO', 'Bio'],
      ['word', 'sehr \n billig', null],
    ],
  )
  assert.deepEqual(hits[3]?.position, { start: 10, length: 4 })
})

await test('a word inside a combined emoji has no safe position', () => {
  const words = [{ avoid: '👩', use: null }]
  const hits = factConflicts(['👩‍🌾'], [{ ...fact('Profil'), words }], undefined)
  assert.equal(hits[0]?.position, null)
})

await test('repeated matches at the end of a full draft use separate offsets', () => {
  const words = [{ avoid: 'Öko', use: 'Bio' }]
  const block = 'a'.repeat(149_991) + ' O\u0308ko Öko'
  const hits = factConflicts([block], [{ ...fact('Profil'), words }], undefined)
  assert.deepEqual(
    hits.map(({ position }) => position),
    [
      { start: 149_992, length: 4 },
      { start: 149_997, length: 3 },
    ],
  )
})

await test('numbers are compared only when the sentence is about the same thing', () => {
  const facts = [
    'Unsere Werkstatt hat 1.200 Quadratmeter.',
    'Die Garantie beträgt 5 Jahre auf Teakholz.',
  ]
  assert.deepEqual(found('Die Werkstatt hat 1200 Quadratmeter.', facts), [])
  assert.deepEqual(found('Die Werkstatt hat 900 Quadratmeter.', facts), [
    ['number', 'Die Werkstatt hat 900 Quadratmeter.'],
  ])
  // The garden is something else, and so is a number without a unit.
  assert.deepEqual(found('Der Garten misst 900 Quadratmeter. Mehr dazu auf Seite 12.', facts), [])
})
await test('prices keep cents after thousands and ignore trailing decimal zeros', () => {
  const facts = ['Der Versand kostet 1.200,50 Euro.']
  assert.deepEqual(found('Der Versand kostet 1,200.50 €.', facts), [])
  assert.deepEqual(found('Der Versand kostet 1200,5 €.', facts), [])
  assert.deepEqual(found('Der Versand kostet 0,00 €.', ['Der Versand kostet 0 Euro.']), [])
  const block = 'Der Versand kostet 1,200.51 €.'
  const [hit] = factConflicts([block], facts.map(fact), undefined)
  assert.deepEqual(hit?.position, { start: block.indexOf('1,200.51'), length: 8 })
  assert.equal(hit?.fact.quote, facts[0])
})
await test('one confirmed note with the same number settles it', () => {
  const facts = ['Der Versand kostet 5 Euro.', 'Der Versand kostet ins Ausland 12 Euro.']
  assert.deepEqual(found('Der Versand kostet 12 €.', facts), [])
  assert.equal(found('Der Versand kostet 9 €.', facts).length, 1)
})
await test('years count as facts about a beginning', () => {
  const facts = ['Der Betrieb besteht seit 1998.']
  assert.deepEqual(found('Der Betrieb besteht seit 2003.', facts), [
    ['number', 'Der Betrieb besteht seit 2003.'],
  ])
  assert.deepEqual(found('Der Betrieb besteht seit 1998.', facts), [])
})
await test('the brand is checked only when its spelling is distinctive', () => {
  const facts = ['Crawl Foundry']
  const spelled = (text: string, brand: string) => found(text, facts, brand).length
  assert.equal(spelled('Mit CrawlFoundry geht das.', 'Crawl Foundry'), 1)
  assert.equal(spelled('Mit Crawl Foundry geht das.', 'Crawl Foundry'), 0)
  assert.equal(spelled('Mehr auf crawlfoundry.com und info@crawlfoundry.de.', 'Crawl Foundry'), 0)
  assert.equal(spelled('Ein garten im Sommer.', 'Garten'), 0)
})

await test('only new copy counts, with its paragraph in the new version', () => {
  const old = '<p>Unser Team hat 15 Gärtner.</p>'
  const after = old + '<script>15</script><style>p{margin:10px}</style><p>Tom&#39;s Garten</p>'
  assert.deepEqual(changedParagraphs(after, old, 'index.html'), [
    { paragraph: 2, text: "Tom's Garten", linked: false },
  ])
  assert.deepEqual(changedParagraphs(old + old, old, 'index.html'), [
    { paragraph: 2, text: 'Unser Team hat 15 Gärtner.', linked: false },
  ])
  for (const ext of ['css', 'js', 'ts', 'tsx', 'jsx'])
    assert.deepEqual(changedParagraphs('const n = 15', '', 'app.' + ext), [])
  assert.deepEqual(changedParagraphs('<pre>15</pre><code>12</code>'), [])
  assert.deepEqual(changedParagraphs('~~~ts\nconst n=15\n~~~\n`12`'), [])
  assert.deepEqual(changedParagraphs('{"count":15,"items":["Neu"]}', '', 'info.json'), [
    { paragraph: 1, text: 'Neu', linked: false },
  ])
})

await test('HTML facts include attributes, character references and inline formatting', () => {
  const html = [
    '<meta content="Unser Team hat 15&nbsp;Gärtner." name="description">',
    '<img alt="Unser Team hat 16&#32;G&auml;rtner." title="Unser Team hat 17  Gärtner.">',
    '<p>Unser Team hat <strong>18</strong> \n Gärtner.</p>',
    '<p>Unser Team hat <a href="/source">19 Gärtner</a>.</p>',
  ].join('')
  const paragraphs = changedParagraphs(html, '', 'team.html')
  assert.equal(paragraphs.filter((p) => p.linked).length, 1)
  const facts = [fact('Unser Team hat 12 Gärtner.')]
  const hits = factConflicts(
    paragraphs.map((p) => p.text),
    facts,
    undefined,
  )
  assert.deepEqual(
    hits.map((hit) => hit.quote).sort(),
    [15, 16, 17, 18, 19].map((n) => 'Unser Team hat ' + n + ' Gärtner.'),
  )
})

await test('a dense single-line JSON file finishes within a hard deadline', () => {
  const core = new URL('../../packages/core/src/', import.meta.url)
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { changedParagraphs } from '${core}content-paragraphs.ts'
    import { factConflicts } from '${core}content-facts.ts'
    const input = JSON.stringify({ text: 'Team ' + '15 Euro '.repeat(6100) })
    const blocks = changedParagraphs(input, '', 'team.json').map(p => p.text)
    const facts = [{ text: 'Team ' + '12 Euro '.repeat(1000), title: 'Test', updatedAt: 1 }]
    if (factConflicts(blocks, facts).length !== 50) process.exitCode = 1
  `,
    ],
    { timeout: 3000, killSignal: 'SIGKILL' },
  )
  assert.ifError(result.error)
  assert.equal(result.status, 0)
})
