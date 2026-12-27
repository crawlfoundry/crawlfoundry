// The research services answer with the same rows and numbers as the page, and taking
// keywords over by filter never touches what a person planned.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  compareRuns,
  importKeywords,
  library,
  modifyKeywords,
  researchKeywords,
  researchQuestions,
  researchStarts,
  researchSubqueries,
  researchTopics,
  storedFigures,
} from '@crawlfoundry/core'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { orderTopics, trendChange } from '@crawlfoundry/contracts/research'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'
import { code, denied, fanout, world } from './keyword-discovery-fixture.ts'

await test('trend sorting and filters use the same prior-year month before paging', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner } = t.fixture
  const { id } = await w.discovery.create(owner, a, {
    seeds: ['Rosen'],
    market: 'DE',
    language: 'de',
    groups: ['base'],
  })
  const at = Date.now()
  const metrics = ['kurz', 'hoch', 'tief', 'nullwert', 'lücke'].map((key) => {
    const trend = Array.from({ length: 14 }, (_, i) => ({
      month: new Date(Date.UTC(2024, i, 1)).toISOString().slice(0, 10),
      volume: i === 1 ? (key === 'nullwert' ? 0 : 200) : i === 13 && key === 'hoch' ? 300 : 100,
    }))
    return {
      key,
      phrase: key,
      volume: 100,
      difficulty: null,
      competition: null,
      cpc: null,
      intent: null,
      measuredAt: at,
      trend: key === 'kurz' ? trend.slice(2) : key === 'lücke' ? trend.toSpliced(1, 2) : trend,
    }
  })
  // Own clicks and places. The place of nullwert is no quick win.
  const own: Record<string, { clicks: number; position: number }> = {
    hoch: { clicks: 9, position: 5 },
    kurz: { clicks: 3, position: 12 },
    tief: { clicks: 20, position: 8 },
    nullwert: { clicks: 50, position: 2 },
  }
  await moduleCommand('keywords', t.app, owner, a, async (tx) => {
    const rows = metrics.map(({ key, phrase }) => ({
      key,
      phrase,
      words: 1,
      question: null,
      sources: ['seed', ...(own[key] ? ['search_console'] : [])],
      provenance: [
        { source: 'seed' },
        ...(own[key] ? [{ source: 'search_console', impressions: 100, ...own[key] }] : []),
      ],
    }))
    await store.upsertCandidates(tx, a, id, rows, at, 5000)
    await store.upsertMetrics(tx, a, 'DE', 'de', metrics)
    const places = rows.map(({ key }) => {
      const position = own[key]?.position ?? null
      const origin = position ? ('search_console' as const) : null
      return { key, saved: false, position, url: null, origin, topic: null, terms: [] }
    })
    await store.storeEnrichment(tx, a, id, at, places, [])
  })
  const sorted = await researchKeywords(t.app, owner, a, { run: 1, sort: '-trend', limit: 2 })
  assert.deepEqual(
    sorted.rows.map((row) => row.key),
    ['hoch', 'kurz'],
  )
  assert.deepEqual(
    sorted.rows.map((row) => row.change),
    [50, 0],
  )
  const down = await w.discovery.candidates(owner, a, 1, { sort: 'trend', trend: { max: 0 } })
  assert.deepEqual(
    down.rows.map((row) => row.key),
    ['kurz', 'tief'],
  )
  // The trend works together with the quick wins and the order by own clicks.
  const wins = { tab: 'chances', desc: true } as const
  const falling = await w.discovery.candidates(owner, a, 1, {
    ...wins,
    sort: 'clicks',
    trend: { max: 0 },
  })
  assert.deepEqual(
    falling.rows.map((row) => row.key),
    ['tief', 'kurz'],
  )
  const rising = await w.discovery.candidates(owner, a, 1, { ...wins, sort: 'trend' })
  assert.deepEqual(
    rising.rows.map((row) => row.key),
    ['hoch', 'kurz', 'tief'],
  )
  assert.equal(rising.counts.tabs.chances, 3)
})

const minus = (left: Set<string>, right: Set<string>) =>
  new Set([...left].filter((key) => !right.has(key)))

