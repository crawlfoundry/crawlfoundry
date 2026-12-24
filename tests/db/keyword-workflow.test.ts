import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReading, importKeywords, keywordSpread, library, modifyKeywords } from '@crawlfoundry/core'
import {
  type BulkFilter,
  Filter,
  ImportKeywords,
  KeywordChange,
  KeywordId,
  rangeSteps,
  tagLimit,
} from '@crawlfoundry/contracts/keywords'
import { setup } from '../setup.ts'

const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const

await test('keyword database: status, tags, filters, pages, matrix, views and bulk stay inside the workspace', async () => {
  await using t = await setup()
  const { a, b, editor, reader, owner, other } = t.fixture
  // The contract refuses inverted ranges, other page sizes and invalid tags before the database.
  assert.equal(
    Filter.safeParse({ page: 1, order: 'volume', desc: true, volumeMin: 500, volumeMax: 10 }).success,
    false,
  )
  assert.equal(Filter.safeParse({ page: 1, order: 'volume', desc: true, size: 101 }).success, false)
  assert.equal(KeywordChange.safeParse({ type: 'tag', tag: '' }).success, false)
  // Status keys are slugs. Whether the column exists on the website the server checks.
  assert.equal(KeywordChange.safeParse({ type: 'status', status: 'Done!' }).success, false)
  assert.equal(
    ImportKeywords.safeParse({
      ...market,
      source: 'manual',
      list: null,
      tracked: false,
      tags: ['a', 'a'],
      maximumCents: 0,
      entries: [{ phrase: 'x', topic: null }],
    }).success,
    false,
  )
  const base: Filter = { page: 1, order: 'phrase', desc: false }

  // Import 30 keywords with a start stage and tags, the first 10 under a topic.
  const entries = Array.from({ length: 30 }, (_, i) => ({
    phrase: 'laufschuhe modell ' + String(i).padStart(2, '0'),
    topic: i < 10 ? 'Laufschuhe' : null,
  }))
  const imported = await importKeywords(t.app, editor, a, {
    ...market,
    source: 'manual',
    list: 'Import Herbst',
    tracked: false,
    status: 'researched',
    tags: ['saison'],
    maximumCents: 0,
    entries,
  })
  assert.equal(imported.changed, 30)

  // Every row carries stage and tags. The facet lists the workspace tags.
  const all = await library(t.app, reader, a, { ...base, size: 25 })
  assert.equal(all.total, 30)
  assert.equal(all.items.length, 25)
  assert.ok(all.items.every((row) => row.status === 'researched' && row.tags?.includes('saison')))
  assert.deepEqual(all.tags, ['saison'])
  const second = await library(t.app, reader, a, { ...base, size: 25, page: 2 })
  assert.equal(second.items.length, 5)
  assert.equal((await library(t.app, reader, a, { ...base, size: 100 })).items.length, 30)
  assert.equal((await library(t.app, reader, a, base)).items.length, 20)

  // Re-importing an existing keyword adds tags but keeps its stage.
  const again = await importKeywords(t.app, editor, a, {
    ...market,
    source: 'manual',
    list: null,
    tracked: false,
    status: 'archived',
    tags: ['saison', 'ratgeber'],
    maximumCents: 0,
    entries: [{ phrase: 'laufschuhe modell 00', topic: null }],
  })
  assert.equal(again.changed, 1)
  const first = (await library(t.app, reader, a, { ...base, text: 'modell 00' })).items[0]
  assert.ok(first)
  assert.equal(first.status, 'researched')
  assert.deepEqual(first.tags, ['saison', 'ratgeber'])

  // Single changes: status, tag, untag. Readers and strangers are refused.
  const target = [{ id: first.id, version: first.version }]
  await assert.rejects(
    modifyKeywords(t.app, reader, a, {
      targets: target,
      change: { type: 'status', status: 'published' },
    }),
    /forbidden/,
  )
  await assert.rejects(
    modifyKeywords(t.app, other, a, {
      targets: target,
      change: { type: 'status', status: 'published' },
    }),
    /not_found/,
  )
  await modifyKeywords(t.app, editor, a, {
    targets: target,
    change: { type: 'status', status: 'published' },
  })
  let row = (await library(t.app, reader, a, { ...base, text: 'modell 00' })).items[0]
  assert.ok(row)
  assert.equal(row.status, 'published')
  await modifyKeywords(t.app, editor, a, {
    targets: [{ id: row.id, version: row.version }],
    change: { type: 'untag', tag: 'saison' },
  })
  row = (await library(t.app, reader, a, { ...base, text: 'modell 00' })).items[0]
  assert.ok(row)
  assert.deepEqual(row.tags, ['ratgeber'])
  // A stale version conflicts instead of overwriting.
  await assert.rejects(
    modifyKeywords(t.app, editor, a, { targets: target, change: { type: 'tag', tag: 'alt' } }),
    /conflict/,
  )

  // Tag limit per keyword.
  for (let i = 1; i < tagLimit; i++) {
    const current = (await library(t.app, reader, a, { ...base, text: 'modell 00' })).items[0]
    assert.ok(current)
    await modifyKeywords(t.app, editor, a, {
      targets: [{ id: current.id, version: current.version }],
      change: { type: 'tag', tag: 'tag ' + i },
    })
  }
  const full = (await library(t.app, reader, a, { ...base, text: 'modell 00' })).items[0]
  assert.ok(full)
  assert.equal(full.tags?.length, tagLimit)
  await assert.rejects(
    modifyKeywords(t.app, editor, a, {
      targets: [{ id: full.id, version: full.version }],
      change: { type: 'tag', tag: 'zu viel' },
    }),
    /limit_reached/,
  )

  // Server-side filters and sorting.
  assert.equal((await library(t.app, reader, a, { ...base, status: 'published' })).total, 1)
  assert.equal((await library(t.app, reader, a, { ...base, status: 'researched' })).total, 29)
  assert.equal((await library(t.app, reader, a, { ...base, tag: 'ratgeber' })).total, 1)
  assert.equal((await library(t.app, reader, a, { ...base, tag: 'saison' })).total, 29)
  // Without metrics no keyword falls into a volume or difficulty range.
  assert.equal((await library(t.app, reader, a, { ...base, volumeMin: 0 })).total, 0)
  assert.equal((await library(t.app, reader, a, { ...base, difficultyMax: 100 })).total, 0)
  const byStage = await library(t.app, reader, a, { page: 1, order: 'status', desc: true })
  assert.equal(byStage.items[0]?.status, 'published')
  const byTopic = await library(t.app, reader, a, { page: 1, order: 'topic', desc: false })
  assert.equal(byTopic.items[0]?.topic, 'Laufschuhe')
  assert.ok((await library(t.app, reader, a, { page: 1, order: 'created', desc: true })).items.length)

  // Matrix by stage: Kanban and heat map read the same counts.
  const matrix = await library(t.app, reader, a, {
    kind: 'matrix',
    input: { axis: 'status', filter: {} },
  })
  assert.deepEqual(matrix.columns, ['backlog', 'researched', 'in_progress', 'published', 'archived'])
  assert.equal(matrix.total, 30)
  const topicRow = matrix.rows.find((r) => r.topic === 'Laufschuhe')
  assert.equal(topicRow?.cells.find((c) => c.column === 'published')?.count, 1)
  assert.equal(topicRow?.cells.find((c) => c.column === 'researched')?.count, 9)

  // Bulk by filter moves a whole stage at once.
  const bulk = await modifyKeywords(t.app, editor, a, {
    kind: 'bulk',
    input: {
      selection: { kind: 'filter', filter: { status: 'researched', topicState: 'unassigned' } },
      change: { type: 'status', status: 'in_progress' },
    },
  })
  assert.equal(bulk.changed, 20)
  assert.equal((await library(t.app, reader, a, { ...base, status: 'in_progress' })).total, 20)
  await modifyKeywords(t.app, editor, a, {
    kind: 'bulk',
    input: {
      selection: { kind: 'filter', filter: { status: 'in_progress' } },
      change: { type: 'tag', tag: 'sprint' },
    },
  })
  assert.equal((await library(t.app, reader, a, { ...base, tag: 'sprint' })).total, 20)

  // Saved views keep columns, page size, layout and the new filters.
  const view = await modifyKeywords(t.app, editor, a, {
    kind: 'createView',
    input: {
      name: 'Sprint-Board',
      state: {
        order: 'status',
        desc: false,
        columns: 'standard',
        visible: ['intent', 'volume', 'status', 'tags', 'created'],
        size: 100,
        mode: 'kanban',
        status: 'in_progress',
        tag: 'sprint',
        volumeMin: 100,
        difficultyMax: 40,
      },
    },
  })
  const views = await library(t.app, reader, a, { kind: 'views' })
  const stored = views.views.find((v) => v.id === view.view.id)
  assert.deepEqual(stored?.state.visible, ['intent', 'volume', 'status', 'tags', 'created'])
  assert.equal(stored?.state.mode, 'kanban')
  assert.equal(stored?.state.size, 100)

  // Other workspaces never see stages, tags or counts of this one.
  const foreign = await library(t.app, owner, b, { ...base, tag: 'saison' })
  assert.equal(foreign.total, 0)
  assert.deepEqual(foreign.tags, [])
  await assert.rejects(library(t.app, other, a, { ...base, tag: 'saison' }), /not_found/)

  // The database rejects malformed stage keys and tags even for the owner role.
  // Whether a key is a column of the website the server checks.
  await assert.rejects(
    t.admin.query(`UPDATE data.keyword SET status='Done!' WHERE workspace_id=$1`, [a]),
    {
      code: '23514',
    },
  )
  await assert.rejects(
    t.admin.query(`UPDATE data.keyword SET tags=ARRAY['a','a'] WHERE workspace_id=$1`, [a]),
    { code: '23514' },
  )
  await assert.rejects(
    t.admin.query(`UPDATE data.keyword SET tags=ARRAY[' lead'] WHERE workspace_id=$1`, [a]),
    { code: '23514' },
  )
})

