// Keyword database catalog on a real RLS database: list looks and figures,
// smart-list fields, the tag catalog, the opportunity matrix, distributions
// of the selection and page-1 movements.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  addReading,
  createKeywordTag,
  deleteKeywordTag,
  importKeywords,
  keyword,
  keywordScatter,
  keywordSpread,
  keywordSerpMoves,
  keywordStages,
  saveKeywordStages,
  keywordTags,
  library,
  modifyKeywords,
  previewKeywordList,
  updateKeywordTag,
} from '@crawlfoundry/core'
import { KeywordId, type Results } from '@crawlfoundry/contracts/keywords'
import { keywordOrders } from '@crawlfoundry/database'
import { moduleQuery } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'

const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const
const day = 86400000
const today = Math.floor(Date.now() / day)
const at = (n: number) => n * day + 6 * 3600000
function serp(own: number | null, rival: number): Results {
  const results = []
  for (let organic = 1; organic <= 10; organic++)
    results.push({
      absolute: organic,
      organic,
      url:
        organic === own
          ? 'https://garten.example/hochbeet'
          : organic === rival
            ? 'https://rival.example/hochbeet'
            : `https://site${organic}.example/x`,
      title: 'Titel ' + organic,
    })
  return { depth: 10, results }
}

await test('keyword catalog: looks, figures, smart fields, tags, matrix and moves stay in the workspace', async () => {
  await using t = await setup()
  const { a, b, editor, reader, owner, other } = t.fixture

  const ids = (
    await importKeywords(t.app, editor, a, {
      ...market,
      source: 'manual',
      list: 'Hochbeet',
      tracked: false,
      tags: ['ratgeber'],
      maximumCents: 0,
      entries: Array.from({ length: 12 }, (_, i) => ({
        phrase: 'hochbeet ' + String(i).padStart(2, '0'),
        topic: i < 4 ? 'Hochbeet' : null,
      })),
    })
  ).ids.map((id) => KeywordId.parse(id))
  // Eight of twelve keywords get metrics: coverage stays visible.
  for (const [i, id] of ids.slice(0, 8).entries())
    await addReading(t.app, editor, a, {
      id,
      reading: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt: at(today - 1),
        value: {
          volume: 100 * (i + 1),
          difficulty: 10 * i,
          competition: null,
          cpc: { minor: 50 * (i + 1), currency: 'EUR' },
          intent: i % 2 ? 'commercial' : 'informational',
          trend: [
            { month: '2026-10-01', volume: 100 },
            { month: '2026-11-01', volume: 100 + 10 * i },
            ...(i === 7 ? [{ month: '2026-12-01', volume: 340 }] : []),
          ],
        },
      },
    })

  // Import put the tag into the catalog. Tagging adds more, renaming and deleting reach every keyword.
  let catalog = await keywordTags(t.app, reader, a)
  assert.deepEqual(
    catalog.tags.map((tag) => [tag.name, tag.color, tag.count]),
    [['ratgeber', 'slate', 12]],
  )
  const rows = await library(t.app, reader, a, { page: 1, order: 'phrase', desc: false, size: 10 })
  assert.equal(rows.items.length, 10)
  const first = rows.items[0]
  assert.ok(first)
  await modifyKeywords(t.app, editor, a, {
    targets: [{ id: first.id, version: first.version }],
    change: { type: 'tag', tag: 'shop' },
  })
  catalog = await keywordTags(t.app, reader, a)
  assert.deepEqual(
    catalog.tags.map((tag) => tag.name),
    ['ratgeber', 'shop'],
  )
  await assert.rejects(createKeywordTag(t.app, reader, a, { name: 'leser', color: 'red' }), /forbidden/)
  await assert.rejects(createKeywordTag(t.app, editor, a, { name: 'shop', color: 'red' }), /duplicate/)
  const saison = await createKeywordTag(t.app, editor, a, { name: 'saison', color: 'amber' })
  assert.equal(saison.tag.count, 0)
  const ratgeber = catalog.tags.find((tag) => tag.name === 'ratgeber')
  assert.ok(ratgeber)
  await assert.rejects(updateKeywordTag(t.app, editor, a, ratgeber.id, { name: 'shop' }), /duplicate/)
  const renamed = await updateKeywordTag(t.app, editor, a, ratgeber.id, { name: 'guide', color: 'blue' })
  assert.equal(renamed.tag.count, 12)
  assert.equal(
    (await library(t.app, reader, a, { page: 1, order: 'phrase', desc: false, tag: 'guide' })).total,
    12,
  )
  assert.equal(
    (await library(t.app, reader, a, { page: 1, order: 'phrase', desc: false, tag: 'ratgeber' })).total,
    0,
  )
  // Other workspaces see neither the catalog nor its ids.
  assert.equal((await keywordTags(t.app, owner, b)).tags.length, 0)
  await assert.rejects(keywordTags(t.app, other, a), /not_found/)
  await assert.rejects(updateKeywordTag(t.app, owner, b, ratgeber.id, { color: 'red' }), /not_found/)
  // The edit level changes tags. Deleting for good belongs to manage.
  await assert.rejects(deleteKeywordTag(t.app, editor, a, saison.tag.id), /forbidden/)
  await deleteKeywordTag(t.app, owner, a, saison.tag.id)
  const shop = (await keywordTags(t.app, reader, a)).tags.find((tag) => tag.name === 'shop')
  assert.ok(shop)
  await deleteKeywordTag(t.app, owner, a, shop.id)
  assert.equal(
    (await library(t.app, reader, a, { page: 1, order: 'phrase', desc: false, tag: 'shop' })).total,
    0,
  )

  // Lists carry color, symbol and figures with coverage.
  const smart = await modifyKeywords(t.app, editor, a, {
    kind: 'createList',
    input: {
      mode: 'smart',
      name: 'Schnelle Chancen',
      color: 'green',
      icon: 'target',
      rules: {
        match: 'all',
        conditions: [
          { field: 'difficulty', operator: 'lte', value: 30 },
          { field: 'status', operator: 'in', values: ['backlog'] },
          { field: 'tag', operator: 'in', values: ['guide'] },
          { field: 'cpc', operator: 'gte', value: 50 },
          { field: 'topic', operator: 'equals', value: 'hochbeet' },
          { field: 'data', operator: 'fresh' },
        ],
      },
    },
  })
  assert.equal(smart.list.color, 'green')
  assert.equal(smart.list.icon, 'target')
  assert.equal(smart.list.count, 4)
  assert.deepEqual(smart.list.figures, { withVolume: 4, volume: 1000, difficulty: 15, topTen: 0 })
  const lists = await library(t.app, reader, a, { kind: 'lists' })
  const manual = lists.lists.find((list) => list.name === 'Hochbeet')
  assert.equal(manual?.count, 12)
  assert.equal(manual?.figures.withVolume, 8)
  assert.equal(manual?.color, 'teal')
  const recolored = await modifyKeywords(t.app, editor, a, {
    kind: 'updateList',
    id: smart.list.id,
    input: { color: 'red', icon: 'eye' },
  })
  assert.equal(recolored.list.color, 'red')
  assert.equal(recolored.list.count, 4)
  // Missing data and preview before saving.
  const missing = await previewKeywordList(t.app, reader, a, {
    rules: { match: 'any', conditions: [{ field: 'data', operator: 'missing' }] },
  })
  assert.equal(missing.count, 4)
  assert.equal(missing.figures.withVolume, 0)
  const preview = await previewKeywordList(t.app, reader, a, {
    rules: {
      match: 'all',
      conditions: [
        { field: 'cpc', operator: 'present' },
        { field: 'topic', operator: 'missing' },
      ],
    },
  })
  assert.equal(preview.count, 4)
  assert.equal(preview.items[0]?.volume, 800)
  await assert.rejects(
    previewKeywordList(t.app, other, a, {
      rules: { match: 'all', conditions: [{ field: 'data', operator: 'missing' }] },
    }),
    /not_found/,
  )

  // Distributions, summed demand, momentum sort and page size 10.
  const all = await library(t.app, reader, a, { page: 1, order: 'momentum', desc: true, size: 10 })
  assert.equal(all.stages?.backlog, 12)
  assert.equal(all.intents?.informational, 4)
  assert.equal(all.intents?.commercial, 4)
  assert.equal(all.intents?.unknown, 4)
  assert.deepEqual(
    all.demand?.map((m) => [m.month, m.counted]),
    [
      ['2026-10-01', 8],
      ['2026-11-01', 8],
    ],
  )
  assert.equal(all.items[0]?.phrase, 'hochbeet 07')
  assert.equal(all.items[7]?.phrase, 'hochbeet 00')

  // Opportunity matrix: eight plotted keywords, medians split the quadrants.
  const scatter = await keywordScatter(t.app, reader, a, { filter: {}, color: 'intent' })
  assert.equal(scatter.total, 12)
  assert.equal(scatter.plotted, 8)
  assert.equal(
    scatter.cells.reduce((sum, cell) => sum + cell.count, 0),
    8,
  )
  // Fixed difficulty axis, volume in whole decades, keywords without volume counted.
  assert.equal(scatter.difficulty[0], 0)
  assert.equal(scatter.difficulty.at(-1), 100)
  assert.equal(Math.log10(scatter.volume[0] ?? 0) % 1, 0)
  assert.equal(Math.log10(scatter.volume.at(-1) ?? 0) % 1, 0)
  assert.equal(scatter.unmeasured, 4)
  assert.equal(scatter.pending.length, 0)
  const q = scatter.quadrants
  assert.equal(q.quick + q.big + q.niche + q.hold, 8)
  assert.ok(scatter.median)
  assert.equal(
    (
      await library(t.app, reader, a, {
        page: 1,
        order: 'volume',
        desc: true,
        volumeMin: scatter.median.volume,
        difficultyMax: scatter.median.difficulty - 1,
      })
    ).total,
    q.quick,
  )
  await assert.rejects(keywordScatter(t.app, other, a, { filter: {}, color: 'status' }), /not_found/)

  // Page-1 movements against the measurement before and host presence.
  const [target, boundary, expired, later] = ids
  assert.ok(target && boundary && expired && later)
  const record = (id: KeywordId, observedAt: number, value: Results) =>
    addReading(t.app, editor, a, {
      id,
      reading: { kind: 'serp', source: 'manual', costCents: 0, observedAt, value },
    })
  assert.equal((await keywordSerpMoves(t.app, reader, a, { id: target })).measuredAt, null)
  await record(target, at(today - 3), serp(5, 2))
  await record(target, at(today - 1), serp(3, 4))
  const moves = await keywordSerpMoves(t.app, reader, a, { id: target })
  assert.ok(moves.measuredAt && moves.previousAt)
  assert.equal(moves.urls.find((u) => u.url === 'https://garten.example/hochbeet')?.previous, 5)
  assert.equal(moves.urls.find((u) => u.url === 'https://rival.example/hochbeet')?.previous, 2)
  assert.equal(moves.hosts.find((h) => h.host === 'rival.example')?.topTen, 1)
  // The host window ends at the selected SERP, even if other keywords have newer readings.
  await record(boundary, at(today - 30), serp(null, 8))
  await record(boundary, today * day, serp(null, 1))
  await record(expired, at(today - 31), serp(null, 2))
  await record(later, at(today - 1) + 1, serp(null, 3))
  const asOf = await keywordSerpMoves(t.app, reader, a, { id: target })
  assert.deepEqual(
    asOf.hosts.find((h) => h.host === 'rival.example'),
    {
      host: 'rival.example',
      keywords: 2,
      topTen: 2,
      average: 6,
    },
  )
  // An active provider profile wins a tie with a manual reading in both queries.
  const db = keywordOrders.withProfile(t.app, 'a'.repeat(64), 'selfhost')
  const profile = await moduleQuery('keywords', db, reader, a, z.string(), async (tx) => {
    const result = await tx.execute(sql`SELECT data.rank_profile() AS profile`)
    return z.string().parse(result.rows[0]?.profile)
  })
  await t.admin.query(
    `WITH point AS (
       INSERT INTO data.rank_point(workspace_id,keyword_id,day,profile,observed_at,source,device,market,language,location,depth,results)
       VALUES ($1,$2,$3,$4,$5,'provider','desktop','DE','de','',10,1)
       RETURNING workspace_id,keyword_id,day,profile
     )
     INSERT INTO data.rank_hit(workspace_id,keyword_id,day,profile,absolute,organic,host,url)
     SELECT workspace_id,keyword_id,day,profile,10,10,'rival.example','https://rival.example/hochbeet' FROM point`,
    [a, target, today - 1, profile, at(today - 1)],
  )
  const active = await keywordSerpMoves(db, reader, a, { id: target })
  assert.equal(active.previousAt, null)
  assert.equal(active.hosts.find((h) => h.host === 'rival.example')?.average, 9)
  assert.equal((await keywordSerpMoves(t.app, reader, a, { id: target })).previousAt, at(today - 3))
  await assert.rejects(keywordSerpMoves(t.app, owner, b, { id: target }), /not_found/)
})

