// Questions, answers, competitors, local measurements, stored grids and places in the trash: gone for
// every reader, back with everything that belonged to them, and erased for good after 30 days.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  browseDocuments,
  changeQuestions,
  deleteDocument,
  readAnswerResults,
  storeDocument,
  trashService,
  visibility,
} from '@crawlfoundry/core'
import { changeBusiness, readBusinesses } from '@crawlfoundry/core/local-businesses'
import { emptyTrash } from '@crawlfoundry/core/worker'
import { areaFixture } from '../area-fixture.ts'
import { mapsFixture } from '../maps-fixture.ts'
import { storeMaps } from '../maps-store.ts'
import { setup } from '../setup.ts'
import { at, config, minute, morning, selfhost } from './area-run-fixture.ts'
import { visibilityRows } from './visibility-rows.ts'

const code = (code: string) => ({ code })

await test('questions, answers and competitors leave every list and come back whole', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const bin = trashService(t.app)
  const rows = visibilityRows(t)
  const beds = await rows.question(a, 'Wer bietet Hochbeete an?')
  const pots = await rows.question(a, 'Wo gibt es Pflanzkübel?')
  const time = Date.now() - 60_000
  const first = await rows.answer(a, beds, 'openai', time, { response: 'GartenHaus.' })
  const second = await rows.answer(a, beds, 'gemini', time, { response: 'Beetwelt.' })
  await rows.answer(a, pots, 'openai', time, { response: 'GartenHaus.' })
  const rival = await rows.competitor(a, 'beetwelt.example', 'Beetwelt')
  await rows.count()
  await changeQuestions(t.app, owner, a, { action: 'topic', prompts: [beds], topic: 'Beete' })
  const read = async () => {
    const { questions, observationsTotal } = await visibility(t.app, reader, a, { page: 1 })
    const { cells } = await readAnswerResults(t.app, reader, a, { period: { days: 30 } })
    return {
      asked: questions.map(({ id, topic }) => [id, topic ?? null]).sort(),
      observationsTotal,
      cells: cells.map(({ id, mentioned }) => [id, mentioned]).sort(),
    }
  }
  // A question and its topic share one version. It may only rise, so an old draft is never saved over it.
  const stored = async () => {
    const { rows } = await t.admin.query<{ version: number }>(
      'SELECT * FROM data.document WHERE workspace_id=$1 ORDER BY id',
      [a],
    )
    return {
      rows: rows.map((row) => ({ ...row, version: undefined })),
      versions: rows.map(({ version }) => version),
    }
  }
  const before = await read()
  const documents = await stored()
  assert.equal(before.cells.length, 3)
  const kind = 'ai_visibility.question'
  const unchanged = async () => {
    const now = await stored()
    assert.deepEqual(now.rows, documents.rows)
    assert.ok(now.versions.every((version, i) => version >= documents.versions[i]!))
  }

  await suite.test('a question takes its topic and its answers along', async () => {
    await assert.rejects(bin.put(reader, a, { kind, items: [beds] }), code('forbidden'))
    await assert.rejects(bin.put(other, a, { kind, items: [beds] }), code('not_found'))
    await assert.rejects(bin.put(owner, b, { kind, items: [beds] }), code('not_found'))
    // An answer is no question, and text is no ID.
    for (const item of [first, 'beds'])
      await assert.rejects(bin.put(owner, a, { kind, items: [item] }), code('not_found'))
    const [entry] = await bin.put(owner, a, { kind, items: [beds] })
    assert.equal(entry?.label, 'Wer bietet Hochbeete an?')
    const left = await read()
    assert.deepEqual([left.asked, left.observationsTotal], [[[pots, null]], 1])
    assert.equal(left.cells.length, 1)
    // Its answers belong to the question and are no entries of their own.
    assert.equal((await bin.list(owner, a)).items.length, 1)
    await assert.rejects(bin.restore(owner, b, { ids: [entry.id] }), code('not_found'))
    await bin.restore(owner, a, { ids: [entry.id] })
    await unchanged()
    await rows.count()
    assert.deepEqual(await read(), before)
  })

  await suite.test('one answer can go alone, and needs its question to come back', async () => {
    const [entry] = await bin.put(owner, a, { kind: 'ai_visibility.answer', items: [second] })
    assert.equal(entry?.label, 'gemini: Wer bietet Hochbeete an?')
    assert.equal((await read()).observationsTotal, 2)
    const [question] = await bin.put(owner, a, { kind, items: [beds] })
    await assert.rejects(bin.restore(owner, a, { ids: [entry.id] }), code('conflict'))
    await bin.restore(owner, a, { ids: [question!.id] })
    await bin.restore(owner, a, { ids: [entry.id] })
    await unchanged()
  })

  await suite.test('a question that is being answered stays', async () => {
    await t.admin.query('UPDATE data.visibility_run SET finished_at=NULL WHERE id=$1', [first])
    await assert.rejects(bin.put(owner, a, { kind, items: [beds] }), code('conflict'))
    const batch = { action: 'delete' as const, prompts: [beds, pots], confirmed: true as const }
    const found = await changeQuestions(t.app, owner, a, batch)
    assert.deepEqual([found.done, found.refused], [[pots], [{ id: beds, reason: 'running' }]])
    await t.admin.query('UPDATE data.visibility_run SET finished_at=started_at WHERE id=$1', [first])
  })

  await suite.test('the page deletes into the trash and nothing comes back twice', async () => {
    const { version } = (await browseDocuments(t.app, owner, a, { kind: 'competitor', page: 1 }))
      .items[0]!
    const target = { kind: 'competitor' as const, id: rival, version, confirmed: true as const }
    await assert.rejects(
      deleteDocument(t.app, owner, a, { ...target, version: version + 1 }),
      code('conflict'),
    )
    const { receipt } = await deleteDocument(t.app, owner, a, target)
    // The answer got lost and the page asks again.
    const again = await deleteDocument(t.app, owner, a, target)
    assert.equal(again.receipt, receipt)
    const { items } = await bin.list(owner, a, { kinds: ['ai_visibility.competitor'] })
    assert.deepEqual(
      items.map(({ item, label }) => [item, label]),
      [[rival, 'Beetwelt']],
    )
    await rows.competitor(a, 'beetwelt.example')
    await assert.rejects(bin.restore(owner, a, { ids: [items[0]!.id] }), code('duplicate'))
    const [twin] = (await bin.list(owner, a, { kinds: [kind] })).items
    await rows.question(a, 'Wo gibt es Pflanzkübel?', false)
    await assert.rejects(bin.restore(owner, a, { ids: [twin!.id] }), code('duplicate'))
  })

  await suite.test('after 30 days nothing is left and no copy can return', async () => {
    const worker = await t.worker()
    await using end = new AsyncDisposableStack()
    end.defer(() => worker.close())
    await t.admin.query('UPDATE app.trash_entry SET expires_at=1')
    await emptyTrash(worker)
    const left = await t.admin.query('SELECT FROM data.parked_row')
    assert.equal(left.rowCount, 0)
    assert.equal((await bin.list(owner, a)).items.length, 0)
    const text = 'Wo gibt es Pflanzkübel für den Balkon?'
    const body = { kind: 'prompt', text, brand: 'GartenHaus', market: 'DE', language: 'de' } as const
    const draft = { id: pots, version: null, maximumCents: 0 as const, title: text }
    await assert.rejects(
      storeDocument(t.app, owner, a, { ...draft, body: { ...body, tracked: false } }),
      code('conflict'),
    )
  })
})

