import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CandidateKey } from '@crawlfoundry/contracts/keyword-discovery'
import {
  broaderTerm,
  demandOf,
  groupStep,
  linesOf,
  mainGroup,
  morePages,
  sameQuestion,
  sortQuestions,
  topicOf,
  withoutNumbers,
  type Group,
  type Groups,
  type Question,
  type Similar,
} from '../../apps/web/src/visibility-find-rows.ts'

// Undefined: nobody asked for a number yet. Null: there is none.
const similar = (key: string, volume?: number | null): Similar => ({
  ...{ key: CandidateKey.parse(key), phrase: key, words: 1, question: null, topic: null },
  ...{ sources: ['questions'], provenance: [], saved: false, position: null, createdAt: 1 },
  opportunity: null,
  metrics:
    volume === undefined
      ? null
      : {
          ...{ volume, difficulty: null, competition: null, cpc: null, intent: null },
          ...{ trend: [], measuredAt: 1 },
        },
})
const question = (
  key: string,
  group: Group,
  volume?: number | null,
  variants: Similar[] = [],
): Question => ({ ...similar(key, volume), group, variants })
const none: Groups = { demand: 0, unknown: 0, low: 0, unrelated: 0 }
const view = {
  ...{ by: undefined, only: false, open: new Set<Group>(), unfolded: new Set<string>() },
  ...{ shown: {}, locale: 'de' },
}

await test('questions with demand are the list and every other group stays closed below', () => {
  const rows = [
    question('was kostet ein kran', 'demand', 90, [similar('was kostet kran', 40)]),
    question('wie lange', 'unknown'),
    question('warum nicht', 'low', 0),
  ]
  const groups = { ...none, demand: 1, unknown: 1, low: 1 }
  const ids = (change: object) => linesOf({ rows, groups, ...view, ...change }).map((line) => line.id)
  assert.deepEqual(ids({}), ['was kostet ein kran', 'group:unknown', 'group:low'])
  assert.deepEqual(ids({ only: true }), ['was kostet ein kran'])
  assert.deepEqual(ids({ open: new Set(['low']) }), [
    ...['was kostet ein kran', 'group:unknown', 'group:low', 'warum nicht'],
  ])
  const [first, under] = linesOf({ rows, groups, ...view, unfolded: new Set(['was kostet ein kran']) })
  assert.ok(first?.kind === 'question' && under?.kind === 'question')
  // Similar wordings are counted, their figures are not added up.
  assert.deepEqual([first.similar, first.row.metrics?.volume, under.under], [1, 90, first.id])
  // Before any number is known, the questions without one are the list.
  assert.equal(mainGroup({ ...none, unknown: 3, low: 2 }), 'unknown')
  assert.equal(mainGroup({ ...none, unrelated: 2 }), undefined)
})

await test('a long group shows its first questions and loads what the list and its price need', () => {
  const rows = Array.from({ length: 60 }, (_, i) => question(`frage ${i}`, 'demand', 100 - i))
  const groups = { ...none, demand: 60 }
  const lines = linesOf({ rows, groups, ...view })
  assert.deepEqual(
    [lines.length, lines.at(-1)],
    [...[groupStep + 1, { kind: 'more', id: 'more:demand', group: 'demand', left: 10 }]],
  )
  assert.equal(linesOf({ rows, groups, ...view, shown: { demand: 100 } }).length, 60)
  const many = { demand: 5, unknown: 10, low: 20, unrelated: 40 }
  const pages = (...open: Group[]) =>
    morePages(many, new Set(open), 10).map(({ questionGroups, page }) => [...questionGroups, page])
  // The first page of the leading groups is there already, and a closed group costs no request.
  assert.deepEqual(pages(), [['demand', 'unknown', 2]])
  assert.deepEqual(pages('low', 'demand'), [
    ['demand', 'unknown', 2],
    ['low', 1],
    ['low', 2],
  ])
})

await test('searches, AI requests and citations each show demand and never mix', () => {
  const asked = { engine: 'chatgpt', estimate: 40, observedAt: 1 } as const
  const cited = [{ engine: 'google', place: 2, observedAt: 1 } as const]
  const of = (volume?: number | null, more: Partial<Similar> = {}) =>
    demandOf({ ...similar('frage', volume), ...more })
  assert.deepEqual(
    [of(10, { aiRequests: asked }), of(0, { aiRequests: asked }), of(undefined, { citations: cited })],
    ['searched', 'asked', 'cited'],
  )
  assert.deepEqual([of(), of(null), of(0)], ['unknown', 'unknown', 'low'])
  const rows = [
    { ...question('viele suchen', 'demand', 900), aiRequests: null },
    { ...question('viele anfragen', 'demand', 5), aiRequests: asked },
  ]
  assert.deepEqual(
    sortQuestions(rows, '-ai', 'de').map((row) => row.key),
    ['viele anfragen', 'viele suchen'],
  )
})

await test('unknown values sort last in both directions', () => {
  const rows = [question('b', 'demand', 10), question('c', 'demand', null), question('a', 'demand', 30)]
  const keys = (by: Parameters<typeof sortQuestions>[1]) =>
    sortQuestions(rows, by, 'de').map((row) => row.key)
  assert.deepEqual(keys('volume'), ['b', 'a', 'c'])
  assert.deepEqual(keys('-volume'), ['a', 'b', 'c'])
  assert.deepEqual(keys('question'), ['a', 'b', 'c'])
  assert.deepEqual(keys(undefined), ['b', 'c', 'a'])
})

await test('numbers are bought for questions of the topic that have none yet', () => {
  const rows = [
    question('mit zahl', 'demand', 5, [similar('ähnlich')]),
    question('ohne', 'unknown'),
    question('geprüft', 'low', 0),
    question('fremd', 'unrelated'),
  ]
  assert.deepEqual(withoutNumbers(rows), ['ohne', 'ähnlich'])
})

await test('one question is the same in every spelling and a topic has a broader word', () => {
  const place = { market: 'DE', language: 'de' }
  assert.equal(sameQuestion(place, 'Was kostet ein Kran?'), sameQuestion(place, 'was kostet ein kran'))
  assert.notEqual(
    sameQuestion(place, 'was kostet ein kran'),
    sameQuestion({ ...place, market: 'AT' }, 'was kostet ein kran'),
  )
  const run = (...seeds: string[]) => ({ seeds, language: 'de' as const })
  assert.equal(topicOf(run('Kran', 'Bagger'), 'wo gibt es einen bagger'), 'Bagger')
  assert.equal(topicOf(run('Kran', 'Bagger'), 'was kostet das'), undefined)
  assert.equal(broaderTerm(run('Kran mieten')), 'Kran')
  assert.equal(broaderTerm(run('LED tauschen')), 'LED')
  assert.equal(broaderTerm(run('der Kran')), 'Kran')
  assert.equal(broaderTerm(run('Kran')), undefined)
  assert.equal(broaderTerm(run('Was kostet ein Kran?')), undefined)
})
