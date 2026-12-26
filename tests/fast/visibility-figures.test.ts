import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { ShareOfVoice } from '@crawlfoundry/contracts/visibility-summary'
import {
  assistants,
  changes,
  compared,
  shareOfVoice,
  stakes,
  tally,
  thinned,
  type Pair,
  type Rival,
} from '../../packages/core/src/visibility-figures.ts'

const id = () => DocumentId.parse(randomUUID())
type Counts = [answers: number, mentioned: number, cited?: number]
function pair(now: Counts, before: Counts = [0, 0], extra: Partial<Pair> = {}): Pair {
  const provider: VisibilityProvider = 'openai'
  return {
    prompt: id(),
    question: 'Wer bietet Hochbeete an?',
    who: provider,
    provider,
    model: 'gpt',
    answers: now[0],
    mentioned: now[1],
    cited: now[2] ?? 0,
    answers_before: before[0],
    mentioned_before: before[1],
    cited_before: before[2] ?? 0,
    ...extra,
  }
}

await test('a change compares pairs, and each of them weighs the same', () => {
  // The first pair was measured ten times as often. It rose by 100 points, the other stayed.
  const pairs = [pair([10, 10, 5], [1, 0, 0]), pair([1, 0], [1, 0])]
  assert.deepEqual(compared(pairs), { state: 'ready', pairs: 2, coverage: 100 })
  assert.deepEqual(changes(pairs), { mentioned: 50, cited: 25 })
  // A tiny loss is no change, and never minus zero.
  const same = changes([pair([1000, 499], [1000, 500])])
  assert.ok(Object.is(same?.mentioned, 0))
})

await test('two periods compare only when 90 percent of all pairs were measured both times', () => {
  const both = Array.from({ length: 9 }, () => pair([1, 1], [1, 0]))
  assert.equal(compared([...both, pair([1, 1])]).state, 'ready')
  const partial = [...both.slice(1), pair([1, 1]), pair([0, 0], [1, 1])]
  assert.deepEqual(compared(partial), { state: 'partial', coverage: 80 })
  assert.equal(changes(partial), null)
  assert.deepEqual(compared([pair([1, 1])]), { state: 'none' })
  assert.deepEqual(compared([]), { state: 'none' })
  // Without its stored text nothing proves that a question stayed the same.
  assert.equal(compared([pair([1, 1], [1, 1], { question: null })]).state, 'partial')
})

await test('answers add up by assistant, also after a change of the model', () => {
  const pairs = [
    pair([3, 1]),
    pair([5, 1, 1], [0, 0], { model: 'gpt-neu' }),
    pair([2, 2], [0, 0], { who: 'eigenes', provider: null, model: 'eigenes' }),
    pair([0, 0], [4, 4], { who: 'gemini', provider: 'gemini' }),
  ]
  assert.deepEqual(tally(pairs), { answers: 10, mentioned: 4, cited: 1 })
  assert.deepEqual(
    assistants(pairs).map((row) => [row.provider, row.model, row.answers, row.mentioned]),
    [
      [null, 'eigenes', 2, 2],
      ['openai', 'gpt-neu', 8, 2],
    ],
  )
})

const rival = (domain: string, brand: string | null): Rival => ({ id: id(), domain, brand })
const voice = (of: Pair, domain: string, mentioned: number, before = 0) => ({
  prompt: of.prompt,
  question: of.question,
  who: of.who,
  domain,
  mentioned,
  before,
})
const ask = (pairs: Pair[]) =>
  new Map(pairs.map((p) => [p.prompt, { text: p.question ?? 'Frage?', brand: 'GartenHaus' }]))
function share(
  pairs: Pair[],
  rivals: Rival[] | null,
  voices: ReturnType<typeof voice>[] = [],
  reason: 'module' | 'none' | null = null,
) {
  const questions = ask(pairs)
  const input = { pairs, rivals, voices, reason, questions, offer: [], domain: 'garten.example' }
  return ShareOfVoice.parse(shareOfVoice(input))
}

await test('the share of voice leaves out questions that name the own brand', () => {
  const open = pair([10, 3], [10, 5])
  const named = pair([10, 10], [10, 10], { question: 'Ist GartenHaus gut?' })
  const green = rival('gruenwerk.example', 'Grünwerk')
  const mute = rival('beet.example', null)
  const found = share(
    [open, named],
    [green, mute],
    [voice(open, green.domain, 9, 5), voice(named, green.domain, 10, 10)],
  )
  assert.equal(found.brandQuestions, 1)
  assert.deepEqual(
    found.brands.map((row) => [row.domain, row.mentioned, row.share]),
    [
      ['garten.example', 3, 25],
      ['gruenwerk.example', 9, 75],
      // Without a brand name nothing was counted. That is not zero.
      ['beet.example', null, null],
    ],
  )
  // From five of ten named brands to three of twelve.
  assert.equal(found.change, -25)
})

await test('without another brand there is no share', () => {
  const only = pair([10, 3], [10, 5])
  for (const [rivals, reason] of [
    [null, 'module'],
    [[], 'none'],
    [[rival('beet.example', null)], null],
  ] as const) {
    const found = share([only], rivals && [...rivals], [], reason)
    assert.deepEqual([found.brands[0]?.mentioned, found.brands[0]?.share, found.change], [3, null, null])
    assert.equal(found.reason, reason)
  }
  // Nobody was named at all.
  const silent = pair([4, 0])
  assert.equal(share([silent], [rival('b.example', 'B')]).brands[0]?.share, null)
})

await test('a long period leaves out measurements but keeps the first and the latest', () => {
  const list = Array.from({ length: 480 }, (_, n) => ({ n }))
  const kept = thinned(list)
  assert.equal(kept[0]?.n, 0)
  assert.equal(kept.at(-1)?.n, 479)
  assert.ok(kept.length <= 120 && kept.length >= 90, String(kept.length))
  assert.equal(thinned(list.slice(0, 5)).length, 5)
  assert.deepEqual(thinned([]), [])
})

await test('work pays off on an important topic with a weak share, by answers and by searches', () => {
  const row = (
    topic: string | null,
    answers: number,
    share: number | null,
    searches: number | null,
  ) => ({
    ...{ topic, answers, share },
    demand: { searches },
  })
  const rows = [
    row('Beete', 60, 10, 100),
    row('Balkon', 10, 10, 900),
    row('Rosen', 40, 24, 900),
    row('Kübel', 10, 5, null),
    row('Neu', 60, null, 900),
    row(null, 200, 0, null),
  ]
  const of = stakes(rows, 30)
  assert.deepEqual(rows.map(of), [
    ['answers'],
    ['searches'],
    // Exactly a fifth below the average counts as weak.
    ['answers', 'searches'],
    [],
    [],
    [],
  ])
  // A little below the average is no reason, and neither is a share nobody can compare.
  assert.deepEqual(stakes(rows, 29)(row('Rosen', 40, 24, 900)), [])
  assert.deepEqual(rows.map(stakes(rows, null)), [[], [], [], [], [], []])
  // Without any known volume only the answers decide.
  const silent = [row('Beete', 60, 10, null), row('Balkon', 20, 40, null)]
  assert.deepEqual(silent.map(stakes(silent, 30)), [['answers'], []])
})