await test('keyword database reads research metrics and ranking positions it did not buy itself', async () => {
  await using t = await setup()
  const { a, editor, reader } = t.fixture
  const phrases = ['Gärtner Köln', 'hochbeet holz', 'kompost', 'sand', 'erde']
  const [research, ranked, both, ownVolume, oldVolume] = (
    await importKeywords(t.app, editor, a, {
      ...market,
      source: 'manual',
      list: null,
      tracked: false,
      maximumCents: 0,
      entries: phrases.map((phrase) => ({ phrase, topic: null })),
    })
  ).ids
  assert.ok(research && ranked && both && ownVolume && oldVolume)
  // Research is matched on the folded phrase in the same market and language.
  await t.admin.query(
    `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,difficulty,cpc_minor,cpc_currency,intent,trend,measured_at)
     VALUES ($1,'DE','de','gaertner koeln','gärtner köln',880,31,120,'EUR','commercial',$3,$2),
            ($1,'DE','de','kompost','kompost',2400,null,null,null,null,'[]',$2),
            ($1,'DE','de','sand','sand',999,24,null,null,null,'[]',$2),
            ($1,'DE','de','erde','erde',470,null,null,null,null,'[]',$4),
            ($1,'AT','de','hochbeet holz','hochbeet holz',99,null,null,null,null,'[]',$2)`,
    [
      a,
      at(today - 2),
      JSON.stringify([
        { month: '2026-10-01', volume: 700 },
        { month: '2026-11-01', volume: 880 },
      ]),
      at(today - 200),
    ],
  )
  // Own readings win field by field, research fills the gaps.
  for (const [id, volume, observedAt] of [
    [both, null, at(today - 5)],
    [ownVolume, 0, at(today - 200)],
    [oldVolume, null, at(today - 1)],
  ] as const)
    await addReading(t.app, editor, a, {
      id,
      reading: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt,
        value: {
          volume,
          difficulty: 12,
          competition: null,
          cpc: null,
          intent: 'informational',
          trend: [],
        },
      },
    })
  await addReading(t.app, editor, a, {
    id: ranked,
    reading: {
      kind: 'serp',
      source: 'manual',
      costCents: 0,
      observedAt: at(today - 1),
      value: serp(4, 2),
    },
  })
  const rows = await library(t.app, reader, a, { page: 1, order: 'phrase', desc: false, size: 10 })
  const row = (id: string) => rows.items.find((item) => item.id === id)
  const metrics = (id: string) => row(id)?.metrics?.value
  const value = metrics(research)
  assert.ok(value && 'volume' in value)
  assert.deepEqual(
    [value.volume, value.difficulty, value.cpc?.minor, value.intent, value.trend.length],
    [880, 31, 120, 'commercial', 2],
  )
  const mixed = metrics(both)
  assert.ok(mixed && 'volume' in mixed)
  assert.deepEqual([mixed.volume, mixed.difficulty, mixed.intent], [2400, 12, 'informational'])
  // Filling a gap must not re-date the original reading, even if the fallback is newer.
  assert.equal(row(both)?.metrics?.observedAt, at(today - 5))
  assert.equal(row(both)?.metrics?.source, 'manual')
  assert.equal(metrics(ownVolume)?.volume, 0)
  assert.equal(row(ownVolume)?.metrics?.observedAt, at(today - 200))
  assert.equal(row(oldVolume)?.metrics?.observedAt, at(today - 1))
  const own = await keyword(t.app, reader, a, both)
  assert.deepEqual(own.entry.metrics, row(both)?.metrics)
  assert.equal(own.metricsHistory[0]?.observedAt, at(today - 5))
  assert.equal(own.metricsHistory[0]?.value.volume, null)
  // Smart lists use the age of the volume that actually won, including zero.
  for (const [operator, expected] of [
    ['stale', [ownVolume, oldVolume]],
    ['fresh', [research, both]],
    ['missing', [ranked]],
  ] as const) {
    const preview = await previewKeywordList(t.app, reader, a, {
      rules: { match: 'all', conditions: [{ field: 'data', operator }] },
    })
    assert.deepEqual(new Set(preview.items.map((item) => item.id)), new Set(expected))
  }
  // Research of another market does not count, the ranking position does.
  assert.equal(row(ranked)?.metrics ?? null, null)
  assert.equal(row(ranked)?.position?.organic, 4)
  // An absent or single position is already the complete history.
  assert.deepEqual(row(research)?.history, [])
  assert.deepEqual(row(ranked)?.history, [row(ranked)?.position])
  // Filters and the "no data" quick filter see the same values.
  const measured = await library(t.app, reader, a, {
    page: 1,
    order: 'volume',
    desc: true,
    volumeMin: 1000,
  })
  assert.deepEqual(
    measured.items.map((item) => item.id),
    [both],
  )
  // The keyword detail reads the same merged values.
  const detail = await keyword(t.app, reader, a, research)
  const single = detail.entry.metrics?.value
  assert.ok(single && 'volume' in single)
  assert.equal(single.volume, 880)
})

