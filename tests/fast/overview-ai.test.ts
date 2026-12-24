import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  assistantName,
  brandRows,
  change,
  samplePoints,
  sourceRows,
  visitPoints,
  visitShare,
} from '../../apps/web/src/overview-ai-data.ts'
import { dayIn, formatDay, pointLabel } from '../../apps/web/src/analytics-labels.ts'
import { overviewAiMessages } from '../../apps/web/src/overview-ai-messages.ts'

const values = { visitors: 80, visits: 100, views: 400, bounce: null, duration: null }
const ai = { unit: 'visits' as const, value: 5, before: 2, days: [], services: [], pages: [] }

await test('visits are drawn by day and from six months on by whole weeks', () => {
  assert.deepEqual(visitPoints([1, 0, 4], '2026-02-27'), [
    { date: '2026-02-27', value: 1 },
    { date: '2026-02-28', value: 0 },
    { date: '2026-03-01', value: 4 },
  ])
  const weeks = visitPoints(
    Array.from({ length: 180 }, () => 1),
    '2026-01-01',
  )
  // 180 days are 25 weeks and five days. The incomplete week would start the line too low.
  assert.equal(weeks.length, 25)
  assert.deepEqual(weeks[0], { date: '2026-01-06', value: 7 })
  assert.ok(weeks.every((week) => week.value === 7))
})

await test('a share compares visits with visits and arrivals with page views', () => {
  assert.equal(visitShare(ai, values), 5)
  assert.equal(visitShare({ ...ai, unit: 'arrivals' }, values), 1.25)
  assert.equal(visitShare(ai, { ...values, visits: null }), null)
  assert.equal(visitShare(ai, { ...values, visits: 0 }), null)
  // More AI visits than visits cannot be a share.
  assert.equal(visitShare({ ...ai, value: 101 }, values), null)
  assert.deepEqual([change(5, 2), change(1, 2), change(5, 0), change(5, null)], [150, -50, null, null])
})

await test('measurements of different size are compared as shares', () => {
  const first = { at: 1, run: null, day: '2026-03-01', answers: 80, mentioned: 20, cited: 8 }
  const drawn = samplePoints([first, { ...first, day: '2026-03-08', answers: 160, mentioned: 24 }])
  const values = (line: { value: number }[]) => line.map((p) => p.value)
  assert.deepEqual(
    [values(drawn.mentioned), values(drawn.cited)],
    [
      [25, 15],
      [10, 5],
    ],
  )
})

await test('several measurements of one day keep their own place and name the time', () => {
  const at = Date.UTC(2026, 2, 1, 9)
  const point = { at, run: null, day: '2026-03-01', answers: 4, mentioned: 1, cited: 0 }
  const { mentioned } = samplePoints([
    point,
    { ...point, at: at + 3_600_000 },
    { ...point, day: '2026-03-02' },
  ])
  const keys = mentioned.map((p) => p.date)
  assert.equal(new Set(keys).size, 3)
  assert.equal(keys[2], '2026-03-02')
  const [first = '', second = '', alone = ''] = keys.map((key) => pointLabel(key, 'de', 'Europe/Berlin'))
  assert.equal(alone, formatDay('2026-03-02', 'de'))
  // The clock of the organization, wherever the reader is.
  assert.ok(first.startsWith(formatDay('2026-03-01', 'de') + ', 10:00'))
  assert.notEqual(first, second)
  // Half past midnight in Berlin is still the day before in UTC.
  const night = Date.parse('2026-12-23T23:30:00Z')
  assert.equal(dayIn(night, 'Europe/Berlin'), '2026-12-24')
  assert.equal(dayIn(night, 'America/New_York'), '2026-12-23')
})

const brand = (domain: string, name: string | null, mentioned: number | null) => ({
  id: DocumentId.parse(randomUUID()),
  domain,
  brand: name,
  mentioned,
  share: null,
})
const own = { id: null, domain: 'garten.example', brand: null, mentioned: 3, share: null }

await test('the own website stays in short lists of brands and sources', () => {
  const others = ['a', 'b', 'c', 'd', 'e'].map((name, i) =>
    brand(name + '.example', name.toUpperCase(), 40 - i),
  )
  const mute = brand('ohne.example', null, null)
  const brands = brandRows([own, ...others, mute])
  assert.deepEqual(
    brands.map((row) => row.name),
    ['A', 'B', 'C', 'D', 'garten.example'],
  )
  assert.equal(brands.at(-1)?.own, true)
  // Without a brand name nothing is counted, so the row ends the list and names the domain.
  assert.deepEqual(
    brandRows([own, ...others.slice(4), mute]).map((row) => [row.name, row.mentioned]),
    [
      ['E', 36],
      ['garten.example', 3],
      ['ohne.example', null],
    ],
  )
  const sources = ['a', 'b', 'c', 'd', 'e', 'f'].map((name, i) => ({
    domain: name + '.example',
    answers: 20 - i,
    own: name === 'f',
  }))
  assert.deepEqual(
    sourceRows(sources).map((row) => row.domain[0]),
    ['a', 'b', 'c', 'd', 'f'],
  )
  assert.equal(sourceRows(sources.slice(0, 3)).length, 3)
})

await test('assistants carry their product name and unknown ones their model', () => {
  assert.equal(assistantName({ provider: 'openai', model: 'gpt-x' }), 'ChatGPT')
  assert.equal(assistantName({ provider: null, model: 'eigenes-modell' }), 'eigenes-modell')
})

await test('both languages use the same placeholders', () => {
  // The texts of a plural stand in braces too, always behind their case.
  const names = (text: string) =>
    [...new Set([...text.matchAll(/(?<!(?:one|other|=0) )\{(\w+)[,}]/g)].map((m) => m[1]))].sort()
  for (const [key, [de, en]] of Object.entries(overviewAiMessages))
    assert.deepEqual(names(de), names(en), key)
})