await test('local measurements leave the figures and come back', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const bin = trashService(t.app)
  const id = DocumentId.parse(randomUUID())
  const body = areaFixture(Date.parse('2025-11-02T18:00:00Z'))
  const draft = { version: null, maximumCents: 0 as const, title: 'Mitte', body }
  await storeDocument(t.app, owner, a, { ...draft, id })
  await storeMaps(t.urls, a, [mapsFixture(Date.parse('2025-11-02T18:00:00Z'))])
  const browse = async (kind: 'areaMeasurement' | 'mapsMeasurement') =>
    (await browseDocuments(t.app, owner, a, { kind, page: 1 })).items.map((item) => item.id)
  const maps = (await browse('mapsMeasurement'))[0]!
  const kind = 'local.measurement'
  const entries = await bin.put(owner, a, { kind, items: [id, maps] })
  assert.deepEqual([await browse('areaMeasurement'), await browse('mapsMeasurement')], [[], []])
  await bin.restore(owner, a, { ids: entries.map((entry) => entry.id) })
  assert.deepEqual([await browse('areaMeasurement'), await browse('mapsMeasurement')], [[id], [maps]])
  // The same grid was imported again meanwhile, though never under the ID that waits.
  const [entry] = await bin.put(owner, a, { kind, items: [id] })
  await assert.rejects(storeDocument(t.app, owner, a, { ...draft, id }), code('conflict'))
  await storeDocument(t.app, owner, a, { ...draft, id: DocumentId.parse(randomUUID()) })
  await assert.rejects(bin.restore(owner, a, { ids: [entry!.id] }), code('duplicate'))
})

