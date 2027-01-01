// The town in the address, in saved views, in the query of a keyword search and in the export.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CandidateQuery } from '@crawlfoundry/contracts/keyword-discovery'
import { Filter, KeywordRow, KeywordSpreadQuery, SavedViewState } from '@crawlfoundry/contracts/keywords'
import { QuoteLocalVolume } from '@crawlfoundry/contracts/local-volume'
import { searchSchema } from '../../apps/web/src/context.ts'
import { csvTable } from '../../apps/web/src/export-data.ts'
import { keywordArea } from '../../apps/web/src/export-keywords.ts'
import { candidateQuery } from '../../apps/web/src/keyword-discovery-view.ts'
import { nationalAtPlace, toEntry } from '../../apps/web/src/keyword-library-data.ts'
import {
  fromView,
  isFiltered,
  lacksNational,
  placeSearch,
  readState,
  selection,
  sortSearch,
  toView,
  withoutFilters,
} from '../../apps/web/src/keyword-library-state.ts'
import { localVolumeMessages } from '../../apps/web/src/local-volume-messages.ts'
import { newDelivery } from '../../apps/web/src/local-volume-hint.ts'
import { translator } from '../../apps/web/src/messages.ts'

const munich = 1004234
const address = { kbPlace: munich, kwMarket: 'DE', kwLanguage: 'de' } as const

await test('a new local delivery refreshes a full order list even if the count stays equal', () => {
  const before = Array.from({ length: 20 }, (_, i) => ({ id: String(i), delivered: 1 }))
  const next = [{ id: '20', delivered: 1 }, ...before.slice(0, 19)]
  assert.equal(newDelivery(before, next), true)
  assert.equal(newDelivery(next, next.toReversed()), false)
  const pending = [{ id: '20', delivered: 0 }, ...before.slice(0, 19)]
  assert.equal(newDelivery(before, pending), false)
  assert.equal(newDelivery(pending, next), true)
})

await test('a town needs its country and language, local filters need the town', () => {
  const state = readState({ ...address, kbLocal: '100-', kbLocalState: 'open' }, '', 25)
  assert.equal(state.filter.place, munich)
  assert.equal(state.filter.order, 'localVolume')
  assert.equal(state.filter.localMin, 100)
  assert.equal(state.filter.localState, 'open')
  assert.ok(Filter.safeParse(state.filter).success)

  // An address someone shortened by hand still opens the table, without the town.
  const alone = readState({ kbPlace: munich, kbLocal: '100-', kbSort: 'localCpc' }, '', 25)
  assert.equal(alone.filter.place, undefined)
  assert.equal(alone.filter.localMin, undefined)
  assert.equal(alone.filter.order, 'volume')
  assert.ok(Filter.safeParse(alone.filter).success)

  const plain = { page: 1, order: 'volume', desc: true, market: 'DE', language: 'de' }
  assert.ok(Filter.safeParse(plain).success)
  for (const more of [{ localMin: 1 }, { localState: 'open' }, { order: 'localVolume' }])
    assert.equal(Filter.safeParse({ ...plain, ...more }).success, false, JSON.stringify(more))
  assert.equal(Filter.safeParse({ page: 1, order: 'volume', desc: true, place: munich }).success, false)
})

await test('a saved view keeps the town with its country, a view without one removes it', () => {
  const state = readState({ ...address, kbLocal: '10-500', kbData: 'missing' }, '', 25)
  const view = SavedViewState.parse(toView(state, ''))
  assert.deepEqual([view.place, view.market, view.language], [munich, 'DE', 'de'])
  const opened = fromView('München', view)
  assert.deepEqual(
    [opened.kbPlace, opened.kwMarket, opened.kwLanguage, opened.kbLocal, opened.kbData],
    [munich, 'DE', 'de', '10-500', 'missing'],
  )
  // The order by the town is the standard there and stays out of the address.
  assert.equal(opened.kbSort, undefined)
  assert.equal(readState(opened, '', 25).filter.order, 'localVolume')

  const national = fromView('Standard', toView(readState({}, '', 25), ''))
  assert.ok('kbPlace' in national && 'kwMarket' in national && 'kwLanguage' in national)
  assert.deepEqual(
    [national.kbPlace, national.kwMarket, national.kwLanguage],
    [undefined, undefined, undefined],
  )
})