await test('keywords, topics, questions and AI searches equal the page', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, b, owner, reader, other } = t.fixture
  await w.start()
  const run = 1
  const before = await researchKeywords(t.app, reader, a, { run })
  assert.deepEqual([before.coverage.known, before.missing[0]?.reason], [0, 'not_measured'])
  await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, { kind: 'metrics' }))
  await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, fanout))
  await w.drain()

  const page = await w.discovery.candidates(reader, a, 1, {
    pageSize: 200,
    sort: 'volume',
    desc: true,
  })
  const answer = await researchKeywords(t.app, reader, a, { run, sort: '-volume', limit: 200 })
  assert.ok(answer.rows.length > 5)
  assert.deepEqual(
    answer.rows.map((row) => [row.key, row.phrase, row.volume, row.difficulty, row.saved]),
    page.rows.map((row) => [
      row.key,
      row.phrase,
      row.metrics?.volume ?? null,
      row.metrics?.difficulty ?? null,
      row.saved,
    ]),
  )
  assert.deepEqual(
    answer.rows.map((row) => row.opportunity),
    page.rows.map((row) => row.opportunity),
  )
  const { tabs, sources, intents } = page.counts
  assert.deepEqual(answer.counts, { tabs, sources, intents })
  assert.equal(answer.total, page.total)
  assert.equal(answer.coverage.known, page.rows.filter((row) => row.metrics?.volume != null).length)
  // Pages follow each other without a gap or a repetition.
  const keys: string[] = []
  for (let offset: number | null = 0; offset !== null;) {
    const part: typeof answer = await researchKeywords(t.app, reader, a, {
      run,
      sort: '-volume',
      limit: 3,
      offset,
    })
    keys.push(...part.rows.map((row) => row.key))
    offset = part.next
  }
  assert.deepEqual(
    keys,
    answer.rows.map((row) => row.key),
  )
  const questions = await researchKeywords(t.app, reader, a, { run, filter: { tab: 'questions' } })
  assert.equal(questions.total, tabs.questions)

  const { topics } = await w.discovery.topics(reader, a, 1)
  const groups = await researchTopics(t.app, reader, a, { run, sort: '-volume', limit: 500 })
  assert.deepEqual(groups.rows, orderTopics(topics, '-volume'))
  const words = await researchQuestions(t.app, reader, a, { run })
  assert.deepEqual(
    Object.fromEntries(words.rows.map((row) => [row.word, row.count])),
    Object.fromEntries(page.questions.map((row) => [row.word, row.count])),
  )
  const searches = await researchSubqueries(t.app, reader, a, { run })
  const matrix = await w.discovery.fanout(reader, a, 1)
  assert.equal(searches.total, matrix.queries.length)
  assert.ok(searches.rows.length > 0 && searches.models.length === 1)
  assert.deepEqual(
    new Set(searches.rows.map((row) => row.key)),
    new Set(matrix.queries.map((q) => q.key)),
  )
  const observed = await researchSubqueries(t.app, reader, a, { run, origin: 'observed' })
  assert.ok(observed.rows.every((row) => row.origin === 'observed'))

  const starts = await researchStarts(t.app, reader, a)
  assert.deepEqual([starts.rows, starts.missing[0]?.reason], [[], 'not_connected'])
  const phrase = answer.rows[0]!.phrase
  const known = await storedFigures(t.app, reader, a, {
    market: 'DE',
    language: 'de',
    phrases: ['nie gesehen', phrase],
  })
  assert.deepEqual(
    known.rows.map((row) => [row.phrase, row.volume]),
    [
      ['nie gesehen', null],
      [phrase, answer.rows[0]!.volume],
    ],
  )
  assert.equal(known.rows[1]?.change, trendChange(known.rows[1]?.trend ?? []))
  const posts = w.posts()
  assert.equal(w.posts(), posts)

  for (const read of [
    () => researchKeywords(t.app, other, a, { run }),
    () => researchTopics(t.app, other, a, { run }),
    () => researchQuestions(t.app, other, a, { run }),
    () => researchSubqueries(t.app, other, a, { run }),
    () => researchStarts(t.app, other, a),
    () => storedFigures(t.app, other, a, { market: 'DE', language: 'de', phrases: ['x y'] }),
  ])
    await denied('other', read)
  assert.equal(await code(() => researchKeywords(t.app, owner, b, { run })), 'not_found')
})

