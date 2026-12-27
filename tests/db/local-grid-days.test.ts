import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DocumentId, type AreaMeasurement } from '@crawlfoundry/contracts/documents'
import { normalize } from '@crawlfoundry/contracts/keywords'
import {
  areaNowService,
  importKeywords,
  openLocalTask,
  readLocalDays,
  readLocalRivals,
  readLocalSummary,
  storeDocument,
  suggestLocalKeywords,
  trashService,
} from '@crawlfoundry/core'
import { areaFixture } from '../area-fixture.ts'
import { mapsFixture } from '../maps-fixture.ts'
import { storeMaps } from '../maps-store.ts'
import { setup, type TestSystem } from '../setup.ts'
import { at, minute, morning, selfhost, single } from './area-run-fixture.ts'
import { keyword, market, save } from './market-lists-fixture.ts'

const days = { from: '2026-03-01', to: '2026-03-31', surface: 'organic' as const }
const when = (day: number) => Date.UTC(2026, 2, day, 12)
async function store(t: TestSystem, body: AreaMeasurement) {
  const { owner, a } = t.fixture
  const draft = { id: DocumentId.parse(randomUUID()), title: 'Mitte', version: null, body }
  return (await storeDocument(t.app, owner, a, { ...draft, maximumCents: 0 })).id
}

await test('open grids include completed documents, polls and unanswered points', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const grid = await t.start({ ...single, keywords: ['garden', 'roses'] }, 1)
  t.supplier.ready = true
  await at(morning + minute, t.setClock, () => t.tick(3))
  const polled = [
    { point: { urls: ['https://other.example/'] } },
    { point: null },
    null,
    { point: { urls: ['https://shop.garten.example/'] } },
  ]
  await t.admin.query('UPDATE jobs.area_run SET polled=$2 WHERE schedule_id=$1', [
    grid,
    JSON.stringify(polled),
  ])
  const now = areaNowService(t.app, t.service)
  const { run } = await now.read(t.owner, t.a, { grid })
  assert.equal(run?.done, 12)
  assert.equal(run?.points?.length, 18)
  assert.deepEqual(
    run?.points?.slice(8, 13).map((p) => [p.keyword, p.index, p.state, p.rank]),
    [
      [0, 8, 'found', 1],
      [1, 0, 'outside', null],
      [1, 1, 'gap', null],
      [1, 2, 'pending', null],
      [1, 3, 'found', 1],
    ],
  )
  await assert.rejects(now.read(t.owner, t.b, { grid }), { code: 'not_found' })
  await assert.rejects(now.read(t.other, t.a, { grid }))
  assert.equal(t.supplier.posts, 2)
})

await test('the confirmed subset pays for one run and leaves the scheduled keywords alone', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start({ ...single, keywords: ['garden', 'roses'] }, 2)
  const { item } = await t.service.read(t.owner, t.a, id)
  const now = areaNowService(t.app, t.service)
  const choice = { id, version: item.version, keywords: ['roses'], devices: single.devices }
  const input = { ...choice, centerConfirmed: true as const }
  await assert.rejects(now.preview(t.owner, t.a, { ...input, keywords: ['other'] }), {
    code: 'invalid_request',
  })
  const quote = await now.preview(t.owner, t.a, input)
  assert.deepEqual([quote.unitCount, quote.maximumRuns, t.supplier.posts], [9, 1, 0])
  const offer = {
    ...choice,
    confirmed: true as const,
    offerId: quote.offerId!,
    priceVersion: quote.priceVersion!,
    maximumCents: quote.maximumCents!,
    totalCents: quote.totalCents!,
    externalUsd: quote.externalUsd,
    totalExternalUsd: quote.totalExternalUsd,
  }
  await assert.rejects(now.measure(t.owner, t.a, { ...offer, keywords: ['garden'] }), {
    code: 'conflict',
  })
  await now.measure(t.owner, t.a, offer)
  t.supplier.ready = true
  await at(morning - 180 * minute, t.setClock, () => t.tick(6))
  const { run } = await now.read(t.owner, t.a, { grid: id })
  assert.deepEqual([run?.keywords, run?.chargedUsd, t.supplier.posts], [['roses'], '0.0054', 1])
  await at(morning + minute, t.setClock, () => t.tick(8))
  const scheduled = (await t.service.runs(t.owner, t.a, id)).items.find((row) => !row.once)
  assert.deepEqual([scheduled?.units, scheduled?.measurements.length], [18, 2])
})

