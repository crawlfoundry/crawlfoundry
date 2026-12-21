import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  DocumentId,
  Index,
  KnowledgePage,
  KnowledgeSelection,
  documentPage,
  type Note,
  type Stored,
} from '@crawlfoundry/contracts/documents'
import { changeModule, readBriefing, storeDocument } from '@crawlfoundry/core'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'

await test('knowledge checks only the selected site, versions, chambers and current UTC dates', async () => {
  await using t = await local({ worker: false })
  const { a, b, owner, apiKey } = t.fixture
  const viewer = await featureClient(t, 'reader')
  const manager = await featureClient(t, 'owner')
  const day = new Date().toISOString().slice(0, 10)
  const save = (body: Note | Extract<Stored['body'], { kind: 'profile' }>, title = 'Source') =>
    storeDocument(t.db, owner, a, {
      id: DocumentId.parse(randomUUID()),
      title,
      body,
      version: null,
      maximumCents: 0,
    })
  const note = (fields: Partial<Note> = {}) =>
    save({
      kind: 'note',
      origin: '/shop',
      content: 'Private text',
      tags: ['Öffnungszeiten'],
      chamber: 'client',
      reviewed: true,
      category: 'fact',
      ...fields,
    })
  const profile = await save(
    { kind: 'profile', brand: 'Shop', audience: 'Readers', offer: 'Books', tone: null },
    'Shop',
  )
  const current = await note({ validFrom: day, validUntil: day })
  const other = await note({ chamber: 'competitor' })
  const legacy = await note({ chamber: undefined, category: undefined, origin: null })
  const expired = await note({ validUntil: '2000-01-01' })
  const future = await note({ validFrom: '2200-01-01' })
  const draft = await note({ reviewed: false })
  const ref = ({ id, version, kind, body }: Stored) => ({
    id,
    version,
    kind,
    chamber: body.kind === 'note' ? (body.chamber ?? 'unknown') : 'client',
  })
  const query = KnowledgeSelection.parse({
    workspaceId: a,
    entries: [other, current, legacy, profile].map(ref),
  })
  const path = 'documents/briefing'
  const result = KnowledgePage.parse(await ok(await viewer.call(path, query)))
  assert.deepEqual(result.entries.map(ref), query.entries)
  assert.equal(result.workspaceId, a)
  assert.equal(result.entries[0]?.body.kind, 'note')
  await expectProblem(await viewer.call(path, { ...query, revision: result.revision + 1 }), 409)
  for (const bad of [draft, future, expired].map(ref).concat([
    { ...ref(other), chamber: 'client' },
    { ...ref(legacy), chamber: 'industry' },
    { ...ref(profile), chamber: 'competitor' },
    { ...ref(profile), kind: 'note' },
    { ...ref(other), version: 1 },
    { ...ref(other), id: DocumentId.parse(randomUUID()) },
  ])) {
    await expectProblem(
      await viewer.call(path, { workspaceId: a, entries: [ref(current), bad] }),
      409,
      'conflict',
    )
  }
  for (const entries of [
    [],
    [ref(current), ref(current)],
    [{ ...ref(current), kind: 'report' }],
    [{ ...ref(current), content: 'draft' }],
    Array.from({ length: documentPage + 1 }, () => ({ ...ref(current), id: randomUUID() })),
  ])
    await expectProblem(await viewer.call(path, { workspaceId: a, entries }), 400)
  await expectProblem(await viewer.call(path, { ...query, workspaceId: b }), 409)
  await expectProblem(await manager.call(path, { ...query, workspaceId: b }, b), 409)
  await expectProblem(await viewer.call(path, query, a, { 'X-Crawl-Access': '' }), 403)
  await assert.rejects(readBriefing(t.db, apiKey.identity, a, query), { code: 'forbidden' })

  const browse = async (knowledge: object, page = 1) =>
    Index.parse(await ok(await viewer.call('documents/browse', { kind: 'note', knowledge, page })))
  for (const [state, expected] of [
    ['expired', expired],
    ['upcoming', future],
    ['open', draft],
    ['missing', legacy],
  ] as const) {
    const index = await browse({ state })
    assert.deepEqual(
      index.items.map((row) => row.id),
      [expected.id],
    )
  }
  const filtered = await browse({
    category: 'fact',
    chamber: 'client',
    state: 'ready',
    meta: 'o\u0308ffnungs',
  })
  assert.deepEqual(
    filtered.items.map((item) => item.id),
    [current.id],
  )
  assert.equal(filtered.noteTotal, 6)
  assert.equal(JSON.stringify(filtered).includes('Private text'), false)
  const groups = await browse({ grouped: true })
  assert.deepEqual(groups.items, [])
  assert.equal(groups.total, 4)
  assert.equal(groups.sources?.find((g) => g.kind === 'note' && g.chamber === 'client')?.total, 4)
  assert.equal(groups.sources?.find((g) => g.kind === 'note' && g.chamber === 'client')?.ready, 1)
  assert.equal((await browse({ chamber: 'unknown', origin: null })).items[0]?.id, legacy.id)
  assert.equal((await browse({ origin: '/SHOP' })).total, 0)
  assert.equal((await browse({ grouped: true, meta: '/SHOP', state: 'ready' })).total, 2)
  assert.equal(JSON.stringify(groups).includes('Private text'), false)
  await expectProblem(
    await viewer.call('documents/browse', { kind: 'report', page: 1, knowledge: {} }),
    400,
  )

  for (let i = 0; i < documentPage; i++) await note({ origin: '/page-' + i })
  await expectProblem(await viewer.call(path, { ...query, revision: result.revision }), 409)
  await note({ origin: '/Shop' })
  assert.equal((await browse({ grouped: true, chamber: 'client', meta: '/SHOP' })).total, 2)
  for (const knowledge of [
    { chamber: 'client', state: 'ready' },
    { grouped: true, state: 'ready' },
  ]) {
    const one = await browse(knowledge)
    const two = await browse(knowledge, 2)
    assert.equal(one.revision, two.revision)
    assert.equal((one.sources ?? one.items).length, documentPage)
    assert.equal((two.sources ?? two.items).length, one.total - documentPage)
    assert.equal(
      new Set(
        [...(one.sources ?? one.items), ...(two.sources ?? two.items)].map((s) => JSON.stringify(s)),
      ).size,
      one.total,
    )
  }
  await storeDocument(t.db, owner, a, {
    id: current.id,
    version: current.version,
    title: 'Revised',
    body: current.body,
    maximumCents: 0,
  })
  await expectProblem(await viewer.call(path, query), 409)
  await ok(
    await manager.call('documents/remove', { ...ref(other), chamber: undefined, confirmed: true }),
  )
  await expectProblem(
    await viewer.call(path, { workspaceId: a, entries: [ref(legacy), ref(other)] }),
    409,
  )
  await changeModule(t.db, owner, a, {
    feature: 'knowledge',
    level: 'organization',
    enabled: false,
    version: 0,
  })
  await expectProblem(await viewer.call(path, { workspaceId: a, entries: [ref(legacy)] }), 403)
  await expectProblem(
    await viewer.call('documents/browse', { kind: 'note', knowledge: { grouped: true }, page: 1 }),
    403,
  )
})