await test('runs carry a name, stay when pinned and can be compared', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, b, owner, reader } = t.fixture
  await w.start()
  await w.discovery.create(owner, a, {
    seeds: ['Teekanne'],
    market: 'DE',
    language: 'de',
    groups: ['base'],
  })
  await w.discovery.create(owner, a, {
    seeds: ['teapot'],
    market: 'DE',
    language: 'en',
    groups: ['base'],
  })
  await w.drain()
  const named = await w.discovery.update(owner, a, 1, { name: '  Küche ', pinned: true })
  assert.deepEqual([named.number, named.name, named.pinned], [1, 'Küche', true])
  assert.deepEqual(
    (await w.discovery.list(reader, a)).runs.map((run) => [run.number, run.name, run.pinned]),
    [
      [1, 'Küche', true],
      [3, null, false],
      [2, null, false],
    ],
  )
  const plain = await w.discovery.update(owner, a, 1, { name: null })
  assert.deepEqual([plain.name, plain.pinned], [null, true])
  assert.equal(await code(() => w.discovery.update(reader, a, 1, { pinned: false })), 'forbidden')
  assert.equal(await code(() => w.discovery.update(owner, b, 1, { pinned: false })), 'not_found')
  assert.equal(await code(() => w.discovery.update(owner, a, 9, { pinned: false })), 'not_found')

  const all = async (number: number) =>
    (await w.discovery.candidates(reader, a, number, { pageSize: 200 })).rows.map((row) => row.key)
  const [first, second] = [new Set(await all(1)), new Set(await all(2))]
  const compared = await compareRuns(t.app, reader, a, { run: 2, other: 1, limit: 500 })
  assert.deepEqual(compared.sides, {
    new: minus(second, first).size,
    gone: minus(first, second).size,
    both: first.size - minus(first, second).size,
  })
  assert.deepEqual(new Set(compared.rows.map((row) => row.key)), minus(second, first))
  const gone = await compareRuns(t.app, reader, a, { run: 2, other: 1, side: 'gone', limit: 500 })
  assert.deepEqual(new Set(gone.rows.map((row) => row.key)), minus(first, second))
  // Two languages have no keyword in common that would mean the same.
  assert.equal(await code(() => compareRuns(t.app, reader, a, { run: 2, other: 3 })), 'invalid_request')
})

await test('taking over by filter keeps the planning of keywords that exist already', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner, reader } = t.fixture
  await w.start()
  const rows = (await w.discovery.candidates(owner, a, 1, { pageSize: 200 })).rows
  const planned = rows[0]!.phrase
  const { ids } = await importKeywords(t.app, owner, a, {
    market: 'DE',
    language: 'de',
    device: 'desktop',
    location: null,
    engine: 'google',
    source: 'manual',
    list: 'Meine',
    tags: ['fest'],
    tracked: false,
    maximumCents: 0,
    entries: [{ phrase: planned, topic: 'Mein Thema' }],
  })
  await modifyKeywords(t.app, owner, a, {
    kind: 'bulk',
    input: {
      selection: { kind: 'ids', ids: [KeywordId.parse(ids[0])] },
      change: {
        type: 'plan',
        status: 'in_progress',
        priority: 'high',
        targetPage: 'https://garten.example/seite',
        note: 'Erst mit Anna klären',
      },
    },
  })
  const take = { list: 'Recherche', tracked: true } as const
  assert.equal(await code(() => w.discovery.save(reader, a, 1, { ...take, filter: {} })), 'forbidden')
  const saved = await w.discovery.save(owner, a, 1, { ...take, filter: {} })
  assert.deepEqual([saved.added, saved.existing, saved.skipped], [rows.length, 0, 0])
  const table = await library(t.app, owner, a, { page: 1, order: 'phrase', desc: false, size: 100 })
  assert.equal(table.total, rows.length)
  assert.equal(table.tracked, rows.length)
  const kept = table.items.find((row) => row.phrase === planned)
  assert.deepEqual(
    [kept?.topic, kept?.status, kept?.priority, kept?.targetPage, kept?.note, kept?.tags],
    [
      'Mein Thema',
      'in_progress',
      'high',
      'https://garten.example/seite',
      'Erst mit Anna klären',
      ['fest'],
    ],
  )
  assert.deepEqual(kept?.lists.toSorted(), ['Meine', 'Recherche'])
  // A narrower filter takes only its matches.
  const word = planned.split(' ')[0]!
  const matching = await w.discovery.candidates(owner, a, 1, { include: [word], pageSize: 200 })
  const again = await w.discovery.save(owner, a, 1, {
    list: null,
    tracked: false,
    filter: { include: [word] },
  })
  assert.deepEqual([again.added, again.existing], [0, matching.total])
})
