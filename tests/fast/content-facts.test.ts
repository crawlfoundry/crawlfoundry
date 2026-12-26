import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { factConflicts, type Fact } from '../../packages/core/src/content-facts.ts'

const fact = (text: string): Fact => ({
  ...{ documentId: DocumentId.parse(randomUUID()), title: 'Notiz', text, updatedAt: 1 },
})
const found = (text: string, facts: string[], brand?: string) =>
  factConflicts([text], facts.map(fact), brand).map(({ kind, quote }) => [kind, quote])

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