await test('keyword database: every figure of the table filters on the server', async () => {
  await using t = await setup()
  const { a, editor, reader, other } = t.fixture
  const names = ['a', 'b', 'c', 'd'] as const
  const { ids } = await importKeywords(t.app, editor, a, {
    ...market,
    source: 'manual',
    list: null,
    tracked: false,
    maximumCents: 0,
    entries: names.map((name, i) => ({
      phrase: name,
      topic: [null, 'Garten', 'Garten | Haus'][i] ?? null,
    })),
  })
  const observedAt = Date.now() - 1000
  const figures = [
    { volume: 1000, difficulty: 10, competition: 20, cpc: 40, intent: 'commercial', before: 1250 },
    { volume: 2000, difficulty: 45, competition: 60, cpc: 250, intent: 'informational', before: 1600 },
    { volume: 3, difficulty: 80, competition: 90, cpc: 900, intent: null, before: 3 },
  ] as const
  // The fourth keyword stays without figures and without a ranking.
  for (const [i, f] of figures.entries()) {
    const id = KeywordId.parse(ids[i])
    await addReading(t.app, editor, a, {
      id,
      reading: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt,
        value: {
          volume: f.volume,
          difficulty: f.difficulty,
          competition: f.competition,
          cpc: { minor: f.cpc, currency: 'EUR' },
          intent: f.intent,
          trend: [
            { month: '2026-10-01', volume: f.before },
            { month: '2026-11-01', volume: f.volume },
          ],
        },
      },
    })
    if (i < 2)
      await addReading(t.app, editor, a, {
        id,
        reading: {
          kind: 'serp',
          source: 'manual',
          costCents: 0,
          observedAt,
          value: {
            depth: 20,
            // Every place is listed, the own page stands on 4 and 12.
            results: Array.from({ length: 20 }, (_, at) => ({
              absolute: at + 1,
              organic: at + 1,
              url: `https://${at === 3 + i * 8 ? 'garten' : 'other-' + at}.example/` + i,
              title: null,
            })),
          },
        },
      })
  }
  const found = async (filter: Partial<Filter>) =>
    (await library(t.app, reader, a, { page: 1, order: 'phrase', desc: false, ...filter })).items
      .map((row) => row.phrase)
      .join('')
  const all = await library(t.app, reader, a, { page: 1, order: 'phrase', desc: false })
  const row = all.items[0]
  assert.ok(row)
  await modifyKeywords(t.app, editor, a, {
    targets: [{ id: row.id, version: row.version }],
    change: { type: 'priority', priority: 'high' },
  })

  // Bounds are inclusive and a keyword without the value never matches.
  assert.equal(await found({ positionMin: 4, positionMax: 11 }), 'a')
  assert.equal(await found({ positionMax: 12 }), 'ab')
  assert.equal(await found({ positionBand: 'unranked' }), 'cd')
  assert.equal(await found({ cpcMin: 40, cpcMax: 250 }), 'ab')
  assert.equal(await found({ cpcMin: 251 }), 'c')
  assert.equal(await found({ competitionMin: 60 }), 'bc')
  // 27.6 percent of the volume, rounded as the column shows it: 276, 552 and 1.
  assert.equal(await found({ potentialMin: 276, potentialMax: 551 }), 'a')
  assert.equal(await found({ potentialMin: 1, potentialMax: 1 }), 'c')
  assert.equal(await found({ momentumMin: 1 }), 'b')
  assert.equal(await found({ momentumMin: 0, momentumMax: 0 }), 'c')
  assert.equal(await found({ momentumMin: -20, momentumMax: -1 }), 'a')

  // Several values of one label widen, several labels narrow the selection.
  assert.equal(await found({ intents: ['commercial', 'informational'] }), 'ab')
  assert.equal(await found({ intents: ['unknown'] }), 'cd')
  assert.equal(await found({ topics: ['Garten'] }), 'b')
  assert.equal(await found({ topics: ['Garten | Haus', null] }), 'acd')
  assert.equal(await found({ priorities: ['high'] }), 'a')
  assert.equal(await found({ priorities: ['none'] }), 'bcd')
  assert.equal(await found({ intents: ['commercial', 'informational'], topics: [null] }), 'a')

  // The distribution counts each keyword once, those without the figure apart.
  const bars = async (field: keyof typeof rangeSteps, filter: BulkFilter = {}) => {
    const { counts, missing } = await keywordSpread(t.app, reader, a, { filter, field })
    assert.equal(counts.length, rangeSteps[field].length)
    return {
      missing,
      at: counts.flatMap((n, i) => (n ? [[rangeSteps[field][i], n]] : [])),
    }
  }
  assert.deepEqual(await bars('position'), {
    missing: 2,
    at: [
      [4, 1],
      [11, 1],
    ],
  })
  assert.deepEqual(await bars('volume'), {
    missing: 1,
    at: [
      [0, 1],
      [1000, 1],
      [2000, 1],
    ],
  })
  assert.deepEqual(await bars('cpc', { positionMax: 20 }), {
    missing: 0,
    at: [
      [30, 1],
      [250, 1],
    ],
  })
  assert.deepEqual(await bars('momentum'), {
    missing: 1,
    at: [
      [-20, 1],
      [0, 1],
      [21, 1],
    ],
  })
  await assert.rejects(keywordSpread(t.app, other, a, { filter: {}, field: 'cpc' }), /not_found/)

  const base = { page: 1, order: 'phrase', desc: false }
  for (const refused of [
    { positionMin: 0 },
    { positionMin: 20, positionMax: 10 },
    { cpcMin: 300, cpcMax: 200 },
    { momentumMin: -101 },
    { competitionMax: 101 },
    { intents: [] },
    { intents: ['commercial', 'commercial'] },
    { topics: [null, null] },
  ])
    assert.equal(Filter.safeParse({ ...base, ...refused }).success, false, JSON.stringify(refused))

  // A bulk change by filter touches the same keywords as the table shows, no others.
  const bulk = await modifyKeywords(t.app, editor, a, {
    kind: 'bulk',
    input: {
      selection: { kind: 'filter', filter: { cpcMin: 200, topics: ['Garten', 'Garten | Haus'] } },
      change: { type: 'tag', tag: 'teuer' },
    },
  })
  assert.equal(bulk.changed, 2)
  assert.equal(await found({ tag: 'teuer' }), 'bc')
})