await test('a measured day shows the newest reading of every keyword, place and device', async () => {
  await using t = await setup()
  const { a, b, owner, other } = t.fixture
  const first = areaFixture(when(2))
  const west = { ...first, market: { ...first.market, location: 'West' } }
  await store(t, { ...west, observedAt: Date.UTC(2026, 1, 20, 12) })
  await store(t, first)
  await store(t, { ...first, phrase: 'Rosen', observedAt: when(9) })
  await store(t, { ...first, phrase: ' rosen ', observedAt: when(16), radiusM: 2000 })
  await store(t, { ...west, observedAt: when(31) })
  await storeMaps(t.urls, a, [mapsFixture(when(2))])
  const read = async (query: object) =>
    (await readLocalDays(t.app, owner, a, { ...days, ...query })).items
  const mark = (rows: Awaited<ReturnType<typeof read>>) =>
    rows.map((row) =>
      [row.day.slice(8), row.keywords, row.series, row.renewed].concat(
        ...[row.figures.planned, row.keywordsChanged, row.gridChanged].map(String),
      ),
    )
  // The reading of 20 February stands for the place West until 26 March.
  assert.deepEqual(mark(await read({})), [
    ['02', 1, 2, 1, '20', 'false', 'false'],
    ['09', 2, 3, 1, '30', 'true', 'false'],
    ['16', 2, 3, 1, '30', 'false', 'true'],
    ['27', 2, 2, 0, '20', 'true', 'false'],
    ['31', 2, 3, 1, '30', 'true', 'false'],
  ])
  assert.deepEqual(mark(await read({ location: 'West' })), [['31', 1, 1, 1, '10', 'false', 'false']])
  assert.equal((await read({})).find((item) => item.day === '2026-03-27')?.validThrough, '2026-04-05')
  const [day] = await read({ location: 'Mitte' })
  assert.deepEqual(day?.figures, {
    planned: 10,
    measured: 8,
    found: 6,
    average: 4.5,
    top3: { hits: 3, eligible: 8, share: 3 / 8, reason: null },
    top10: { hits: 6, eligible: 8, share: 6 / 8, reason: null },
  })
  const { clicks } = await readLocalDays(t.app, owner, a, days)
  assert.partialDeepStrictEqual(clicks, { reason: 'not_connected', scope: null, keywords: 2, days: [] })
  const maps = await readLocalDays(t.app, owner, a, { ...days, surface: 'maps' })
  assert.equal(maps.items.length, 1)
  assert.partialDeepStrictEqual(maps.clicks, { reason: 'maps', scope: null, days: [] })
  assert.deepEqual((await readLocalDays(t.app, owner, b, days)).items, [])
  await assert.rejects(readLocalDays(t.app, other, a, days))
  assert.throws(() => readLocalDays(t.app, owner, a, { ...days, from: '2020-01-01' }))
})

await test('kept figures follow their document and the spelling of the library', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const id = await store(t, areaFixture(when(2)))
  await storeMaps(t.urls, a, [mapsFixture(when(2))])
  const kept = async () =>
    (
      await t.admin.query<Record<string, unknown>>(
        `SELECT surface,term,planned,measured,found,ranks::int,hits3,deep3,hits10,deep10 FROM data.local_figure
         WHERE workspace_id=$1 ORDER BY surface`,
        [a],
      )
    ).rows
  const [maps, organic] = await kept()
  const summary = await readLocalSummary(t.app, owner, a, { from: days.from, to: days.to })
  for (const row of [maps, organic]) {
    const figures = summary.items.find((item) => item.surface === row?.surface)?.figures
    assert.deepEqual(figures, {
      ...{ planned: row?.planned, measured: row?.measured, found: row?.found },
      top3: { hits: row?.hits3, eligible: row?.deep3 },
      top10: { hits: row?.hits10, eligible: row?.deep10 },
      average: Number(row?.ranks) / Number(row?.found),
    })
  }
  // Grids from before the table get the same figures with the upgrade.
  const sql = readFileSync('packages/database/migrations/local_grid_days.sql', 'utf8')
  const upgrade = /^INSERT INTO data\.local_figure SELECT f[^;]*;/mu.exec(sql)?.[0]
  assert.ok(upgrade)
  await t.admin.query('DELETE FROM data.local_figure')
  await t.admin.query(upgrade)
  assert.deepEqual(await kept(), [maps, organic])
  await t.admin.query(
    `UPDATE data.document SET body=replace(body::text,'garten.example/','andere.example/')::jsonb WHERE id=$1`,
    [id],
  )
  assert.equal((await kept())[1]?.found, 0)
  await t.admin.query('DELETE FROM data.document WHERE id=$1', [id])
  assert.equal((await kept()).length, 1)
  // In the trash a measurement counts on no day. It comes back with its figures.
  const back = await store(t, { ...areaFixture(when(3)), phrase: 'Baum' })
  const before = await kept()
  const bin = trashService(t.app)
  const [entry] = await bin.put(owner, a, { kind: 'local.measurement', items: [back] })
  assert.equal((await readLocalDays(t.app, owner, a, days)).items.length, 0)
  await bin.restore(owner, a, { ids: [entry!.id] })
  assert.deepEqual(await kept(), before)

  const words = [
    '  Gärtnerei\u00a0 Mitte\t',
    'STRASSE ﬁt',
    'İzmir ΟΔΟΣ',
    'cafe\u0301',
    'ｆｕｌｌ　width',
    'a\u2028b',
  ]
  const { rows } = await t.admin.query<{ word: string }>(
    'SELECT data.search_term(v) AS word FROM unnest($1::text[]) WITH ORDINALITY x(v,n) ORDER BY n',
    [words],
  )
  assert.deepEqual(
    rows.map((row) => row.word),
    words.map(normalize),
  )
})