await test('keyword stages: own board columns per website, moves on removal, selection of all matches minus exceptions', async () => {
  await using t = await setup()
  const { a, b, editor, reader, owner, other } = t.fixture
  const ids = (
    await importKeywords(t.app, editor, a, {
      ...market,
      source: 'manual',
      list: 'Beet',
      tracked: false,
      maximumCents: 0,
      entries: Array.from({ length: 6 }, (_, i) => ({ phrase: 'beet ' + i, topic: null })),
    })
  ).ids.map((id) => KeywordId.parse(id))
  // Without stored columns the five standard columns apply.
  const start = await keywordStages(t.app, reader, a)
  assert.deepEqual(
    start.stages.map((s) => [s.key, s.name, s.count]),
    [
      ['backlog', null, 6],
      ['researched', null, 0],
      ['in_progress', null, 0],
      ['published', null, 0],
      ['archived', null, 0],
    ],
  )
  // A new column, a renamed backlog and a new order.
  const saved = await saveKeywordStages(t.app, editor, a, {
    stages: [
      { key: 'backlog', name: 'Ideen', color: 'slate' },
      { name: 'Briefing', color: 'purple' },
      ...start.stages.slice(1).map(({ key, name, color }) => ({ key, name, color })),
    ],
  })
  const briefing = saved.stages[1]
  assert.ok(briefing)
  assert.equal(briefing.name, 'Briefing')
  assert.match(briefing.key, /^s[0-9a-f]{10}$/)
  assert.equal(saved.stages[0]?.name, 'Ideen')
  // Select all matches of the filter, except two: four keywords move.
  const moved = await modifyKeywords(t.app, editor, a, {
    kind: 'bulk',
    input: {
      selection: { kind: 'filter', filter: {}, except: [ids[0]!, ids[1]!] },
      change: { type: 'status', status: briefing.key },
    },
  })
  assert.equal('changed' in moved ? moved.changed : -1, 4)
  assert.equal((await keywordStages(t.app, reader, a)).stages[1]?.count, 4)
  // A column that does not exist on this website is refused.
  await assert.rejects(
    modifyKeywords(t.app, editor, a, {
      kind: 'bulk',
      input: {
        selection: { kind: 'ids', ids: [ids[0]!] },
        change: { type: 'status', status: 'nowhere' },
      },
    }),
    /invalid_request/,
  )
  // Removing the column hands its keywords to the chosen target.
  const after = await saveKeywordStages(t.app, editor, a, {
    stages: saved.stages
      .filter((s) => s.key !== briefing.key)
      .map(({ key, name, color }) => ({ key, name, color })),
    moves: [{ from: briefing.key, to: 'published' }],
  })
  assert.equal(after.stages.find((s) => s.key === 'published')?.count, 4)
  assert.equal(after.stages.length, 5)
  // The backlog stays, other websites and readers cannot change or read the columns.
  await assert.rejects(
    async () =>
      saveKeywordStages(t.app, editor, a, { stages: [{ key: 'published', name: null, color: 'teal' }] }),
    /Invalid input/,
  )
  await assert.rejects(keywordStages(t.app, other, a), /not_found/)
  await assert.rejects(
    saveKeywordStages(t.app, reader, a, { stages: [{ key: 'backlog', name: null, color: 'slate' }] }),
    /forbidden|not_found/,
  )
  assert.equal((await keywordStages(t.app, owner, b)).stages[0]?.name, null)

  // The matrix keeps keywords with volume but without difficulty in their own lane.
  await addReading(t.app, editor, a, {
    id: ids[2]!,
    reading: {
      kind: 'metrics',
      source: 'manual',
      costCents: 0,
      observedAt: at(today - 1),
      value: {
        volume: 320,
        difficulty: null,
        competition: null,
        cpc: null,
        intent: null,
        trend: [],
      },
    },
  })
  const lane = await keywordScatter(t.app, reader, a, { filter: {}, color: 'status' })
  assert.equal(lane.plotted, 0)
  assert.equal(lane.unmeasured, 5)
  assert.deepEqual(
    lane.pending.map((cell) => [cell.count, cell.samples]),
    [[1, ['beet 2']]],
  )
  assert.deepEqual([lane.volume[0], lane.volume.at(-1)], [100, 1000])
  assert.equal(lane.median, null)
})

