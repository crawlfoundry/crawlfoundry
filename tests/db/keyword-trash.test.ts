// Deleted keywords, lists, saved views and research runs wait 30 days in the trash: hidden
// everywhere, restored completely, erased by the worker.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addReading,
  createKeywordTag,
  deleteKeywordTag,
  importKeywords,
  keyword,
  keywordTags,
  library,
  modifyKeywords,
  trashService,
  updateKeywordTag,
} from '@crawlfoundry/core'
import { KeywordId, type ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { trash as store } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import { code, denied, world } from './keyword-discovery-fixture.ts'

const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const
const add = (t: TestSystem, phrases: string[], extra: Partial<ImportKeywords> = {}) =>
  importKeywords(t.app, t.fixture.owner, t.fixture.a, {
    ...market,
    source: 'manual',
    list: null,
    tracked: false,
    maximumCents: 0,
    entries: phrases.map((phrase) => ({ phrase, topic: 'Kaffee' })),
    ...extra,
  }).then(({ ids }) => ids.map((id) => KeywordId.parse(id)))
const page = { page: 1, order: 'phrase', desc: false } as const
const rows = async (t: TestSystem) => {
  const { items, total, tracked } = await library(t.app, t.fixture.owner, t.fixture.a, page)
  return { total, tracked, items: items.map((row) => ({ phrase: row.phrase, lists: row.lists })) }
}
const volume = (t: TestSystem, id: KeywordId, value: number) =>
  addReading(t.app, t.fixture.owner, t.fixture.a, {
    id,
    reading: {
      kind: 'metrics',
      source: 'manual',
      costCents: 0,
      observedAt: Date.now() - 86400000,
      value: { volume: value, difficulty: 20, competition: null, cpc: null, intent: null, trend: [] },
    },
  })

await test('deleted keywords disappear, return with everything and come back when added again', async () => {
  await using t = await setup()
  const { a, b, owner, editor, other } = t.fixture
  const trash = trashService(t.app)
  const ids = await add(t, ['kaffee', 'mühle', 'tasse'], { list: 'Shop', tags: ['neu'], tracked: true })
  await volume(t, ids[0]!, 500)
  assert.equal(
    await code(() =>
      modifyKeywords(t.app, owner, a, {
        kind: 'bulk',
        input: {
          selection: { kind: 'filter', filter: {}, expectedCount: 2 },
          change: { type: 'delete', confirmed: true },
        },
      }),
    ),
    'conflict',
  )
  const before = await rows(t)
  assert.deepEqual([before.total, before.tracked], [3, 3])
  const selection = { kind: 'ids' as const, ids: ids.slice(0, 2) }
  const remove = { selection, change: { type: 'delete' as const, confirmed: true as const } }
  assert.equal(
    await code(() => modifyKeywords(t.app, editor, a, { kind: 'bulk', input: remove })),
    'forbidden',
  )
  await modifyKeywords(t.app, owner, a, { kind: 'bulk', input: remove })
  assert.deepEqual(await rows(t), {
    total: 1,
    tracked: 1,
    items: [{ phrase: 'tasse', lists: ['Shop'] }],
  })
  assert.equal(await code(() => keyword(t.app, owner, a, ids[0]!)), 'not_found')
  assert.equal((await library(t.app, owner, a, { kind: 'lists' })).lists[0]?.count, 1)
  assert.equal((await keywordTags(t.app, owner, a)).tags[0]?.count, 1)
  // One deletion is one entry. Another website or organization never sees it.
  const [entry] = (await trash.list(owner, a, { kinds: ['keywords.keyword'] })).items
  assert.equal(entry?.label, '2 Keywords')
  await denied('other', () => trash.restore(other, a, { ids: [entry.id] }))
  await denied('b', () => trash.restore(owner, b, { ids: [entry.id] }))
  await denied('editor', () => trash.restore(editor, a, { ids: [entry.id] }))
  const refused = await add(t, [], {
    skipRefused: true,
    entries: [
      {
        phrase: 'kaffee',
        topic: null,
        metrics: {
          kind: 'metrics',
          source: 'manual',
          costCents: 0,
          observedAt: Date.now() + 86400000,
          value: { volume: 20, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
        },
      },
    ],
  })
  assert.deepEqual(refused, [])
  assert.equal((await rows(t)).total, 1)
  assert.equal((await trash.list(owner, a)).items[0]?.label, '2 Keywords')
  // Adding a phrase again brings its history back instead of starting a second one.
  const again = await importKeywords(t.app, owner, a, {
    ...market,
    source: 'manual',
    list: null,
    tracked: false,
    maximumCents: 0,
    entries: [
      { phrase: 'kaffee', topic: null },
      { phrase: 'neu', topic: null },
    ],
  })
  assert.equal(again.ids[0], ids[0])
  // Its current version allows to take exactly this change back.
  const [kaffee, fresh] = (await library(t.app, owner, a, page)).items
  assert.deepEqual(again.recalled, [{ id: ids[0], version: kaffee?.version }])
  await modifyKeywords(t.app, owner, a, {
    targets: [
      { id: kaffee!.id, version: kaffee!.version },
      { id: fresh!.id, version: 0 },
    ],
    change: { type: 'delete', confirmed: true },
  })
  assert.deepEqual(await add(t, ['kaffee']), [ids[0]])
  const back = await library(t.app, owner, a, { ...page, text: 'kaffee' })
  assert.equal(back.items[0]?.metrics?.value.volume, 500)
  assert.deepEqual(back.items[0]?.lists, ['Shop'])
  assert.deepEqual(
    (await trash.list(owner, a)).items.map((item) => item.label),
    ['neu', 'mühle'],
  )
  await trash.restore(owner, a, { ids: [entry.id] })
  // Restoring also turns the tracking on again. Adding again leaves it to the person.
  assert.deepEqual(await rows(t), { ...before, tracked: 2 })
})

await test('a list and a view return under their name unless somebody took it', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const trash = trashService(t.app)
  await add(t, ['kaffee'], { list: 'Shop' })
  const [list] = (await library(t.app, owner, a, { kind: 'lists' })).lists
  await modifyKeywords(t.app, owner, a, { kind: 'deleteList', id: list!.id })
  assert.deepEqual((await rows(t)).items, [{ phrase: 'kaffee', lists: [] }])
  assert.equal((await library(t.app, owner, a, { kind: 'lists' })).lists.length, 0)
  // Deleting twice changes nothing.
  await modifyKeywords(t.app, owner, a, { kind: 'deleteList', id: list!.id })
  const [entry, ...others] = (await trash.list(owner, a)).items
  assert.equal(others.length, 0)
  assert.deepEqual([entry?.kind, entry?.label], ['keywords.list', 'Shop'])
  const second = await modifyKeywords(t.app, owner, a, {
    kind: 'createList',
    input: { mode: 'manual', name: 'Shop' },
  })
  assert.equal(await code(() => trash.restore(owner, a, { ids: [entry!.id] })), 'duplicate')
  await modifyKeywords(t.app, owner, a, {
    kind: 'updateList',
    id: second.list.id,
    input: { name: 'Laden' },
  })
  await trash.restore(owner, a, { ids: [entry!.id] })
  assert.deepEqual((await rows(t)).items, [{ phrase: 'kaffee', lists: ['Shop'] }])

  const state = { order: 'volume', desc: true, columns: 'standard' } as const
  const { view } = await modifyKeywords(t.app, owner, a, {
    kind: 'createView',
    input: { name: 'Meine Ansicht', state },
  })
  await modifyKeywords(t.app, owner, a, { kind: 'deleteView', id: view.id })
  assert.equal((await library(t.app, owner, a, { kind: 'views' })).views.length, 0)
  const [saved] = (await trash.list(owner, a)).items
  assert.deepEqual([saved?.kind, saved?.label], ['keywords.view', 'Meine Ansicht'])
  await trash.restore(owner, a, { ids: [saved!.id] })
  assert.deepEqual(
    (await library(t.app, owner, a, { kind: 'views' })).views.map(({ name }) => name),
    ['Meine Ansicht'],
  )
})

await test('a tag and a topic return with their keywords', async () => {
  await using t = await setup()
  const { a, b, owner, editor, other } = t.fixture
  const trash = trashService(t.app)
  const [kaffee, muehle] = await add(t, ['kaffee', 'mühle', 'tasse'], {
    tags: ['neu', 'shop'],
  })
  const labels = async () => {
    const { items } = await library(t.app, owner, a, page)
    return items.map(({ topic, tags }) => [topic, ...[...(tags ?? [])].sort()])
  }
  const tag = async (name: string) =>
    (await keywordTags(t.app, owner, a)).tags.find((entry) => entry.name === name)?.id
  const newest = async (kind: string) =>
    (await trash.list(owner, a, { kinds: [kind] })).items[0] ?? assert.fail()

  const neu = (await tag('neu')) ?? assert.fail()
  assert.equal(await code(() => deleteKeywordTag(t.app, editor, a, neu)), 'forbidden')
  await deleteKeywordTag(t.app, owner, a, neu)
  assert.deepEqual(await labels(), Array(3).fill(['Kaffee', 'shop']))
  assert.equal(await tag('neu'), undefined)
  const gone = await newest('keywords.tag')
  assert.equal(gone.label, 'neu')
  await denied('other', () => trash.restore(other, a, { ids: [gone.id] }))
  await denied('b', () => trash.restore(owner, b, { ids: [gone.id] }))
  // The name is free meanwhile. Somebody who took it keeps it.
  const second = await createKeywordTag(t.app, owner, a, { name: 'neu', color: 'red' })
  assert.equal(await code(() => trash.restore(owner, a, { ids: [gone.id] })), 'duplicate')
  await updateKeywordTag(t.app, owner, a, second.tag.id, { name: 'frisch' })
  await trash.restore(owner, a, { ids: [gone.id] })
  assert.deepEqual(await labels(), Array(3).fill(['Kaffee', 'neu', 'shop']))

  const topic = (ids: (KeywordId | undefined)[], name: string) =>
    modifyKeywords(t.app, owner, a, {
      kind: 'bulk',
      input: {
        selection: { kind: 'ids', ids: ids.map((id) => id ?? assert.fail()) },
        change: { type: 'topic', topic: name },
      },
    })
  const remove = (item: string) => trash.put(owner, a, { kind: 'keywords.topic', items: [item] })
  const topics = async () => (await labels()).map(([name]) => name)
  assert.equal(
    await code(() => trash.put(editor, a, { kind: 'keywords.topic', items: ['Kaffee'] })),
    'not_found',
  )
  assert.equal(await code(() => remove('Tee')), 'not_found')
  await remove('Kaffee')
  assert.deepEqual(await topics(), [null, null, null])
  const first = await newest('keywords.topic')
  assert.equal(first.label, 'Kaffee')
  // The same name can be used and deleted again before the first one comes back.
  await topic([kaffee], 'Kaffee')
  await remove('Kaffee')
  assert.deepEqual(await topics(), [null, null, null])
  await topic([muehle], 'Geräte')
  await trash.restore(owner, a, { ids: [first.id] })
  // A new topic stays, and the first keyword belongs to the second deletion.
  assert.deepEqual(await topics(), [null, 'Geräte', 'Kaffee'])
  await trash.restore(owner, a, { ids: [(await newest('keywords.topic')).id] })
  assert.deepEqual(await topics(), ['Kaffee', 'Geräte', 'Kaffee'])
})

await test('after 30 days the worker erases keywords, lists and research runs for good', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner } = t.fixture
  const [first] = await add(t, ['kaffee', 'tasse'], { list: 'Shop' })
  await volume(t, first!, 100)
  await w.start()
  const [list] = (await library(t.app, owner, a, { kind: 'lists' })).lists
  await modifyKeywords(t.app, owner, a, {
    kind: 'bulk',
    input: {
      selection: { kind: 'ids', ids: [first!] },
      change: { type: 'delete', confirmed: true },
    },
  })
  await modifyKeywords(t.app, owner, a, { kind: 'deleteList', id: list!.id })
  const { tag } = await createKeywordTag(t.app, owner, a, { name: 'alt', color: 'red' })
  await deleteKeywordTag(t.app, owner, a, tag.id)
  await trashService(t.app).put(owner, a, { kind: 'keywords.topic', items: ['Kaffee'] })
  const topicId = '5a1e000000000009'
  await t.admin.query(
    `WITH topic AS (INSERT INTO data.discovery_own_topic(run_id,workspace_id,id,name,created_at)
       SELECT id,workspace_id,$2,'Eigenes',1 FROM data.discovery_run WHERE workspace_id=$1 AND number=1 RETURNING run_id)
     UPDATE data.discovery_candidate c SET own_topic=$2 FROM topic WHERE c.run_id=topic.run_id`,
    [a, topicId],
  )
  await trashService(t.app).put(owner, a, { kind: 'research.topic', items: [topicId] })
  await w.discovery.remove(owner, a, 1)
  const left = async () =>
    (
      await t.admin.query<{ n: number[] }>(
        `SELECT ARRAY[(SELECT count(*) FROM data.keyword WHERE workspace_id=$1),
           (SELECT count(*) FROM data.keyword_reading WHERE workspace_id=$1),
           (SELECT count(*) FROM data.keyword_list WHERE workspace_id=$1),
           (SELECT count(*) FROM data.keyword_tag WHERE workspace_id=$1),
           (SELECT count(*) FROM data.keyword WHERE workspace_id=$1 AND removed_topic IS NOT NULL),
           (SELECT count(*) FROM data.discovery_own_topic WHERE workspace_id=$1),
           (SELECT count(*) FROM data.discovery_run WHERE workspace_id=$1),
           (SELECT count(*) FROM app.trash_entry WHERE owner=$1)]::int[] AS n`,
        [a],
      )
    ).rows[0]?.n
  assert.deepEqual(await store.empty(w.worker), { erased: 0, failed: [] })
  assert.deepEqual(await left(), [2, 1, 1, 1, 2, 1, 1, 6])
  await t.admin.query('UPDATE app.trash_entry SET expires_at=1')
  assert.deepEqual(await store.empty(w.worker), { erased: 6, failed: [] })
  assert.deepEqual(await left(), [1, 0, 0, 0, 0, 0, 0, 0])
})
