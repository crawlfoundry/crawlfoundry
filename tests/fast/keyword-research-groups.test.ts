import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stem, topicGroups, words } from '../../apps/web/src/keyword-research-groups.ts'
import { ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { readEntries } from '../../apps/web/src/keyword-input.ts'

const rows = [
  { phrase: 'Rosen schneiden im Herbst', volume: 900 },
  { phrase: 'Rosen düngen', volume: 400 },
  { phrase: 'wann Rosen schneiden', volume: null },
  { phrase: 'Rosen düngen mit Kaffeesatz' },
  { phrase: 'Rose kaufen', volume: 300 },
  { phrase: 'Rosen schneiden Frühjahr', volume: 100 },
  { phrase: 'Rosendünger' },
]
const shape = (input: typeof rows) =>
  topicGroups(input).map((group) => ({
    name: group.name,
    phrases: group.rows.map((row) => row.phrase).sort(),
    volume: group.volume,
  }))

await test('same input yields the same ordered groups regardless of row order', () => {
  const first = shape(rows)
  assert.deepEqual(shape(rows), first)
  assert.deepEqual(shape([...rows].reverse()), first)
  assert.deepEqual(
    first.map((group) => group.name),
    ['schneiden', 'düngen', null],
  )
})

await test('German and English stopwords never form a group', () => {
  assert.deepEqual(words('Wie und wann Rosen schneiden?'), ['rosen', 'schneiden'])
  assert.deepEqual(words('how to prune roses in the fall'), ['prune', 'roses', 'fall'])
  const groups = topicGroups([
    { phrase: 'the bike' },
    { phrase: 'the car' },
    { phrase: 'die Uhr' },
    { phrase: 'die Lampe' },
  ])
  assert.deepEqual(
    groups.map((group) => group.name),
    [null],
  )
})

await test('single terms land in the remaining group', () => {
  const groups = topicGroups([
    { phrase: 'garden hose' },
    { phrase: 'garden hoses cheap' },
    { phrase: 'lawn mower' },
    { phrase: 'pruning shears' },
  ])
  assert.equal(groups.length, 2)
  assert.equal(groups[0]?.name, 'garden')
  assert.equal(groups.at(-1)?.name, null)
  assert.deepEqual(
    groups.at(-1)?.rows.map((row) => row.phrase),
    ['lawn mower', 'pruning shears'],
  )
})

await test('missing volume is not counted as zero', () => {
  const [group] = topicGroups([{ phrase: 'bike repair' }, { phrase: 'bike repair shop', volume: null }])
  assert.equal(group?.volume, null)
  const [partial] = topicGroups([{ phrase: 'bike repair', volume: 50 }, { phrase: 'bike repair shop' }])
  assert.equal(partial?.volume, 50)
})

await test('stems join word forms', () => {
  assert.equal(stem('rosen'), stem('rose'))
  assert.equal(stem('kaufen'), stem('kauf'))
})

await test('a group name is accepted as the topic of every imported entry', () => {
  const [group] = topicGroups(rows)
  const entries = readEntries(group!.rows.map((row) => row.phrase).join('\n'), false).map((entry) => ({
    ...entry,
    topic: group!.name,
  }))
  const parsed = ImportKeywords.parse({
    market: 'DE',
    language: 'de',
    device: 'desktop',
    location: null,
    engine: 'google',
    source: 'search_console',
    list: null,
    tracked: false,
    maximumCents: 0,
    entries,
  })
  assert.deepEqual(new Set(parsed.entries.map((entry) => entry.topic)), new Set(['schneiden']))
  assert.equal(parsed.source, 'search_console')
})