await test('a grid with many points counts no more than one with few', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const body = areaFixture(when(2))
  const urls = (rank: number) =>
    Array.from({ length: 10 }, (_, i) =>
      i + 1 === rank ? 'https://garten.example/' : `https://other.example/${i}`,
    )
  const grid = (location: string, ranks: number[]) => ({
    ...body,
    market: { ...body.market, location },
    points: ranks.map((rank, i) => ({ lat: 52.51 + i / 1000, lon: 13.4, urls: urls(rank) })),
  })
  // Nine points: five times first. Three points: nowhere but once at the tenth place.
  await store(t, grid('Mitte', [1, 1, 1, 1, 1, 0, 0, 0, 0]))
  await store(t, grid('West', [10, 0, 0]))
  const { items } = await readLocalDays(t.app, owner, a, days)
  const [row] = items
  const share = (5 / 9 + 1 / 3) / 2
  assert.ok(Math.abs((row?.figures.top10.share ?? 0) - share) < 1e-9)
  assert.deepEqual([row?.figures.top10.hits, row?.figures.top10.eligible], [6, 12])
  const average = ((5 / 9) * 1 + (1 / 3) * 10) / (5 / 9 + 1 / 3)
  assert.ok(Math.abs((row?.figures.average ?? 0) - average) < 1e-9)
})

await test('suggestions merge all three sources before filtering and paging', async () => {
  await using t = await setup()
  const { a, b, owner, other } = t.fixture
  await store(t, areaFixture(when(3)))
  await importKeywords(t.app, owner, a, {
    ...market,
    source: 'manual',
    list: 'Shop',
    tracked: true,
    maximumCents: 0,
    entries: [
      { phrase: 'Gärtnerei', topic: null },
      { phrase: 'Rosen', topic: null },
    ],
  })
  await save(t, a, 'domainSnapshot', 1, {
    rows: [keyword('gärtnerei', 2, 9, { path: '/shop' }), keyword('Baum', 3, 5)],
  })
  const query = { list: 'Shop', limit: 1 }
  const found = await suggestLocalKeywords(t.app, owner, a, query)
  assert.equal(found.total, 2)
  assert.deepEqual(found.items, [
    {
      phrase: 'Gärtnerei',
      sources: ['rankings', 'lists', 'domain'],
      volume: 90,
      volumeReason: null,
      measured: true,
    },
  ])
  const next = await suggestLocalKeywords(t.app, owner, a, { ...query, offset: 1 })
  assert.partialDeepStrictEqual(next.items[0], { phrase: 'Rosen', measured: false, volume: null })
  const filter = { source: 'domain' as const, search: 'BAU' }
  assert.equal((await suggestLocalKeywords(t.app, owner, a, filter)).total, 1)
  assert.equal((await suggestLocalKeywords(t.app, owner, b, filter)).total, 0)
  await assert.rejects(suggestLocalKeywords(t.app, other, a, query))
})

await test('the Action Center keeps one task for the term and place across measurements', async () => {
  await using t = await setup()
  const { a, b, owner, other, reader } = t.fixture
  const hands = { reader: owner, writer: owner }
  const input = { measurementId: await store(t, areaFixture(when(2))) }
  const next = { measurementId: await store(t, areaFixture(when(3))) }
  // Two clicks at once open one task.
  const both = await Promise.all([1, 2].map(() => openLocalTask(t.app, hands, a, input)))
  assert.deepEqual(both.map(({ status }) => status).sort(), ['created', 'same'])
  const [first] = both
  assert.ok(first && both[1]?.packageId === first.packageId)
  const same = await openLocalTask(t.app, hands, a, next)
  assert.deepEqual([same.status, same.packageId], ['same', first.packageId])
  await assert.rejects(openLocalTask(t.app, hands, b, input), { code: 'not_found' })
  await assert.rejects(openLocalTask(t.app, { reader: other, writer: other }, a, input))
  await assert.rejects(openLocalTask(t.app, { reader, writer: reader }, a, input))
})

await test('portal matching checks whole domains and subdomains', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const body = areaFixture(when(2))
  body.points[0]!.urls = ['https://www.gelbeseiten.de/', 'https://notgelbeseiten.de/']
  const id = await store(t, body)
  const { rivals } = await readLocalRivals(t.app, owner, a, { id })
  assert.equal(rivals.find((row) => row.key.endsWith('notgelbeseiten.de'))?.portal, false)
  assert.equal(rivals.find((row) => row.key.replace(/^www\./, '') === 'gelbeseiten.de')?.portal, true)
})
