import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId, areaInfo } from '@crawlfoundry/contracts/documents'
import { storeDocument, browseDocuments } from '@crawlfoundry/core'
import { setup } from '../setup.ts'
import { areaFixture } from '../area-fixture.ts'
import { documentAccess } from './document-access.ts'

await test('the SQL write path binds an immutable area snapshot to its site, area and observation', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const body = areaFixture()
  const { write, assertHidden } = documentAccess(t, body.kind, 'Test')
  for (const change of [
    { domain: 'other.example' },
    { rivals: ['shop.garten.example'] },
    { rivals: ['test.local'] },
    { rivals: ['rival.example', 'rival.example'] },
    { observedAt: Date.now() + 60000 },
    { points: [] },
    { points: [body.points[0], body.points[0]] },
    { radiusM: 1 },
    { depth: 3 },
    { points: [{ ...body.center, urls: ['https://other.example/?private=true'] }] },
    { points: [{ ...body.center, urls: [] }] },
  ])
    await assert.rejects(write({ ...body, ...change }), { code: 'forbidden' })
  const draft = {
    id: DocumentId.parse(randomUUID()),
    title: 'Mitte',
    version: null,
    maximumCents: 0 as const,
    body,
  }
  const saved = await storeDocument(t.app, owner, a, draft)
  await assert.rejects(write(body, saved.id, saved.version), { code: 'forbidden' })
  await assert.rejects(write(body), { code: 'forbidden' })
  await assertHidden(saved.id)
  await t.admin.query(
    `UPDATE data.document SET body=jsonb_set(body || '{"private":"hidden"}'::jsonb,
      '{market,private}','"hidden"'::jsonb) WHERE workspace_id=$1 AND id=$2`,
    [a, saved.id],
  )
  const index = await browseDocuments(t.app, owner, a, { kind: body.kind, page: 1 })
  assert.deepEqual(index.items[0]?.area, areaInfo(body))
  assert.ok(!JSON.stringify(index).includes('hidden'))
})