await test('a stored grid waits with its single measurements, a place with its name', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const { owner } = t
  const site: WorkspaceId = t.a
  const bin = trashService(t.app)
  const kind = 'local.grid'
  const id = await t.start(config, 2)
  const grid = async () => (await t.service.list(owner, site, 1)).items.find((row) => row.id === id)
  await assert.rejects(bin.put(owner, site, { kind, items: [id] }), code('conflict'))
  t.supplier.ready = true
  await at(morning + minute, t.setClock, () => t.tick(8))
  const change = async (action: 'end' | 'delete') =>
    t.service.change(owner, site, { action, id, version: (await grid())!.version })
  await change('end')
  const before = await grid()
  const copy = await t.service.measureNow(owner, site, { id, version: before!.version })
  const runs = await t.service.runs(owner, site, id)
  assert.equal(runs.total, 1)
  assert.equal((await change('delete')).removed, true)
  assert.equal(await grid(), undefined)
  await assert.rejects(t.service.runs(owner, site, id), code('not_found'))
  // What it measured stays.
  const measured = await browseDocuments(t.app, owner, site, { kind: 'areaMeasurement', page: 1 })
  assert.equal(measured.total, 2)
  const [entry] = (await bin.list(owner, site, { kinds: [kind] })).items
  assert.equal(entry?.label, 'garden, Berlin Mitte')
  await bin.restore(owner, site, { ids: [entry.id] })
  assert.deepEqual(await grid(), before)
  assert.deepEqual(await t.service.runs(owner, site, id), runs)
  const { rows } = await t.admin.query('SELECT id FROM jobs.area_schedule WHERE source=$1', [id])
  assert.deepEqual(rows, [{ id: copy.id }])

  const save = { action: 'save', cid: '1001', placeId: null, name: 'Gartenhaus Mitte' } as const
  const place = { ...save, address: null, position: null }
  const { items } = await changeBusiness(t.app, owner, site, place)
  const business = items[0]!
  const remove = async () => {
    const { version } = (await readBusinesses(t.app, owner, site)).items[0]!
    const left = await changeBusiness(t.app, owner, site, { action: 'remove', id: business.id, version })
    assert.equal(left.items.length, 0)
    return (await bin.list(owner, site, { kinds: ['local.business'] })).items
  }
  const [removed] = await remove()
  assert.equal(removed?.label, 'Gartenhaus Mitte')
  await bin.restore(owner, site, { ids: [removed.id] })
  assert.equal((await readBusinesses(t.app, owner, site)).items[0]?.id, business.id)
  await remove()
  // Followed again, so nothing waits in the trash any more.
  assert.equal((await changeBusiness(t.app, owner, site, place)).items[0]?.id, business.id)
  assert.equal((await bin.list(owner, site, { kinds: ['local.business'] })).items.length, 0)
  await remove()
  await bin.put(owner, site, { kind, items: [id] })
  await t.admin.query('UPDATE app.trash_entry SET expires_at=1')
  await emptyTrash(t.worker)
  const left = await t.admin.query(
    'SELECT id FROM data.local_business UNION ALL SELECT id FROM data.parked_row UNION ALL SELECT id FROM jobs.area_schedule',
  )
  assert.equal(left.rowCount, 0)
})
