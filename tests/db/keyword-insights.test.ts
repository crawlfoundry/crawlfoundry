// What the saved keywords say together: the overview equals the keyword table, groups,
// history, stored result pages, overlaps and chances come from stored rows only.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addReading,
  importKeywords,
  keywordChances,
  keywordGroups,
  keywordHistory,
  keywordOverlaps,
  keywordOverview,
  library,
  modifyKeywords,
  storedPage,
} from '@crawlfoundry/core'
import { estimateClicks } from '@crawlfoundry/contracts/keyword-insights'
import { KeywordId, type Results } from '@crawlfoundry/contracts/keywords'
import { setup, type TestSystem } from '../setup.ts'
import { code, denied } from './keyword-discovery-fixture.ts'

const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const
const day = 86400000
const today = Math.floor(Date.now() / day)
const at = (daysAgo: number) => (today - daysAgo) * day + 6 * 3600000
const iso = (daysAgo: number) => new Date(at(daysAgo)).toISOString().slice(0, 10)
const month = (back: number) => {
  const date = new Date()
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - back, 1))
    .toISOString()
    .slice(0, 10)
}
// own: address and place of the pages of the website. Everything else belongs to `rivals`.
function serp(own: Record<string, number>, rivals = 'andere'): Results {
  const mine = new Map(Object.entries(own).map(([path, place]) => [place, path]))
  const results = Array.from({ length: 10 }, (_, i) => ({
    absolute: i + 1,
    organic: i + 1,
    url: mine.has(i + 1)
      ? 'https://garten.example' + mine.get(i + 1)!
      : `https://${rivals}${i}.example/x`,
    title: 'Titel ' + String(i + 1),
  }))
  return { depth: 10, results }
}
type Words = { phrase: string; topic: string | null }[]
async function garden(t: TestSystem) {
  const { a, owner } = t.fixture
  const save = (entries: Words, extra: { list?: string; tags?: string[] } = {}) =>
    importKeywords(t.app, owner, a, {
      ...market,
      source: 'manual',
      list: extra.list ?? null,
      ...(extra.tags && { tags: extra.tags }),
      tracked: false,
      maximumCents: 0,
      entries,
    }).then(({ ids }) => ids.map((id) => KeywordId.parse(id)))
  const [beet, bausatz] = await save(
    [
      { phrase: 'hochbeet kaufen', topic: 'Hochbeet' },
      { phrase: 'hochbeet bausatz', topic: 'Hochbeet' },
    ],
    { list: 'Shop', tags: ['wichtig'] },
  )
  const [erde, leer] = await save([
    { phrase: 'erde für hochbeet', topic: 'Erde' },
    { phrase: 'regenwurm', topic: null },
  ])
  const metrics = (id: KeywordId, volume: number, difficulty: number, before: number) =>
    addReading(t.app, owner, a, {
      id,
      reading: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt: at(2),
        value: {
          volume,
          difficulty,
          competition: null,
          cpc: null,
          intent: 'commercial',
          trend: [
            { month: month(2), volume: before },
            { month: month(1), volume },
          ],
        },
      },
    })
  const results = (id: KeywordId, daysAgo: number, value: Results) =>
    addReading(t.app, owner, a, {
      id,
      reading: { kind: 'serp', source: 'manual', costCents: 0, observedAt: at(daysAgo), value },
    })
  await metrics(beet!, 1000, 30, 500)
  await metrics(bausatz!, 400, 70, 400)
  await metrics(erde!, 90, 10, 100)
  await results(beet!, 9, serp({ '/hochbeet': 3 }))
  await results(beet!, 1, serp({ '/hochbeet': 5, '/ratgeber': 8 }))
  await results(bausatz!, 1, serp({ '/ratgeber': 2 }))
  await modifyKeywords(t.app, owner, a, {
    kind: 'bulk',
    input: {
      selection: { kind: 'ids', ids: [bausatz!] },
      change: { type: 'plan', targetPage: 'https://garten.example/bausatz' },
    },
  })
  return { beet: beet!, bausatz: bausatz!, erde: erde!, leer: leer! }
}