await test('choosing or leaving a town changes three values and drops what depends on it', () => {
  const chosen = placeSearch({ place: munich, market: 'DE', language: 'de' })
  assert.deepEqual([chosen.kbPlace, chosen.kwMarket, chosen.kwLanguage], [munich, 'DE', 'de'])
  const left = placeSearch()
  for (const key of ['kbPlace', 'kwMarket', 'kwLanguage', 'kbLocal', 'kbLocalState', 'kbSort'] as const)
    assert.ok(key in left && left[key] === undefined, key)
  const { filter } = readState({ ...chosen, ...left }, '', 25)
  assert.deepEqual([filter.place, filter.market, filter.language], [undefined, undefined, undefined])
  // Another country without a town is a filter that shows, counts and is kept by a saved view.
  const country = placeSearch({ market: 'AT', language: 'de' })
  assert.deepEqual([country.kbPlace, country.kwMarket, country.kwLanguage], [undefined, 'AT', 'de'])
  assert.deepEqual([chosen, left, country].map(isFiltered), [false, false, true])
  const plain = readState({ ...country, ...withoutFilters(country) }, '', 25).filter
  assert.deepEqual([plain.market, plain.language], [undefined, undefined])
  assert.equal('kwMarket' in withoutFilters(chosen), false)
  const saved = SavedViewState.parse(toView(readState(country, '', 25), ''))
  const opened = fromView('Österreich', saved)
  assert.deepEqual([opened.kbPlace, opened.kwMarket, opened.kwLanguage], [undefined, 'AT', 'de'])
  // The national filter is not part of the town.
  assert.equal('kbData' in left, false)
  assert.equal(sortSearch('volume', true, munich).kbSort, 'volume')
  assert.equal(sortSearch('localVolume', true, munich).kbSort, undefined)
  assert.equal(sortSearch('volume', true).kbSort, undefined)
})

await test('the address accepts a town and ignores anything else', () => {
  assert.equal(searchSchema.parse({ kbPlace: String(munich) }).kbPlace, munich)
  assert.equal(searchSchema.parse({ kbPlace: 'munich' }).kbPlace, undefined)
  assert.equal(searchSchema.parse({ kbLocal: '5' }).kbLocal, undefined)
  assert.equal(searchSchema.parse({ kbLocalState: 'later' }).kbLocalState, undefined)
})

await test('a range typed the wrong way round or too large still opens the table', () => {
  const read = (search: Parameters<typeof readState>[0]) => readState(search, '', 25).filter
  const turned = read({ ...address, kbLocal: '500-10', kbVolume: '90-5', kbDifficulty: '80-20' })
  assert.deepEqual([turned.localMin, turned.localMax], [10, 500])
  assert.deepEqual([turned.volumeMin, turned.volumeMax], [5, 90])
  assert.deepEqual([turned.difficultyMin, turned.difficultyMax], [20, 80])
  // Without the town its range means nothing, and the server would refuse it.
  assert.equal(read({ kbLocal: '10-20' }).localMin, undefined)
  assert.ok(!Filter.safeParse({ ...read({}), localMin: 10 }).success)
  assert.ok(!KeywordSpreadQuery.safeParse({ filter: {}, field: 'local' }).success)
  const town = { place: 1004234, market: 'DE', language: 'de' }
  assert.ok(KeywordSpreadQuery.safeParse({ filter: town, field: 'local' }).success)
  // The matrix and the board ask with the same town as the table.
  const { filter } = readState(
    { kbPlace: 1004234, kwMarket: 'DE', kwLanguage: 'de', kbLocal: '10-20' },
    '',
    25,
  )
  assert.partialDeepStrictEqual(selection(filter), { ...town, localMin: 10, localMax: 20 })
  const huge = read({ ...address, kbLocal: '5-99999999999999' })
  assert.ok(Filter.safeParse(huge).success)
  assert.deepEqual(
    [read({ kbVolume: '-7' }).volumeMin, read({ kbVolume: '7-' }).volumeMin],
    [undefined, 7],
  )
})

await test('a keyword with a place of its own never joins the national order of its page', () => {
  const at = Date.UTC(2026, 11, 24)
  const row = (n: number, location: string | null) =>
    KeywordRow.parse({
      ...{ id: '20000000-0000-4000-8000-00000000000' + String(n), phrase: 'begriff ' + String(n) },
      ...{ topic: null, lists: [], market: 'DE', language: 'de', device: 'desktop', engine: 'google' },
      ...{ location, tracked: false, version: 0, source: 'manual', createdAt: at, updatedAt: at },
      ...{ metrics: null, position: null, previous: null },
    })
  const page = [row(1, null), row(2, 'Munich,Bavaria,Germany'), row(3, null)]
  assert.deepEqual(
    lacksNational(page).map((r) => r.phrase),
    ['begriff 1', 'begriff 3'],
  )
  assert.deepEqual(lacksNational([row(2, 'Munich,Bavaria,Germany')]), [])
})

