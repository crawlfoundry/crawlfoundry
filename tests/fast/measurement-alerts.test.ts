import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { measurementAlerts } from '@crawlfoundry/database'
import { measurementMeasures as measures } from '../../packages/core/src/measurement-alerts.ts'

const id = (n: number) => DocumentId.parse(`00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
const pair = (n: number, mentioned: number, before: number) => ({
  ...{
    prompt: id(n),
    question: `Frage ${n}?`,
    who: 'openai',
    provider: 'openai' as const,
    model: 'gpt',
  },
  ...{ answers: 1, mentioned, cited: 0, answers_before: 1, mentioned_before: before, cited_before: 0 },
})
const facts = (pairs: ReturnType<typeof pair>[]): measurementAlerts.VisibilityFacts => ({
  ...{ at: 5, domain: 'garten.example', waiting: 0, pairs, voices: [], spelling: null, rivals: [] },
  questions: pairs.map(({ prompt, question }) => ({ id: prompt, text: question, brand: 'GartenHaus' })),
  ...{ lost: 0, pages: [] },
})

await test('fewer mentions count over what both runs asked', () => {
  const less = facts([pair(1, 1, 1), pair(2, 0, 1), pair(3, 0, 1), pair(4, 0, 0)])
  assert.deepEqual(measures.mentions_drop(less, 50), { at: 5, before: 75, now: 25, count: 4 })
  assert.equal(measures.mentions_drop(less, 51), null)
  assert.equal(measures.mentions_drop(facts([pair(1, 1, 0)]), 1), null)
  assert.equal(measures.mentions_drop({ ...less, waiting: 1 }, 1), null)
  assert.equal(measures.mentions_drop(null, 1), null)
  // Two runs that asked different questions prove nothing.
  const other = less.pairs.map((p, i) => (i ? { ...p, answers_before: 0, mentioned_before: 0 } : p))
  assert.equal(measures.mentions_drop({ ...less, pairs: other }, 1), null)
})

await test('the share of voice needs another brand', () => {
  const pairs = [pair(1, 0, 1), pair(2, 1, 1)]
  const base = facts(pairs)
  const voices = pairs.map(({ prompt, question, who }) => ({
    ...{ prompt, question, who, domain: 'beet.example', mentioned: 1, before: 1 },
  }))
  const rivals = [{ id: id(9), domain: 'beet.example', brand: 'Beet' }]
  assert.partialDeepStrictEqual(measures.voice_drop({ ...base, voices, rivals }, 10), {
    before: 50,
    now: 33,
  })
  assert.equal(measures.voice_drop(base, 1), null)
})

await test('own pages without a link are named', () => {
  const lost = { ...facts([pair(1, 1, 1)]), lost: 4, pages: ['garten.example/a', 'garten.example/b'] }
  assert.deepEqual(measures.citations_lost(lost, 4), { at: 5, count: 4, pages: lost.pages })
  assert.equal(measures.citations_lost(lost, 5), null)
})

await test('a grid run is one figure over all keywords and devices', () => {
  const row = (phrase: string, now: number, before: number) => ({
    ...{ phrase, device: 'mobile', at: 7, found: { eligible: 10, now, before } },
    top3: { eligible: 0, now: 0, before: 0 },
  })
  const rows = [row('rosen', 2, 8), row('tulpen', 9, 6)]
  assert.deepEqual(measures.local_found_drop(rows, 15), {
    ...{ at: 7, before: 70, now: 55, count: 1 },
    keywords: [{ phrase: 'rosen', before: 8, now: 2 }],
  })
  assert.equal(measures.local_found_drop(rows, 16), null)
  // Without a comparable point there is no figure, not a zero.
  assert.equal(measures.local_top3_drop(rows, 1), null)
  assert.equal(measures.local_found_drop([], 1), null)
})

await test('leaving the first page counts once per keyword', () => {
  const keyword = (phrase: string, before: number | null, now: number | null) => ({
    ...{ phrase, before, now, at: 3, whole: null },
  })
  const keywords = [
    ...[keyword('a', 9, null), keyword('b', 2, 14), keyword('c', 11, 30)],
    ...[keyword('d', null, 12), keyword('e', 10, 10)],
  ]
  assert.deepEqual(measures.top10_lost({ depth: 30, keywords }, 2), {
    ...{ at: 3, count: 2 },
    keywords: [
      { phrase: 'b', before: 2, now: 14 },
      { phrase: 'a', before: 9, now: null },
    ],
  })
  assert.equal(measures.top10_lost({ depth: 30, keywords }, 3), null)
})
