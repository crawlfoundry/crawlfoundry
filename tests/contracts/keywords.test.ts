import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import {
  Comparison,
  Library,
  KeywordMatches,
  Detail,
  MutationResult,
  KeywordId,
  ImportKeywords,
  importLimit,
  rivalLimit,
} from '@crawlfoundry/contracts/keywords'
import { Modules } from '@crawlfoundry/contracts/modules'
import { policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { eraseTrash } from '../db/keyword-discovery-fixture.ts'
import { rankChange } from '../../apps/web/src/keyword-library-data.ts'

await test('tracked rankings retain yesterday across twelve checks today and compare the latest two raw readings', async () => {
  await using site = await local({ worker: false })
  const editor = await featureClient(site, 'editor')
  const viewer = await featureClient(site, 'reader')
  const market = { market: 'DE', language: 'de', device: 'desktop', location: null }
  const { ids } = MutationResult.parse(
    await ok(
      await editor.call('keywords/import', {
        ...market,
        engine: 'google',
        source: 'manual',
        list: null,
        tracked: true,
        maximumCents: 0,
        entries: ['A', 'B'].map((phrase) => ({ phrase, topic: null })),
      }),
    ),
  )
  const day = 86_400_000
  const today = Math.floor((Date.now() - day) / day) * day
  async function check(id: string | undefined, observedAt: number, rank: number | null) {
    await ok(
      await editor.call('keywords/readings', {
        id,
        reading: {
          kind: 'serp',
          source: 'manual',
          costCents: 0,
          observedAt,
          value: {
            depth: 2,
            results: [1, 2].map((organic) => ({
              organic,
              absolute: organic,
              title: null,
              url: rank === organic ? 'https://garten.example/' : 'https://nachbar.example/' + organic,
            })),
          },
        },
      }),
    )
  }
  await check(ids[0], today - 1, null)
  await check(ids[1], today - 1, 1)
  for (let i = 0; i < 12; i++) await check(ids[0], today + i, i === 11 ? 1 : 2)
  const query = { page: 1, order: 'phrase', desc: false, tracked: true }
  const read = async () => Library.parse(await ok(await viewer.call('keywords/search', query))).items
  const [a, b] = await read()
  assert.ok(a && b)
  assert.deepEqual(a.organicResults, [
    { organic: 1, url: 'https://garten.example/' },
    { organic: 2, url: 'https://nachbar.example/2' },
  ])
  const comparison = Comparison.parse(
    await ok(await viewer.call('keywords/compare', { ...market, domains: [], page: 1 })),
  )
  assert.equal(comparison.rows.length, 2)
  assert.ok(comparison.rows.every((row) => row.volume === null && !('stats' in row)))
  assert.equal(a.history?.length, 12)
  assert.equal(a.previous?.observedAt, today + 10)
  assert.equal(rankChange(a), 1)
  const byDay = Library.parse(
    await ok(await viewer.call('keywords/search', { ...query, daily: true, rankDepth: 2 })),
  )
  const first = byDay.items[0]
  assert.ok(first)
  assert.equal(first.position?.observedAt, today + 11)
  assert.equal(first.previous?.observedAt, today - 1)
  assert.equal(rankChange(first), 'new')
  assert.equal(byDay.summary?.new, 1)
  assert.equal(byDay.summary?.up, 0)
  assert.deepEqual(first.rankDepths, [2])
  assert.deepEqual(first.rankVolumes, [])
  const limited = Library.parse(
    await ok(
      await viewer.call('keywords/search', { ...query, daily: true, since: today, focus: 'new' }),
    ),
  )
  assert.equal(limited.total, 0)
  for (let i = 2; i <= 13; i++) await check(ids[0], today - i * day, 1)
  await check(ids[1], today + 13, null)
  const [extended, missed] = await read()
  assert.ok(extended)
  assert.deepEqual(extended.organicResults, a.organicResults)
  assert.equal(missed?.position?.organic, null)
  assert.deepEqual(missed?.organicResults, [
    { organic: 1, url: 'https://nachbar.example/1' },
    { organic: 2, url: 'https://nachbar.example/2' },
  ])
})

await test('an imported library and SERP history belong to one explicitly chosen site and remain free on replay', async () => {
  await using t = await local({ worker: false })
  const { a, b, c, owner } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const manager = await featureClient(t, 'owner')
  const editor = await featureClient(t, 'editor')
  const viewer = await featureClient(t, 'reader')
  const stranger = await featureClient(t, 'other')
  const now = Date.now() - 10000
  const query = { page: 1, order: 'volume', desc: true }
  const request = ImportKeywords.parse({
    source: 'csv',
    list: 'Frühjahr',
    tracked: false,
    maximumCents: 0,
    market: 'DE',
    language: 'de',
    device: 'mobile',
    location: null,
    engine: 'google',
    entries: [
      {
        phrase: ' Rosen  schneiden ',
        topic: 'Garten',
        metrics: {
          kind: 'metrics',
          source: 'file',
          costCents: 0,
          observedAt: now - 1000,
          value: {
            volume: 0,
            competition: null,
            difficulty: 32,
            cpc: { minor: 40, currency: 'EUR' },
            intent: 'informational',
            trend: [],
          },
        },
      },
      ...Array.from({ length: 20 }, (_, i) => ({ phrase: 'Beet ' + i, topic: null })),
    ],
  })
  const post = 'keywords/import',
    read = 'keywords/search',
    edit = 'keywords/modify',
    write = 'keywords/readings'
  const first = await Promise.all([editor.call(post, request), manager.call(post, request)])
  const saves = await Promise.all(
    first.map(async (response) => MutationResult.parse(await ok(response))),
  )
  assert.deepEqual(
    saves.map((v) => v.changed).sort((a, b) => a - b),
    [0, 21],
  )
  assert.deepEqual(saves[0]?.ids, saves[1]?.ids)
  const id = KeywordId.parse(saves[0]?.ids[0])
  const lookup = 'keywords/lookup'
  const matching = {
    market: 'DE',
    language: 'de',
    device: 'mobile',
    location: null,
    engine: 'google',
    phrases: [' rosen   SCHNEIDEN ', 'Keine Daten', 'Rosen schneiden'],
  }
  assert.deepEqual(KeywordMatches.parse(await ok(await viewer.call(lookup, matching))), {
    workspaceId: a,
    ids: [id, null, id],
    tracked: [false, false, false],
  })
  for (const patch of [
    { market: 'AT' },
    { language: 'en' },
    { device: 'desktop' },
    { location: 'Potsdam' },
  ]) {
    assert.deepEqual(
      KeywordMatches.parse(await ok(await viewer.call(lookup, { ...matching, ...patch }))).ids,
      [null, null, null],
    )
  }
  assert.deepEqual(KeywordMatches.parse(await ok(await manager.call(lookup, matching, b))).ids, [
    null,
    null,
    null,
  ])
  await expectProblem(await manager.call(lookup, matching, c), 404)
  await expectProblem(await manager.call(lookup, matching, a, { 'X-Crawl-Access': '' }), 403)
  // One request covers as many phrases as one import, and not a single one more.
  const many = (length: number) =>
    manager.call(lookup, { ...matching, phrases: Array.from({ length }, (_, i) => 'query ' + i) })
  assert.equal(KeywordMatches.parse(await ok(await many(importLimit))).ids.length, importLimit)
  await expectProblem(await many(importLimit + 1), 400)
  const detail = 'keywords/' + id
  const overview = Library.parse(await ok(await viewer.call(read, query)))
  assert.equal(overview.total, 21)
  assert.deepEqual(overview.lists, ['Frühjahr'])
  assert.equal(overview.items.length, 20)
  assert.equal(overview.items[0]?.metrics?.value.volume, 0)
  assert.equal(overview.items[0]?.metrics?.value.competition, null)
  assert.equal(overview.items[1]?.metrics, null)
  assert.deepEqual(overview.summary, {
    cpcCurrency: 'EUR',
    volume: 0,
    volumeCount: 1,
    difficulty: 32,
    difficultyCount: 1,
    topThree: 0,
    up: 0,
    down: 0,
    new: 0,
  })
  const filteredBy = async (focus: string, url?: string) =>
    Library.parse(await ok(await viewer.call(read, { ...query, focus, url })))
  assert.equal((await filteredBy('easy')).total, 1)
  assert.equal((await filteredBy('missing')).summary?.volume, null)
  assert.equal((await filteredBy('missing')).total, 20)
  const second = Library.parse(await ok(await manager.call(read, { ...query, page: 2 })))
  assert.equal(second.items.length, 1)
  assert.equal(new Set([...overview.items, ...second.items].map((t) => t.id)).size, 21)
  assert.equal(Library.parse(await ok(await manager.call(read, query, b))).total, 0)
  await expectProblem(await manager.call(detail, undefined, b), 404)
  await expectProblem(await stranger.call(detail, undefined, c), 404)
  await expectProblem(await viewer.call(post, request), 403)
  await expectProblem(await editor.call(post, { ...request, maximumCents: 1 }), 400)
  await expectProblem(
    await editor.call(post, {
      ...request,
      entries: [...request.entries, { phrase: 'ROSEN schneiden', topic: null }],
    }),
    400,
  )
  await expectProblem(await manager.call(read, query, a, { 'X-Crawl-Access': '' }), 403)
  const duplicate = { ...request, entries: [{ phrase: 'ROSEN schneiden', topic: 'Something else' }] }
  assert.equal(MutationResult.parse(await ok(await editor.call(post, duplicate))).changed, 0)
  assert.equal(
    MutationResult.parse(await ok(await editor.call(post, { ...duplicate, device: 'desktop' }))).changed,
    1,
  )
  const targets = [{ id, version: 0 }]
  const track = { targets, change: { type: 'track', enabled: true } }
  await ok(await editor.call(edit, track))
  await expectProblem(await editor.call(edit, track), 409)
  await expectProblem(await manager.call(edit, track, b), 404)
  const filtered = Library.parse(
    await ok(await viewer.call(read, { ...query, text: 'rosen', tracked: true })),
  )
  assert.equal(filtered.tracked, 1)
  assert.equal(filtered.items[0]?.device, 'mobile')
  assert.deepEqual(filtered.items[0]?.organicResults, [])
  const metrics = request.entries[0]?.metrics
  assert.ok(metrics)
  await ok(
    await editor.call(write, {
      id,
      reading: {
        ...metrics,
        observedAt: now - 86400000,
        value: { ...metrics.value, volume: 900, difficulty: 80, intent: null, cpc: null },
      },
    }),
  )
  const result = (absolute: number, organic: number | null, domain: string) => ({
    absolute,
    organic,
    url: 'https://' + domain + '/ratgeber',
    title: 'Detail only',
  })
  const reading = {
    kind: 'serp',
    costCents: 0,
    source: 'manual',
    observedAt: now - 86400000,
    value: {
      depth: 1,
      results: [result(1, null, 'garten.example'), result(2, 1, 'blog.vorgarten.example')],
    },
  }
  await ok(await editor.call(write, { id, reading }))
  const next = {
    ...reading,
    observedAt: now,
    value: {
      depth: 3,
      results: [
        result(1, null, 'garten.example'),
        result(2, 1, 'vorgarten.example'),
        result(4, 2, 'www.garten.example'),
        result(5, 3, 'shop.garten.example'),
      ],
    },
  }
  await ok(await editor.call(write, { id, reading: next }))
  assert.equal(
    MutationResult.parse(await ok(await editor.call(write, { id, reading: next }))).changed,
    0,
  )
  await expectProblem(await editor.call(write, { id, reading: { ...reading, observedAt: now } }), 409)
  await expectProblem(
    await editor.call(write, { id, reading: { ...reading, observedAt: now + 60000 } }),
    400,
  )
  await expectProblem(
    await editor.call(write, {
      id,
      reading: { ...reading, value: { depth: 2, results: reading.value.results } },
    }),
    400,
  )
  await expectProblem(
    await editor.call(write, {
      id,
      reading: {
        ...reading,
        value: { depth: 1, results: [result(1, 1, 'garten.example/?token=private')] },
      },
    }),
    400,
  )
  const entry = Detail.parse(await ok(await viewer.call(detail)))
  assert.equal(entry.entry.phrase, 'Rosen schneiden')
  assert.equal(entry.entry.position?.organic, 2)
  assert.equal(entry.entry.position?.absolute, 4)
  assert.equal(entry.entry.previous?.organic, null)
  assert.ok(!('organicResults' in entry.entry))
  assert.equal(entry.history.length, 2)
  const target = await filteredBy('top3', '/Ratgeber')
  assert.equal(target.total, 1)
  assert.deepEqual(target.items[0]?.history, entry.history)
  assert.equal(target.items[0]?.organicResults, undefined)
  const tracked = { ...query, tracked: true }
  const marks = async (site: typeof a) =>
    KeywordMatches.parse(await ok(await manager.call(lookup, matching, site))).tracked
  assert.deepEqual(await marks(a), [true, false, true])
  assert.deepEqual(await marks(b), [false, false, false])
  const [trackedRow] = Library.parse(await ok(await viewer.call(read, tracked))).items
  const filteredRanks = async (since: number) =>
    Library.parse(await ok(await viewer.call(read, { ...tracked, since })))
  const recent = await filteredRanks(now)
  assert.deepEqual(recent.positionPeriod, { from: now, to: now })
  assert.equal(recent.withSerp, 1)
  assert.equal(recent.topTen, 1)
  assert.equal(recent.items[0]?.previous, null)
  assert.deepEqual(recent.items[0]?.history, [entry.entry.position])
  assert.deepEqual(recent.items[0]?.dailyHistory, [entry.entry.position])
  const missing = await filteredRanks(now + 1)
  assert.equal(missing.tracked, 1)
  assert.equal(missing.withSerp, 0)
  assert.equal(missing.topTen, 0)
  assert.equal(missing.positionPeriod, undefined)
  assert.equal(missing.items[0]?.position, null)
  assert.deepEqual(missing.items[0]?.organicResults, [])
  assert.deepEqual(missing.items[0]?.history, [])
  assert.deepEqual(missing.items[0]?.dailyHistory, [])
  await expectProblem(await viewer.call(read, { ...tracked, since: -1 }), 400)
  await expectProblem(await viewer.call(read, { ...tracked, since: now }, c), 404)
  assert.deepEqual(trackedRow?.position, entry.entry.position)
  assert.deepEqual(trackedRow?.organicResults, [
    { url: 'https://vorgarten.example/ratgeber', organic: 1 },
    { url: 'https://www.garten.example/ratgeber', organic: 2 },
    { url: 'https://shop.garten.example/ratgeber', organic: 3 },
  ])
  await expectProblem(await stranger.call(read, tracked, a), 404)
  assert.deepEqual(Library.parse(await ok(await manager.call(read, tracked, b))).items, [])
  assert.equal(target.summary?.new, 0, 'different depths must not create artificial newcomers')
  assert.equal((await filteredBy('top10', '/direkt')).total, 0)
  assert.equal((await filteredBy('new')).items.length, 0)
  assert.equal(entry.results?.value.results[1]?.url, 'https://vorgarten.example/ratgeber')
  assert.equal(entry.costCents, 0)
  const compare = 'keywords/compare'
  const scope = {
    market: 'DE',
    device: 'mobile',
    language: 'de',
    location: null,
    domains: ['vorgarten.example', 'extern.example'],
    page: 1,
  }
  const matrix = Comparison.parse(await ok(await viewer.call(compare, scope)))
  const comparisonRow = matrix.rows[0]
  assert.ok(comparisonRow)
  assert.deepEqual(matrix.domains, ['garten.example', 'vorgarten.example', 'extern.example'])
  assert.deepEqual(comparisonRow.latest.ranks, [2, 1, null])
  assert.deepEqual(comparisonRow.latest.urls, [
    'https://www.garten.example/ratgeber',
    'https://vorgarten.example/ratgeber',
    null,
  ])
  assert.deepEqual(comparisonRow.latest.absolute, [4, 2, null])
  assert.deepEqual(comparisonRow.prior?.ranks, [null, 1, null])
  assert.deepEqual(comparisonRow.prior?.urls, [null, 'https://blog.vorgarten.example/ratgeber', null])
  assert.deepEqual(comparisonRow.prior?.absolute, [null, 2, null])
  assert.equal(comparisonRow.volume, 0)
  assert.deepEqual(comparisonRow.stats, {
    intent: 'informational',
    cpc: { minor: 40, currency: 'EUR' },
    difficulty: 32,
    observedAt: now - 1000,
  })
  assert.equal(matrix.total, 1)
  const domains = [...scope.domains, 'a.example', 'b.example', 'c.example']
  const current = Comparison.parse(
    await ok(await viewer.call(compare, { ...scope, domains, since: now })),
  )
  const currentRow = current.rows[0]
  assert.ok(currentRow)
  assert.deepEqual(current.domains, ['garten.example', ...domains])
  assert.deepEqual(currentRow.latest.ranks, [2, 1, null, null, null, null])
  assert.deepEqual(currentRow.latest.absolute, [4, 2, null, null, null, null])
  assert.deepEqual(currentRow.stats, comparisonRow.stats)
  assert.equal(currentRow.prior, null)
  const empty = Comparison.parse(
    await ok(await viewer.call(compare, { ...scope, domains: [], since: now + 1 })),
  )
  assert.deepEqual(empty, {
    workspaceId: a,
    domains: ['garten.example'],
    rows: [],
    total: 0,
    suggestions: [],
  })
  // One domain beyond the rival limit is refused.
  const tooMany = Array.from({ length: rivalLimit + 1 }, (_, i) => 'rival' + i + '.example')
  await expectProblem(await viewer.call(compare, { ...scope, domains: tooMany }), 400)
  // A domain named twice counts once.
  assert.deepEqual(
    await ok(await viewer.call(compare, { ...scope, domains: [...domains, 'a.example'] })),
    await ok(await viewer.call(compare, { ...scope, domains })),
  )
  await expectProblem(await viewer.call(compare, { ...scope, since: -1 }), 400)
  await expectProblem(await viewer.call(compare, { ...scope, domains, since: now }, c), 404)
  await expectProblem(await stranger.call(compare, scope, a), 404)
  assert.equal(
    Comparison.parse(await ok(await viewer.call(compare, { ...scope, device: 'desktop' }))).total,
    0,
  )
  assert.equal(Comparison.parse(await ok(await stranger.call(compare, scope, c))).total, 0)
  assert.deepEqual(
    Comparison.parse(await ok(await viewer.call(compare, { ...scope, domains: [] }))).suggestions,
    [{ domain: 'vorgarten.example', keywords: 1, shared: 1, ahead: 0, behind: 1 }],
  )
  assert.equal((await admin.query('SELECT FROM jobs.operation')).rowCount, 0)
  const toggle = 'settings/modules'
  const off = { level: 'organization', feature: 'keywords', version: 0, enabled: false }
  await expectProblem(await editor.call(toggle, off), 403)
  const settings = Modules.parse(await ok(await manager.call(toggle, off)))
  assert.deepEqual(
    settings.organization,
    settings.installation.filter((feature) => feature !== 'keywords'),
  )
  await expectProblem(await manager.call(toggle, off), 409)
  assert.equal(
    (await manager.dashboard()).sites.some((s) => s.modules?.includes('keywords')),
    false,
  )
  await expectProblem(await viewer.call(detail), 403)
  await expectProblem(await viewer.call(lookup, matching), 403)
  await expectProblem(await viewer.call(compare, scope), 403)
  await expectProblem(await editor.call(post, duplicate), 403)
  assert.equal(Library.parse(await ok(await stranger.call(read, query, c))).total, 0)
  await expectProblem(await stranger.call(toggle, { ...off, level: 'installation' }, c), 403)
  await ok(await manager.call(toggle, { ...off, enabled: true, version: 1 }))
  await ok(await manager.call(toggle, { ...off, level: 'installation' }))
  await expectProblem(await stranger.call(read, query, c), 403)
  await ok(await manager.call(toggle, { ...off, level: 'installation', enabled: true, version: 1 }))
  assert.deepEqual(Detail.parse(await ok(await manager.call(detail))).entry, entry.entry)
  await ok(
    await manager.call(edit, {
      targets: [{ id, version: entry.entry.version }],
      change: { type: 'delete', confirmed: true },
    }),
  )
  await expectProblem(await manager.call(detail), 404)
  const readings = async () =>
    (await admin.query('SELECT FROM data.keyword_reading WHERE keyword_id=$1', [id])).rowCount
  // The readings wait with their keyword in the trash and end with it.
  assert.ok(await readings())
  const worker = await openDatabase({
    url: t.urls.worker,
    role: 'worker',
    epoch: t.epoch,
    policy,
  })
  try {
    await eraseTrash({ admin }, worker)
  } finally {
    await worker.close()
  }
  assert.equal(await readings(), 0)
})