await test('research and profile figures are national and never reach a keyword with a place', async () => {
  await using t = await setup()
  const { a, editor, reader } = t.fixture
  const add = async (location: string | null) => {
    const saved = await importKeywords(t.app, editor, a, {
      ...market,
      location,
      source: 'manual',
      list: null,
      tracked: false,
      maximumCents: 0,
      entries: ['zahnarzt', 'kompost'].map((phrase) => ({ phrase, topic: null })),
    })
    return saved.ids.map((id) => KeywordId.parse(id))
  }
  const [national, nationalOwn] = await add(null)
  const [munich, munichOwn] = await add('Munich,Bavaria,Germany')
  assert.ok(national && nationalOwn && munich && munichOwn)
  await t.admin.query(
    `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,difficulty,cpc_minor,cpc_currency,intent,trend,measured_at)
     VALUES ($1,'DE','de','zahnarzt','zahnarzt',90500,31,120,'EUR','commercial',$3,$2),
            ($1,'DE','de','kompost','kompost',2400,20,null,null,null,'[]',$2)`,
    [a, at(today - 2), JSON.stringify([{ month: '2026-11-01', volume: 90500 }])],
  )
  // A figure the customer entered for the place itself stays.
  await addReading(t.app, editor, a, {
    id: munichOwn,
    reading: {
      kind: 'metrics',
      source: 'manual',
      costCents: 0,
      observedAt: at(today - 1),
      value: { volume: 70, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
    },
  })
  const all = await library(t.app, reader, a, { page: 1, order: 'phrase', desc: false, size: 10 })
  const metrics = (id: string) => all.items.find((item) => item.id === id)?.metrics?.value
  assert.equal(metrics(national)?.volume, 90500)
  assert.equal(metrics(munich) ?? null, null)
  assert.equal(metrics(munichOwn)?.volume, 70)
  // Not even a single field is filled from the national figures.
  assert.equal(metrics(munichOwn)?.difficulty, null)
  // The keyword with a place adds no national figure to the sums and the monthly demand.
  assert.equal(all.summary?.volume, 90500 + 2400 + 70)
  assert.equal(all.demand?.at(-1)?.volume, 90500)
  // Filter, "no data" and the detail see the same.
  const large = await library(t.app, reader, a, {
    page: 1,
    order: 'volume',
    desc: true,
    volumeMin: 1000,
  })
  assert.deepEqual(new Set(large.items.map((item) => item.id)), new Set([national, nationalOwn]))
  const missing = await previewKeywordList(t.app, reader, a, {
    rules: { match: 'all', conditions: [{ field: 'data', operator: 'missing' }] },
  })
  assert.deepEqual(
    missing.items.map((item) => item.id),
    [munich],
  )
  assert.equal((await keyword(t.app, reader, a, munich)).entry.metrics, null)
})

await test('click prices restrict currencies only on request and sort by currency', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  await importKeywords(t.app, editor, a, {
    ...market,
    source: 'manual',
    list: null,
    tracked: false,
    maximumCents: 0,
    entries: (['EUR', 'USD', 'GBP'] as const).map((currency, i) => ({
      phrase: currency,
      topic: null,
      metrics: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt: at(today - 1),
        value: {
          volume: 1,
          difficulty: null,
          competition: null,
          intent: null,
          trend: [
            { month: i === 2 ? '2024-10-01' : '2026-10-01', volume: 10 + i },
            { month: i === 2 ? '2024-11-01' : '2026-11-01', volume: 20 + i },
          ],
          cpc: { currency, minor: 300 - i * 100 },
        },
      },
    })),
  })
  const order = { order: 'cpc', page: 1, desc: false } as const
  const sorted = await library(t.app, editor, a, order)
  assert.deepEqual(
    sorted.items.map((row) => row.phrase),
    ['EUR', 'GBP', 'USD'],
  )
  assert.equal(sorted.summary?.cpcCurrency, undefined)
  assert.deepEqual(sorted.demand, [
    { month: '2026-10-01', volume: 21, counted: 2 },
    { month: '2026-11-01', volume: 41, counted: 2 },
  ])
  const prices = async (filter: { cpcMin?: number; cpcMax?: number }) =>
    (await library(t.app, editor, a, { ...order, ...filter })).items.map((row) => row.phrase)
  assert.deepEqual(await prices({ cpcMin: 200 }), ['EUR', 'USD'])
  assert.deepEqual(await prices({ cpcMax: 200 }), ['GBP', 'USD'])
  assert.deepEqual(await prices({ cpcMin: 200, cpcMax: 200 }), ['USD'])
  const bars = await keywordSpread(t.app, editor, a, { field: 'cpc', filter: {} })
  assert.equal(
    bars.counts.reduce((sum, n) => sum + n, 0),
    3,
  )
  const usd = await library(t.app, editor, a, { ...order, cpcCurrency: 'USD', cpcMin: 1 })
  assert.equal(usd.summary?.cpcCurrency, 'USD')
  assert.deepEqual(
    usd.items.map((row) => row.phrase),
    ['USD'],
  )
  for (const currency of [undefined, 'USD'] as const) {
    const preview = await previewKeywordList(t.app, editor, a, {
      rules: { match: 'all', conditions: [{ field: 'cpc', operator: 'gte', value: 1, currency }] },
    })
    assert.deepEqual(
      preview.items.map((row) => row.phrase).sort(),
      currency ? ['USD'] : ['EUR', 'GBP', 'USD'],
    )
  }
})
