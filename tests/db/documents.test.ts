import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { bind, listScopes } from '@crawlfoundry/database'
import { storeDocument, readDocument, deleteDocument } from '@crawlfoundry/core'
import { DocumentId, type MarketLinks } from '@crawlfoundry/contracts/documents'
import { setup } from '../setup.ts'
import { visits } from '../measurements.ts'
import { documentAccess } from './document-access.ts'

await test('shared measurements preserve provenance under owner writes and restore', async (suite) => {
  await using t = await setup()
  const { a, b, owner, apiKey } = t.fixture
  const draft = {
    id: DocumentId.parse(randomUUID()),
    version: null,
    maximumCents: 0 as const,
    title: 'Own site',
    body: visits('garten.example'),
  }
  const doc = await storeDocument(t.app, owner, a, draft)
  await assert.rejects(readDocument(t.app, apiKey.identity, a, 'traffic', draft.id), {
    code: 'forbidden',
  })
  await assert.rejects(storeDocument(t.app, owner, b, draft), { code: 'invalid_request' })
  await suite.test('the database also rejects a foreign measurement', async () => {
    await assert.rejects(
      t.app.write(owner, async (tx) => {
        const [scope] = await listScopes(tx, a)
        assert.ok(scope)
        await bind(tx, scope, 'start')
        await tx.execute(
          sql`SELECT data.save_document(${a},${randomUUID()},'traffic','Invalid',${JSON.stringify(visits('wrong.example'))}::jsonb,null,${'a'.repeat(64)})`,
        )
      }),
      { code: 'forbidden' },
    )
  })
  await suite.test('stored data cannot be reassigned to another domain', async () => {
    await assert.rejects(
      t.admin.query("UPDATE app.workspace SET domain='wrong.example' WHERE id=$1", [a]),
      { code: 'CF403' },
    )
  })
  await suite.test('market files stay immutable and scoped even on a direct SQL write', async () => {
    const body = {
      kind: 'marketLinks',
      domain: 'other.example',
      date: '2025-01-02',
      market: { market: 'DE', engine: 'google', device: 'mobile', language: 'de', location: null },
      source: 'Example index',
      origin: 'snapshot',
      partial: false,
      links: [
        {
          from: 'https://review.example/',
          to: 'https://shop.other.example/',
          follow: null,
          anchor: null,
          first: null,
          lost: null,
        },
      ],
    } satisfies MarketLinks
    const saved = await storeDocument(t.app, owner, a, {
      ...draft,
      id: DocumentId.parse(randomUUID()),
      body,
    })
    const { write, assertHidden } = documentAccess<MarketLinks>(t, body.kind, 'New')
    for (const value of [
      { ...body, date: '9999-12-31' },
      { ...body, date: '2025-02-31' },
      { ...body, domain: 'not-other.example' },
    ])
      await assert.rejects(write(value), { code: 'forbidden' })
    await assert.rejects(write(body, saved.id, saved.version), { code: 'forbidden' })
    await assertHidden(saved.id)
    await deleteDocument(t.app, owner, a, {
      id: saved.id,
      kind: body.kind,
      version: saved.version,
      confirmed: true,
    })
    await assert.rejects(storeDocument(t.app, owner, a, { ...draft, id: saved.id, body }), {
      code: 'conflict',
    })
  })
  await deleteDocument(t.app, owner, a, {
    id: doc.id,
    kind: 'traffic',
    version: doc.version,
    confirmed: true,
  })
})