await test('a keyword search asks for the town only with its order', () => {
  const query = candidateQuery({ kbPlace: munich })
  assert.deepEqual([query.place, query.sort], [munich, 'local'])
  assert.equal(candidateQuery({ kbPlace: munich, kwSort: 'position' }).sort, 'position')
  assert.equal(candidateQuery({ kwSort: 'localCpc' }).sort, 'volume')
  for (const search of [{ kbPlace: munich }, { kwSort: 'local' as const }])
    assert.ok(CandidateQuery.safeParse(candidateQuery(search)).success)
  assert.equal(CandidateQuery.safeParse({ sort: 'local' }).success, false)
  assert.equal(CandidateQuery.safeParse({ onlyOpen: true }).success, false)
  const request = { market: 'DE', language: 'de', place: munich, refresh: false }
  assert.ok(
    QuoteLocalVolume.safeParse({ ...request, source: { kind: 'run', run: 3, filter: query } }).success,
  )
})

await test('the export adds the town after the national figures and never mixes them', () => {
  const at = Date.UTC(2026, 11, 24)
  const row = (phrase: string, local?: object) =>
    toEntry(
      KeywordRow.parse({
        id: '20000000-0000-4000-8000-' + String(phrase.length).padStart(12, '0'),
        phrase,
        topic: null,
        lists: [],
        market: 'DE',
        language: 'de',
        device: 'desktop',
        engine: 'google',
        location: null,
        tracked: false,
        version: 0,
        source: 'manual',
        createdAt: at,
        updatedAt: at,
        metrics: null,
        position: null,
        previous: null,
        ...(local && { local }),
      }),
    )
  const none = { volume: null, competition: null, cpc: null, trend: [], spelled: null, shared: 0 }
  const rows = [
    row('zahnarzt', {
      ...none,
      state: 'value',
      volume: 90,
      cpc: { minor: 420, currency: 'USD' },
      observedAt: at,
    }),
    row('zahnarzt notdienst', { ...none, state: 'open', observedAt: null }),
  ]
  const area = (town?: string, eurPerUsd?: string) =>
    keywordArea({ t: translator('de'), locale: 'de', domain: 'praxis.example', town, eurPerUsd })
  const plain = csvTable(area().columns, rows)[0] ?? []
  assert.equal(
    plain.some((key) => String(key).startsWith('local_')),
    false,
  )
  const columns = area('München').columns
  const [head, first, second] = csvTable(columns, rows)
  const value = (cells: typeof first, key: string) => cells?.[head?.indexOf(key) ?? -1]
  assert.deepEqual(
    ['volume', 'local_place', 'local_volume', 'local_state', 'local_cpc_usd'].map((k) =>
      value(first, k),
    ),
    [null, 'München', 90, 'value', 4.2],
  )
  assert.equal(value(first, 'local_cpc_eur'), null)
  const [ratedHead, rated] = csvTable(area('München', '0.9').columns, rows)
  assert.deepEqual(ratedHead, head)
  assert.equal(value(rated, 'local_cpc_eur'), 3.78)
  assert.equal(value(rated, 'local_cpc_usd'), 4.2)
  assert.equal(value(first, 'local_at'), new Date(at).toISOString())
  assert.deepEqual([value(second, 'local_volume'), value(second, 'local_state')], [null, 'open'])
  assert.equal(new Set(columns.map((c) => c.label)).size, columns.length)
})

await test('bought figures of a keyword with a place are national, entered ones are not', () => {
  const at = Date.UTC(2026, 11, 24)
  const saved = (location: string | null, source: 'provider' | 'manual' | null) =>
    KeywordRow.parse({
      id: '20000000-0000-4000-8000-000000000001',
      phrase: 'zahnarzt',
      topic: null,
      lists: [],
      market: 'DE',
      language: 'de',
      device: 'desktop',
      engine: 'google',
      location,
      tracked: false,
      version: 0,
      source: 'manual',
      createdAt: at,
      updatedAt: at,
      metrics: source && {
        kind: 'metrics',
        source,
        observedAt: at,
        costCents: source === 'provider' ? null : 0,
        value: { volume: 70, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
      },
      position: null,
      previous: null,
    })
  const place = 'Munich,Bavaria,Germany'
  const rows = [
    saved(place, 'provider'),
    saved(place, 'manual'),
    saved(null, 'provider'),
    saved(null, 'manual'),
    saved(place, null),
  ]
  assert.deepEqual(
    rows.map((row) => nationalAtPlace(row, row.metrics?.source)),
    [true, false, false, false, false],
  )
  const { columns } = keywordArea({ t: translator('de'), locale: 'de', domain: 'praxis.example' })
  const [head, ...cells] = csvTable(columns, rows.map(toEntry))
  assert.deepEqual(
    cells.map((line) => line[head?.indexOf('metrics_scope') ?? -1]),
    ['national', 'place', 'national', 'national', null],
  )
})

await test('both languages name the same values', () => {
  const holes = (text: string) =>
    [...new Set([...text.matchAll(/\{(\w+)[,}]/g)].map((m) => m[1]))].sort()
  for (const [key, [de, en]] of Object.entries(localVolumeMessages))
    assert.deepEqual(holes(de), holes(en), key)
})
