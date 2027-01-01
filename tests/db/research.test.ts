// The research services answer with the same rows and numbers as the page, and taking
// keywords over by filter never touches what a person planned.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  compareRuns,
  getSettings,
  updateSettings,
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
import { excludes, QuestionGroup } from '@crawlfoundry/contracts/keyword-discovery'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { orderTopics, trendChange } from '@crawlfoundry/contracts/research'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'
import { code, denied, fanout, overview, world } from './keyword-discovery-fixture.ts'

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
  const { tabs, sources, intents, excluded } = page.counts
  assert.deepEqual(answer.counts, { tabs, sources, intents, excluded })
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
  const grouped = await researchKeywords(t.app, reader, a, {
    run,
    limit: 50,
    filter: { groupedQuestions: true },
  })
  const shown = await w.discovery.candidates(reader, a, run, { groupedQuestions: true })
  assert.deepEqual(grouped.groups, shown.groups)
  assert.deepEqual(
    grouped.rows.map((r) => [r.key, r.group, r.variants?.map((v) => v.key)]),
    shown.rows.map((r) => [r.key, r.group, r.variants?.map((v) => v.key)]),
  )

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

await test('long questions reopen by key, metrics omit them and grouped pages keep all variants', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, other, reader, a } = t.fixture
  const long = 'Womit kann ich den Kran zu Hause am besten und besonders sicher aufstellen?'
  const seeds = ['Kran', long, 'Was kostet ein Kran 2025?', 'Was kostet der Kran 2026?', '123']
  const run = await w.discovery.create(owner, a, {
    seeds,
    language: 'de',
    market: 'DE',
    groups: ['base'],
  })
  assert.equal(run.rejected?.numeric, 1)
  await w.drain()
  const original = await w.discovery.candidates(owner, a, run.number, {})
  const key = original.rows.find((row) => row.phrase === long)!.key
  const single = await w.discovery.preview(owner, a, 1, { kind: 'metrics', keys: [key] })
  assert.equal(single.purchased, 0)
  assert.equal(single.omitted?.reason, 'length')
  assert.deepEqual(single.omitted?.phrases, [long])
  const mixed = await w.discovery.preview(owner, a, 1, { kind: 'metrics', keys: ['kran', key] })
  assert.equal(mixed.purchased, 1)
  assert.equal(mixed.omitted?.lengthCount, 1)
  const q = { groupedQuestions: true, pageSize: 1 }
  const both = await w.discovery.candidates(owner, a, 1, { ...q, pageSize: 2 })
  const one = await w.discovery.candidates(owner, a, 1, q)
  const two = await w.discovery.candidates(owner, a, 1, { ...q, page: 2 })
  assert.deepEqual([...one.rows, ...two.rows], both.rows)
  assert.deepEqual(one.groups, two.groups)
  assert.ok(both.rows.some((row) => row.variants?.length))
  // One group on its own has its own pages, while the counts still name all of them.
  for (const group of QuestionGroup.options) {
    const part = await w.discovery.candidates(owner, a, 1, {
      ...q,
      pageSize: 100,
      questionGroups: [group],
    })
    assert.deepEqual([part.total, part.groups], [both.groups?.[group], both.groups])
    assert.ok(part.rows.every((row) => row.group === group))
  }
  assert.throws(() => w.discovery.candidates(owner, a, 1, { questionGroups: ['low'] }))
  assert.equal((await w.discovery.detail(owner, a, 1, { key })).candidate.phrase, long)
  assert.deepEqual((await w.discovery.candidates(owner, a, 1, {})).rows, original.rows)
  await denied('foreign grouped page', () => w.discovery.candidates(other, a, 1, q))
  const wish = { kind: 'related', modes: ['questions'] }
  await denied('foreign questions', () => w.discovery.quote(other, a, 1, wish))
  await denied('reader questions', () => w.discovery.preview(reader, a, 1, wish))
  await assert.rejects(w.discovery.preview(owner, a, 1, { ...wish, seeds: [] }))
})

await test('a valid empty Google answer costs the base once and stays reusable', async () => {
  await using t = await setup()
  let calls = 0
  await using w = await world(t, {
    dataforseo: (request) =>
      new Promise<string>((resolve) => {
        calls++
        resolve(overview(request, []).replaceAll('0.0125', '0.012'))
      }),
  })
  const { owner, a } = t.fixture
  await w.discovery.create(owner, a, {
    seeds: ['Kran mieten'],
    market: 'DE',
    language: 'de',
    groups: ['base'],
  })
  await w.drain()
  const wish = { kind: 'related', modes: ['questions'] }
  const quote = await w.discovery.quote(owner, a, 1, wish)
  assert.ok(quote.emptyCents && quote.emptyCents <= quote.maximumCents)
  await w.confirm(owner, a, 1, quote)
  await w.drain()
  const order = (await w.discovery.orders(owner, a, 1)).orders.find((entry) => entry.id === quote.id)!
  assert.equal(order.state, 'completed')
  assert.equal(order.chargedCents, quote.emptyCents)
  assert.equal(order.broaderSeed, 'Kran')
  const again = await w.discovery.preview(owner, a, 1, wish)
  assert.deepEqual([again.maximumCents, again.reused, calls], [0, 1, 1])
})

await test('exclusions preserve punctuation and both word boundaries', () => {
  const match = excludes(['test', '.net', 'c++', 'grün', 'Café'])
  for (const phrase of ['Tést!', 'für .NET', 'C++ lernen', 'gruen', 'Cafe'])
    assert.equal(match(phrase), true, phrase)
  for (const phrase of ['Protest', 'testweise', 'Internet', 'net', 'c', 'c++kurs'])
    assert.equal(match(phrase), false, phrase)
})

await test('metrics without a selection buy exactly the visible candidates', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.start()
  const { revision, tracking } = await getSettings(t.app, owner, a)
  const full = await w.discovery.candidates(owner, a, 1, { pageSize: 200 })
  const excluded = full.rows.find((row) => !row.saved && !row.metrics && row.phrase.includes(' '))
  assert.ok(excluded)
  await updateSettings(t.app, owner, a, {
    revision,
    tracking: { ...tracking, excludeTerms: [excluded.phrase] },
  })
  const visible = await w.discovery.candidates(owner, a, 1, {})
  assert.ok(visible.counts.excluded > 0)
  assert.equal(visible.total + visible.counts.excluded, full.total)
  const request = { kind: 'metrics' }
  const preview = await w.discovery.preview(owner, a, 1, request)
  const quote = await w.discovery.quote(owner, a, 1, request, preview.previewId)
  assert.equal(quote.purchased, preview.purchased)
  assert.equal(quote.purchased + quote.reused, visible.total)
  await w.confirm(owner, a, 1, quote)
  await w.drain()
  const after = await w.discovery.candidates(owner, a, 1, { exact: excluded.phrase })
  assert.equal(after.rows.length, 1)
  assert.equal(after.rows[0]?.metrics, null)
})