await test('overview, groups and chances use the figures of the keyword table', async () => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  await t.admin.query("UPDATE app.workspace SET domain='garten.example' WHERE id=$1", [a])
  const { beet, bausatz, erde, leer } = await garden(t)

  const table = await library(t.app, reader, a, { page: 1, order: 'volume', desc: true })
  const all = await keywordOverview(t.app, reader, a, {})
  assert.deepEqual(
    [all.total, all.tracked, all.stages, all.intents, all.demand],
    [table.total, table.tracked, table.stages, table.intents, table.demand],
  )
  assert.equal(all.figures.volume, table.summary?.volume)
  assert.equal(all.figures.difficulty, table.summary?.difficulty)
  assert.equal(all.figures.topTen, table.topTen)
  assert.deepEqual(all.movement, { up: 0, down: 1, new: 0 })
  assert.deepEqual(all.positions, { top3: 1, pos4_10: 1, pos11_20: 0, pos21_plus: 0, unranked: 2 })
  assert.deepEqual(all.open, {
    withoutVolume: 1,
    purchasable: 1,
    outdated: 0,
    withoutPosition: 2,
    withoutTopic: 1,
    withoutTargetPage: 3,
    withoutList: 2,
  })
  assert.equal(all.demandChange, 49)
  assert.deepEqual(all.coverage, { known: 3, total: 4 })
  assert.deepEqual(
    all.missing.map((gap) => gap.fields[0]),
    ['volume', 'position'],
  )
  assert.equal(all.asOf, at(1))
  assert.equal((await keywordOverview(t.app, reader, a, { filter: { topic: 'Erde' } })).total, 1)
  assert.equal((await keywordOverview(t.app, owner, b, {})).total, 0)
  await denied('other', () => keywordOverview(t.app, other, a, {}))

  const topics = await keywordGroups(t.app, reader, a, { by: 'topic', sort: '-volume' })
  assert.deepEqual(
    topics.rows.map((row) => [row.name, row.count, row.volume, row.difficulty, row.topTen]),
    [
      ['Hochbeet', 2, 1400, 50, 2],
      ['Erde', 1, 90, 10, 0],
      [null, 1, null, null, 0],
    ],
  )
  assert.deepEqual(topics.rows[0]?.best, { id: bausatz, phrase: 'hochbeet bausatz', position: 2 })
  // A smart list has no members of its own. Its rules decide.
  await modifyKeywords(t.app, owner, a, {
    kind: 'createList',
    input: {
      mode: 'smart',
      name: 'Leicht',
      rules: { match: 'all', conditions: [{ field: 'difficulty', operator: 'lte', value: 30 }] },
    },
  })
  const lists = await keywordGroups(t.app, reader, a, { by: 'list', sort: 'name' })
  assert.deepEqual(
    lists.rows.map((row) => [row.name, row.count]),
    [
      ['Leicht', 2],
      ['Shop', 2],
      [null, 1],
    ],
  )
  assert.deepEqual([lists.keywords, lists.total, lists.next], [4, 3, null])
  const tags = await keywordGroups(t.app, reader, a, { by: 'tag', limit: 1 })
  assert.deepEqual([tags.total, tags.next, tags.rows.length], [2, 1, 1])
  const pages = await keywordGroups(t.app, reader, a, { by: 'target_page', sort: 'count' })
  assert.deepEqual(
    pages.rows.map((row) => [row.name, row.count]),
    [
      ['https://garten.example/bausatz', 1],
      [null, 3],
    ],
  )

  const chances = await keywordChances(t.app, reader, a, {})
  assert.deepEqual(
    chances.rows.map((row) => [row.id, row.reasons]),
    [
      [beet, ['near_top', 'falling', 'rising_demand']],
      [erde, ['easy', 'no_page']],
      [bausatz, ['wrong_page']],
    ],
  )
  const [best] = chances.rows
  assert.deepEqual([best?.position, best?.previous, best?.demandChange], [5, 3, 100])
  assert.equal(best?.potential, estimateClicks(1000, 1))
  assert.equal(best?.chance.score, 70)
  assert.equal(chances.reasons.near_top, 1)
  const only = await keywordChances(t.app, reader, a, { reasons: ['easy'], sort: 'volume' })
  assert.deepEqual(
    only.rows.map((row) => row.id),
    [erde],
  )
  assert.ok(!chances.rows.some((row) => row.id === leer))
})

