// Stored values of one town in the keyword database and in a keyword search.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { CandidateQuery } from '@crawlfoundry/contracts/keyword-discovery'
import { Filter, importLimit, rangeSteps } from '@crawlfoundry/contracts/keywords'
import { importKeywords, keywordSpread, library } from '@crawlfoundry/core'
import { localVolumePhrase } from '@crawlfoundry/contracts/local-volume'
import { buyLocalVolume, quoteLocalVolume } from '@crawlfoundry/core/local-volume'
import { setup, type TestSystem } from '../setup.ts'
import { code, world } from './keyword-discovery-fixture.ts'
import {
  account,
  ask,
  consent,
  opened,
  row,
  run,
  soon,
  supplier,
  town,
  towns,
} from './local-volume-fixture.ts'

const at = Date.UTC(2026, 11, 20)
const course = [70, 90, 110].map((volume, i) => ({ month: `2026-0${i + 1}-01`, volume }))
async function store(
  t: TestSystem,
  site: string,
  key: string,
  value: {
    outcome?: string
    volume?: number
    cpc?: number
    place?: number
    trend?: typeof course
  } = {},
) {
  const has = value.volume !== undefined
  await t.admin.query(
    `INSERT INTO data.local_volume(workspace_id,market,language,place,key,outcome,volume,competition,cpc_minor,trend,
       series_key,phrase_key,measured_at,order_id)
     VALUES ($1,'DE','de',$2,$3,$4,$5::bigint,$6::smallint,$7::integer,$8::jsonb,
       CASE WHEN $5::bigint IS NOT NULL THEN data.volume_series($5::bigint,$7::integer,$6::integer,$8::jsonb) END,
       data.volume_phrase($3,'de'),$9,$10)`,
    [
      site,
      value.place ?? town,
      key,
      value.outcome ?? (has ? 'value' : 'none'),
      value.volume ?? null,
      has ? 71 : null,
      value.cpc ?? null,
      JSON.stringify(has ? (value.trend ?? course) : []),
      at,
      randomUUID(),
    ],
  )
}

