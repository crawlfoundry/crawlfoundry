import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BulkFilter, Filter, SavedViewState, SerpType } from '@crawlfoundry/contracts/keywords'
import { serpNames } from '@crawlfoundry/contracts/shared-reports'
import { searchSchema } from '../../apps/web/src/context.ts'
import { keywordLibraryMessages } from '../../apps/web/src/keyword-library-messages.ts'
import {
  cleared,
  filterKeys,
  inCell,
  inQuadrant,
  lastPage,
  fromView,
  readRange,
  readState,
  selection,
  toView,
  writeRange,
} from '../../apps/web/src/keyword-library-state.ts'
import { joinMany, manyAddress, manyValue, readMany } from '../../apps/web/src/rankings-data.ts'

const address = {
  kbIntent: 'commercial,unknown',
  kbPriority: 'high,none',
  kbTopic: manyAddress([null, 'Garten | Haus', '100 % Wolle']),
  kbPosition: '4-10',
  kbVolume: '100-',
  kbDifficulty: '-49',
  kbCpc: '50-250',
  kbPotential: '100-',
  kbMomentum: '-20--1',
  kbCompetition: '0-33',
  kbAi: '50-',
}
await test('ranges in the address keep open ends and signs', () => {
  assert.deepEqual(readRange('10-20'), { min: 10, max: 20 })
  assert.deepEqual(readRange('10-'), { min: 10, max: undefined })
  assert.deepEqual(readRange('-20'), { min: undefined, max: 20 })
  assert.deepEqual(readRange('-20--5'), { min: -20, max: -5 })
  assert.deepEqual(readRange('--1'), { min: undefined, max: -1 })
  assert.deepEqual(readRange('20-10'), { min: 10, max: 20 })
  assert.deepEqual(readRange('none'), { min: undefined, max: undefined })
  for (const [min, max] of [
    [-20, -5],
    [null, -1],
    [0, 0],
    [5, null],
  ] as const)
    assert.deepEqual(readRange(writeRange(min, max)), { min: min ?? undefined, max: max ?? undefined })
  assert.equal(writeRange(null, undefined), undefined)
})
await test('names with a separator stay one name', () => {
  const names = [null, 'Garten | Haus', '100 % Wolle', '50%7C']
  assert.deepEqual(readMany(manyAddress(names)), names)
  assert.equal(manyAddress([]), undefined)
})
await test('topic choices keep a literal tilde separate from the old empty selection', () => {
  const topics = [null, '~', '%7E', 'A|B', 'A~B']
  assert.deepEqual(readMany(joinMany(topics.map(manyValue))), topics)
  assert.deepEqual(readMany('~|%257E|A%7CB|A~B'), [null, '%7E', 'A|B', 'A~B'])
})
await test('the address becomes a filter the server accepts', () => {
  const { filter } = readState(address, '', 10)
  assert.equal(Filter.safeParse(filter).success, true)
  assert.equal(BulkFilter.safeParse(selection(filter)).success, true)
  assert.deepEqual(selection(filter), {
    intents: ['commercial', 'unknown'],
    priorities: ['high', 'none'],
    topics: [null, 'Garten | Haus', '100 % Wolle'],
    positionMin: 4,
    positionMax: 10,
    volumeMin: 100,
    difficultyMax: 49,
    cpcMin: 50,
    cpcMax: 250,
    potentialMin: 100,
    momentumMin: -20,
    momentumMax: -1,
    competitionMin: 0,
    competitionMax: 33,
    aiRequestsMin: 50,
  })
  // Typed by hand: values outside the limits are pulled in instead of refused.
  const odd = readState({ kbPosition: '0-900', kbCompetition: '-400', kbIntent: 'nonsense' }, '', 10)
  assert.equal(Filter.safeParse(odd.filter).success, true)
  assert.deepEqual(selection(odd.filter), { positionMin: 1, positionMax: 100, competitionMax: 100 })
  assert.equal(readState({ kbPosition: 'none' }, '', 10).filter.positionBand, 'unranked')
})
await test('a saved view brings every filter back, older views too', () => {
  for (const search of [address, { kbPosition: 'none' }]) {
    const view = SavedViewState.parse(toView(readState(search, '', 10), ''))
    const again = fromView('Chancen', view)
    const kept = Object.fromEntries(filterKeys.map((key) => [key, again[key]]))
    assert.deepEqual(kept, { ...cleared(filterKeys), ...search })
  }
  const old = SavedViewState.parse({
    order: 'volume',
    desc: true,
    columns: 'standard',
    mode: 'table',
    intent: 'commercial',
    topicState: 'unassigned',
    priority: 'low',
    volumeMin: 100,
  })
  const search = fromView('Alt', old)
  assert.equal(search.kbIntent, 'commercial')
  assert.equal(search.kbTopic, '~')
  assert.equal(search.kbPriority, 'low')
  assert.equal(search.kbVolume, '100-')
})

await test('matrix selection intersects the original filter without changing it', () => {
  const filter = readState(address, '', 25).filter
  const selected = inQuadrant(filter, 'quick', { volume: 60, difficulty: 60 })
  assert.equal(selected.volumeMin, 100)
  assert.equal(selected.difficultyMax, 49)
  assert.deepEqual(inQuadrant(filter, 'big', { volume: 150, difficulty: 20 }), {
    ...filter,
    volumeMin: 150,
    difficultyMin: 20,
  })
  assert.equal(filter.volumeMin, 100)
})
await test('matrix cells share no boundary and include the last endpoint', () => {
  assert.equal(inCell(0, [1, 2, 4], 0), true)
  assert.equal(inCell(50, [0, 50, 100], 0), false)
  assert.equal(inCell(50, [0, 50, 100], 1), true)
  assert.equal(inCell(100, [0, 50, 100], 1), true)
})
await test('pages follow a smaller result or larger page after the response', () => {
  assert.equal(lastPage(3, 25, undefined), 3)
  assert.equal(lastPage(3, 25, 50), 2)
  assert.equal(lastPage(3, 50, 50), 1)
  assert.equal(lastPage(3, 50, 0), 1)
})

await test('both result type choices survive selection, saved views and clearing', () => {
  for (const type of SerpType.options) {
    assert.ok(serpNames[type] || Object.hasOwn(keywordLibraryMessages, 'klSerp_' + type), type)
    assert.equal(searchSchema.parse({ kbSerp: 'with-' + type }).kbSerp, 'with-' + type)
  }
  assert.equal(searchSchema.parse({ kbSerp: 'without-unknown' }).kbSerp, undefined)
  for (const kbSerp of ['with-ai_overview', 'without-ai_overview'] as const) {
    const state = readState({ kbSerp }, '', 10)
    const serp = { type: 'ai_overview', present: kbSerp === 'with-ai_overview' }
    assert.deepEqual(BulkFilter.parse(selection(state.filter)).serp, serp)
    const view = SavedViewState.parse(toView(state, ''))
    const search = fromView('Google', view)
    assert.equal(search.kbSerp, kbSerp)
    assert.equal(readState({ ...search, ...cleared(filterKeys) }, '', 10).filter.serp, undefined)
  }
})

await test('question filters survive saving, reopening and clearing', () => {
  for (const kbQuestion of ['yes', 'no'] as const) {
    const state = readState({ kbQuestion }, '', 10)
    const view = SavedViewState.parse(toView(state, ''))
    const search = fromView('Fragen', view)
    assert.equal(search.kbQuestion, kbQuestion)
    assert.equal(selection(state.filter).question, kbQuestion === 'yes')
    assert.equal(readState({ ...search, ...cleared(filterKeys) }, '', 10).filter.question, undefined)
  }
})