await test('history and result pages of one keyword answer per day', async () => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  await t.admin.query("UPDATE app.workspace SET domain='garten.example' WHERE id=$1", [a])
  const { beet, erde } = await garden(t)
  const history = await keywordHistory(t.app, reader, a, { id: beet })
  assert.deepEqual(
    history.positions.map((point) => [point.at, point.position]),
    [
      [at(9), 3],
      [at(1), 5],
    ],
  )
  assert.deepEqual([history.summary?.change, history.summary?.best, history.summary?.worst], [-2, 3, 5])
  assert.deepEqual(history.summary?.pages, ['https://garten.example/hochbeet'])
  assert.deepEqual(
    history.demand.map((point) => point.volume),
    [500, 1000],
  )
  assert.deepEqual(
    history.figures.map((point) => [point.volume, point.difficulty]),
    [[1000, 30]],
  )
  const recent = await keywordHistory(t.app, reader, a, { id: beet, from: iso(3) })
  assert.equal(recent.positions.length, 1)
  const early = await keywordHistory(t.app, reader, a, { id: beet, to: iso(3), interval: 'month' })
  assert.deepEqual(
    early.positions.map((point) => point.position),
    [3],
  )
  const never = await keywordHistory(t.app, reader, a, { id: erde })
  assert.deepEqual([never.summary, never.missing[0]?.fields], [null, ['position']])
  assert.equal(await code(() => keywordHistory(t.app, owner, b, { id: beet })), 'not_found')
  await denied('other', () => keywordHistory(t.app, other, a, { id: beet }))

  const newest = await storedPage(t.app, reader, a, { id: beet })
  assert.deepEqual([newest.day, newest.position, newest.results.length], [iso(1), 5, 10])
  assert.deepEqual(
    newest.results.filter((row) => row.own).map((row) => row.position),
    [5, 8],
  )
  assert.deepEqual(newest.days, [
    { day: iso(1), page: true },
    { day: iso(9), page: true },
  ])
  const older = await storedPage(t.app, reader, a, { id: beet, day: iso(9) })
  assert.deepEqual([older.day, older.position, older.missing], [iso(9), 3, []])
  const none = await storedPage(t.app, reader, a, { id: beet, day: iso(4) })
  assert.deepEqual([none.day, none.position, none.missing[0]?.reason], [null, null, 'not_measured'])
  assert.equal(await code(() => storedPage(t.app, owner, b, { id: beet })), 'not_found')
})

await test('overlaps name own pages that compete and keywords one page may serve', async () => {
  await using t = await setup()
  const { a, owner, reader, other } = t.fixture
  await t.admin.query("UPDATE app.workspace SET domain='garten.example' WHERE id=$1", [a])
  const { beet, bausatz } = await garden(t)
  const own = await keywordOverlaps(t.app, reader, a, { kind: 'own_pages' })
  assert.deepEqual(
    own.rows.map((row) => [row.keyword.id, row.pages]),
    [
      [
        beet,
        [
          { url: 'https://garten.example/hochbeet', position: 5 },
          { url: 'https://garten.example/ratgeber', position: 8 },
        ],
      ],
    ],
  )
  assert.equal(own.checked, 2)
  const wrong = await keywordOverlaps(t.app, reader, a, { kind: 'wrong_page' })
  assert.deepEqual(
    wrong.rows.map((row) => [row.keyword.id, row.keyword.targetPage, row.pages[0]?.url]),
    [[bausatz, 'https://garten.example/bausatz', 'https://garten.example/ratgeber']],
  )
  const same = await keywordOverlaps(t.app, reader, a, { kind: 'same_results' })
  assert.deepEqual(
    same.rows.map((row) => [row.keyword.id, row.other?.id, row.shared]),
    [[beet, bausatz, 8]],
  )
  await denied('other', () => keywordOverlaps(t.app, other, a, { kind: 'own_pages' }))
  const [first] = (await library(t.app, owner, a, { page: 1, order: 'phrase', desc: false })).items
  assert.ok(first)
})