await test('the keyword database reads, filters and sums one town', async (suite) => {
  await using t = await setup()
  await towns(t)
  const { a, b, owner, other } = t.fixture
  const add = (phrases: string[], device: 'desktop' | 'mobile' = 'desktop') =>
    importKeywords(t.app, owner, a, {
      entries: phrases.map((phrase) => ({ phrase, topic: null })),
      tracked: false,
      maximumCents: 0,
      source: 'manual',
      list: null,
      market: 'DE',
      language: 'de',
      engine: 'google',
      device,
      location: null,
    })
  await add(['zahnarzt münchen', 'münchen zahnarzt', 'implantat', 'bleaching', 'prothese', 'krone'])
  // The same keyword on another device shares its one stored value.
  await add(['implantat'], 'mobile')
  await store(t, a, 'zahnarzt münchen', { volume: 90, cpc: 420 })
  await store(t, a, 'münchen zahnarzt', { volume: 90, cpc: 420 })
  await store(t, a, 'implantat', { volume: 40, cpc: 900 })
  await store(t, a, 'bleaching', { volume: 0 })
  await store(t, a, 'prothese', { outcome: 'omitted' })
  await store(t, a, 'krone', { volume: 7777, place: town + 1 })
  await store(t, b, 'krone', { volume: 8888 })
  const read = (more: object = {}) =>
    library(
      t.app,
      owner,
      a,
      Filter.parse({
        page: 1,
        order: 'localVolume',
        desc: true,
        market: 'DE',
        language: 'de',
        place: town,
        ...more,
      }),
    )
  const names = async (more: object) => (await read(more)).items.map((row) => row.phrase).sort()

  await suite.test('every row names its state, another town or website never answers', async () => {
    const page = await read()
    const local = (phrase: string) => page.items.find((row) => row.phrase === phrase)?.local
    assert.equal(local('zahnarzt münchen')?.volume, 90)
    assert.equal(local('zahnarzt münchen')?.shared, 1)
    assert.deepEqual(local('implantat')?.cpc, { minor: 900, currency: 'USD' })
    assert.deepEqual([local('bleaching')?.state, local('bleaching')?.volume], ['value', 0])
    assert.deepEqual([local('prothese')?.state, local('prothese')?.volume], ['omitted', null])
    assert.deepEqual([local('krone')?.state, local('krone')?.volume], ['open', null])
    // Rows without a value come last in both directions.
    assert.equal(page.items.at(-1)?.local?.volume, null)
    assert.equal((await read({ desc: false })).items.at(-1)?.local?.volume, null)
  })

  await suite.test('the total counts shared values and devices once', async () => {
    const { local } = await read()
    assert.equal(local?.place?.code, town)
    assert.equal(local.volume, 90 + 40 + 0)
    assert.deepEqual(local.states, { value: 5, none: 0, omitted: 1, open: 1, refused: 0 })
    assert.equal(local.since, at)
    // Three distinct units covering five keyword rows.
    assert.deepEqual(
      local.demand.map((d) => d.counted),
      course.map(() => 5),
    )
    assert.deepEqual(
      local.demand.map((d) => d.volume),
      course.map((d) => d.volume * 3),
    )
    assert.equal((await read({ localMin: 50 })).local?.volume, 90)
  })

  await suite.test('filters combine with the page and leave the national answer alone', async () => {
    assert.deepEqual(await names({ localState: 'open' }), ['krone'])
    assert.deepEqual(await names({ localMin: 0, localMax: 0 }), ['bleaching'])
    assert.deepEqual(await names({ localMin: 41 }), ['münchen zahnarzt', 'zahnarzt münchen'])
    // The bars of the filter dialog count the rows of the town, one without a value stays apart.
    const spread = await keywordSpread(t.app, owner, a, {
      filter: { market: 'DE', language: 'de', place: town },
      field: 'local',
    })
    const bar = (volume: number) => spread.counts[rangeSteps.local.findLastIndex((n) => n <= volume)]
    assert.deepEqual([bar(0), bar(40), bar(90), spread.missing], [1, 2, 2, 2])
    const plain = await library(t.app, owner, a, Filter.parse({ page: 1, order: 'volume', desc: true }))
    assert.equal(plain.items.length, 7)
    assert.equal('local' in plain, false)
    assert.ok(plain.items.every((row) => !('local' in row)))
  })

  await suite.test(
    'a selection by filter buys missing values only, a stranger gets nothing',
    async () => {
      const config = account(t)
      const filter = { market: 'DE' as const, language: 'de' as const, place: town }
      const quote = await quoteLocalVolume(
        t.app,
        owner,
        a,
        ask([], { source: { kind: 'filter', filter } }),
        config,
      )
      assert.equal(quote.ordered, 1)
      const { ids } = await add(['fremde auswahl'])
      assert.equal(
        await code(() =>
          quoteLocalVolume(t.app, other, b, ask([], { source: { kind: 'ids', ids } }), config),
        ),
        'not_found',
      )
      assert.ok(
        ['not_found', 'forbidden'].includes(
          await code(() =>
            library(t.app, other, a, Filter.parse({ page: 1, order: 'volume', desc: true })),
          ),
        ),
      )
    },
  )

  await suite.test('an older series leaves current shared demand intact', async () => {
    await add(['alter wert'])
    await store(t, a, 'alter wert', { volume: 50, trend: [{ month: '2024-12-01', volume: 500 }] })
    const { local } = await read()
    assert.ok(local)
    assert.equal(local.volume, 180)
    assert.deepEqual(
      local.demand,
      course.map(({ month, volume }) => ({ month, volume: volume * 3, counted: 5 })),
    )
  })
  await suite.test('a stored series stops at the original request month', async () => {
    await add(['später'])
    await store(t, a, 'später', {
      volume: 50,
      trend: [...course, { month: '2027-01-01', volume: 990 }],
    })
    const page = await read()
    const saved = page.items.find((row) => row.phrase === 'später')?.local
    assert.partialDeepStrictEqual(saved, { volume: 50, trend: course })
    assert.deepEqual(
      page.local?.demand.map((d) => d.month),
      course.map((d) => d.month),
    )
  })
})

