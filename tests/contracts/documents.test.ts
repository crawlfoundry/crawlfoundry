import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Index, Stored, Removed, SaveDocument, DocumentId } from '@crawlfoundry/contracts/documents'
import { search as searchSample, visits } from '../measurements.ts'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'

await test('measurement files and notes belong to an explicit site, feature and access revision', async (suite) => {
  await using t = await local({ worker: false })
  const manager = await featureClient(t, 'owner')
  const editor = await featureClient(t, 'editor')
  const viewer = await featureClient(t, 'reader')
  const stranger = await featureClient(t, 'other')
  const { a, b, c } = t.fixture
  const domain = manager.data.sites.find((s) => s.workspaceId === a)?.domain
  assert.ok(domain)
  const save = 'documents/save',
    browse = 'documents/browse',
    remove = 'documents/remove'
  const draft = SaveDocument.parse({
    id: randomUUID(),
    title: 'Öffnungszeiten',
    version: null,
    body: {
      kind: 'note',
      content: 'Frühjahr',
      tags: ['Service'],
      origin: null,
      reviewed: false,
      category: 'offer',
      chamber: 'client',
      validFrom: '2026-03-01',
      validUntil: '2026-03-31',
    },
    maximumCents: 0,
  })
  const note = Stored.parse(await ok(await editor.call(save, draft)))
  const path = 'documents/note/' + draft.id
  assert.deepEqual(Stored.parse(await ok(await editor.call(save, draft))), note)
  assert.deepEqual(Stored.parse(await ok(await viewer.call(path))), note)
  await expectProblem(await manager.call(path, undefined, b), 404)
  await expectProblem(await stranger.call(path, undefined, c), 404)
  await expectProblem(await viewer.call(save, draft), 403)
  await expectProblem(await manager.call(path, undefined, a, { 'X-Crawl-Access': '' }), 403)
  await expectProblem(await editor.call(save, { ...draft, id: randomUUID(), maximumCents: 20 }), 400)
  await expectProblem(
    await editor.call(save, { ...draft, body: { ...draft.body, content: 'Changed' } }),
    409,
  )
  const revised = Stored.parse(
    await ok(
      await editor.call(save, { ...draft, title: 'Öffnungszeiten Sommer', version: note.version }),
    ),
  )
  assert.equal(revised.version, 1)
  const index = Index.parse(
    await ok(await viewer.call(browse, { kind: 'note', page: 1, text: 'Sommer' })),
  )
  assert.equal(index.total, 1)
  assert.equal(index.items[0]?.id, note.id)
  assert.deepEqual(index.items[0]?.note, {
    tags: ['Service'],
    origin: null,
    reviewed: false,
    category: 'offer',
    chamber: 'client',
    validFrom: '2026-03-01',
    validUntil: '2026-03-31',
  })
  await expectProblem(
    await editor.call(save, {
      ...draft,
      id: randomUUID(),
      body: { ...draft.body, validUntil: '2025-01-02' },
    }),
    400,
  )
  assert.equal(JSON.stringify(index).includes('Frühjahr'), false)
  const traffic = { ...draft, id: DocumentId.parse(randomUUID()), body: visits(domain) }
  const search = { ...draft, id: DocumentId.parse(randomUUID()), body: searchSample(domain) }
  for (const item of [traffic, search]) {
    await expectProblem(await editor.call(save, item), 403)
    await expectProblem(await manager.call(save, item, b), 400)
    const stored = Stored.parse(await ok(await manager.call(save, item)))
    assert.deepEqual(stored.body, item.body)
    await expectProblem(
      await manager.call(save, { ...item, version: stored.version, title: 'Other' }),
      409,
    )
  }
  await suite.test('contradictory search metrics are rejected', async () => {
    await expectProblem(
      await manager.call(save, {
        ...search,
        id: randomUUID(),
        body: { ...search.body, rows: [{ name: 'Garten', clicks: 10, impressions: 0, position: null }] },
      }),
      400,
    )
  })
  await suite.test('private parts of a referrer cannot enter storage', async () => {
    await expectProblem(
      await manager.call(save, {
        ...traffic,
        id: randomUUID(),
        body: {
          ...traffic.body,
          dimension: 'referrer',
          rows: [
            {
              ...traffic.body.rows[0],
              name: 'https://demo:fake@referrer.example/?key=sensitive#secret',
            },
          ],
        },
      }),
      400,
    )
  })
  const erase = { kind: note.kind, id: note.id, version: revised.version, confirmed: true }
  await expectProblem(await editor.call(remove, erase), 403)
  await expectProblem(await manager.call(remove, { ...erase, version: note.version }), 409)
  const erased = Removed.parse(await ok(await manager.call(remove, erase)))
  assert.deepEqual(Removed.parse(await ok(await manager.call(remove, erase))), erased)
  await expectProblem(await manager.call(save, draft), 409)
  await expectProblem(await viewer.call(path), 404)
  await suite.test('a receipt does not attest deletion of another kind or version', async () => {
    await expectProblem(await manager.call(remove, { ...erase, kind: 'report' }), 409)
    await expectProblem(await manager.call(remove, { ...erase, version: 0 }), 409)
  })
  const toggle = 'settings/modules'
  await ok(
    await manager.call(toggle, {
      level: 'organization',
      feature: 'googleSearch',
      version: 0,
      enabled: false,
    }),
  )
  await expectProblem(await viewer.call('documents/search/' + search.id), 403)
  await expectProblem(await manager.call(browse, { kind: 'search', page: 1 }), 403)
  assert.equal(Index.parse(await ok(await viewer.call(browse, { kind: 'traffic', page: 1 }))).total, 1)
})