await test('keywords nobody can request never count as open, a dropped town keeps its name', async () => {
  await using t = await setup()
  await towns(t)
  const { a, owner } = t.fixture
  const words = 'eins 2 3 4 5 6 7 8 9 10 11'
  await importKeywords(t.app, owner, a, {
    entries: ['krone', 'marke™', '50% rabatt', 'x'.repeat(81), words, 'c++ kurs'].map((phrase) => ({
      phrase,
      topic: null,
    })),
    ...{ tracked: false, maximumCents: 0, source: 'manual', list: null },
    ...{ market: 'DE', language: 'de', engine: 'google', device: 'desktop', location: null },
  })
  const filter = { market: 'DE' as const, language: 'de' as const, place: town }
  const read = (more: object = {}) =>
    library(t.app, owner, a, Filter.parse({ page: 1, order: 'volume', desc: true, ...filter, ...more }))
  const page = await read()
  assert.deepEqual([page.local?.states.open, page.local?.states.refused], [2, 4])
  // The database draws the same line as the rule of the contract.
  for (const item of page.items)
    assert.equal(item.local?.state, localVolumePhrase(item.phrase) ? 'open' : 'refused', item.phrase)
  const missing = { kind: 'filter' as const, filter: { ...filter, localState: 'open' as const } }
  const quote = await quoteLocalVolume(t.app, owner, a, ask([], { source: missing }), account(t))
  assert.deepEqual([quote.ordered, quote.refused, quote.rest], [2, 0, 0])

  await store(t, a, 'krone', { volume: 40 })
  await t.admin.query('UPDATE data.market_place SET retired_at=$2 WHERE code=$1', [town, at])
  const { local } = await read()
  assert.deepEqual([local?.place?.code, local?.retired, local?.volume], [town, true, 40])
  assert.equal(
    await code(() => quoteLocalVolume(t.app, owner, a, ask([], { source: missing }), account(t))),
    'not_found',
  )
})

await test('more than one order holds is bought in parts, the rest is named', async () => {
  await using t = await setup()
  await towns(t)
  const { a, owner } = t.fixture
  for (let from = 0; from < 1003; from += importLimit)
    await importKeywords(t.app, owner, a, {
      entries: Array.from({ length: Math.min(importLimit, 1003 - from) }, (_, i) => ({
        phrase: `viele ${from + i}`,
        topic: null,
      })),
      ...{ tracked: false, maximumCents: 0, source: 'manual', list: null },
      ...{ market: 'DE', language: 'de', engine: 'google', device: 'desktop', location: null },
    })
  const filter = { market: 'DE' as const, language: 'de' as const, place: town }
  // Preview, purchase and order belong to one configuration.
  const config = account(t)
  const quote = (more: object) =>
    quoteLocalVolume(
      t.app,
      owner,
      a,
      ask([], { source: { kind: 'filter', filter: { ...filter, ...more } } }),
      config,
    )
  const part = await quote({ localState: 'open' })
  assert.deepEqual([part.ordered, part.rest], [1000, 3])
  assert.equal(await code(() => quote({})), 'limit_reached')

  // The answer of the first part gets lost. Only its own keywords wait for the receipt.
  const { id } = await buyLocalVolume(t.app, owner, a, consent(part), config)
  await using shop = await opened(t)
  await soon(t)
  await run(shop.worker, config, supplier(() => Promise.reject(new Error('gone'))).send).processOrder(id)
  assert.equal((await row(t, id))?.state, 'unresolved')
  const next = await quote({ localState: 'open' })
  assert.deepEqual([next.ordered, next.waiting, next.rest], [3, 1000, 0])
  assert.equal(next.waitingPhrases.length, 20)

  // The national order offered in the matrix counts only keywords it may contain.
  await importKeywords(t.app, owner, a, {
    entries: [{ phrase: 'aaa vor ort', topic: null }],
    ...{ tracked: false, maximumCents: 0, source: 'manual', list: null },
    ...{ market: 'DE', language: 'de', engine: 'google', device: 'desktop' },
    location: 'Munich,Bavaria,Germany',
  })
  const count = async (focus: 'missing' | 'buyable') =>
    (await library(t.app, owner, a, Filter.parse({ page: 1, order: 'phrase', desc: false, focus })))
      .total
  assert.deepEqual([await count('missing'), await count('buyable')], [1004, 1003])
})

await test('a keyword search shows, sorts, exports and buys the town of its country', async () => {
  await using t = await setup()
  await towns(t)
  await using w = await world(t)
  const { a, b, org, owner, other } = t.fixture
  const id = randomUUID()
  const now = Date.now()
  await t.admin.query(
    `INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,
       created_by,created_at,updated_at) VALUES($1,$2,$3,1,'["zahnarzt"]','DE','de','{base}',$4,$5,$5)`,
    [id, a, org, owner.subject, now],
  )
  // The folded key of a candidate differs from the stored key of a town.
  await t.admin.query(
    `INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,sources,provenance,created_at)
     VALUES ($1,$2,'zahnarzt munchen','Zahnarzt München',2,'{seed}','[]',$3),
       ($1,$2,'implantat','Implantat',1,'{autocomplete}','[]',$3),
       ($1,$2,'krone','Krone',1,'{autocomplete}','[]',$3),
       ($1,$2,'rabatt 50','50% Rabatt',2,'{autocomplete}','[]',$3)`,
    [id, a, now],
  )
  await store(t, a, 'zahnarzt münchen', { volume: 90, cpc: 420 })
  await store(t, a, 'implantat', { volume: 40, cpc: 900 })
  await store(t, b, 'krone', { volume: 8888 })
  const read = (query: object) => w.discovery.candidates(owner, a, 1, query)

  const page = await read({ place: town, sort: 'local' })
  assert.deepEqual(
    page.rows.map((row) => [row.phrase, row.local?.state, row.local?.volume]),
    [
      ['Zahnarzt München', 'value', 90],
      ['Implantat', 'value', 40],
      ['Krone', 'open', null],
      ['50% Rabatt', 'refused', null],
    ],
  )
  assert.deepEqual([page.local?.place?.code, page.local?.open, page.local?.since], [town, 1, at])
  assert.equal((await read({ place: town, sort: 'localCpc' })).rows[0]?.phrase, 'Implantat')
  assert.deepEqual((await read({ place: town, onlyOpen: true })).rows.map((row) => row.phrase).sort(), [
    '50% Rabatt',
    'Krone',
  ])
  const plain = await read({})
  assert.equal(plain.local, undefined)
  assert.ok(plain.rows.every((row) => !('local' in row)))

  const [head = '', ...lines] = (
    await w.discovery.exportCsv(owner, a, 1, { place: town, sort: 'local' })
  ).split('\n')
  assert.ok(head.trim().endsWith('local_place,local_volume,local_state,local_cpc_usd,local_at'))
  assert.match(lines[0] ?? '', /90,"?value"?,4\.2/)
  assert.equal((await w.discovery.exportCsv(owner, a, 1, {})).includes('local_'), false)

  const config = account(t)
  const run = { kind: 'run' as const, run: 1, filter: CandidateQuery.parse({ place: town }) }
  const quote = await quoteLocalVolume(t.app, owner, a, ask([], { source: run }), config)
  assert.deepEqual([quote.ordered, quote.refused, quote.refusedPhrases], [1, 1, ['50% Rabatt']])
  // With nothing left to buy the preview says why, instead of "not found".
  const rest = { ...run, filter: CandidateQuery.parse({ place: town, exact: 'rabatt 50' }) }
  const nothing = await quoteLocalVolume(t.app, owner, a, ask([], { source: rest }), config)
  assert.deepEqual([nothing.ordered, nothing.refused, nothing.offer], [0, 1, null])
  // A run of another language and a run of another website answer alike.
  for (const refused of [
    () => quoteLocalVolume(t.app, owner, a, ask([], { source: run, language: 'en' }), config),
    () => quoteLocalVolume(t.app, other, b, ask([], { source: run }), config),
  ])
    assert.equal(await code(refused), 'not_found')
})
