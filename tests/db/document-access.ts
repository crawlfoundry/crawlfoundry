import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { DocumentId, Kind } from '@crawlfoundry/contracts/documents'
import { readDocument } from '@crawlfoundry/core'
import { bind, listScopes } from '@crawlfoundry/database'
import type { TestSystem } from '../setup.ts'

// Exercise the SQL guard directly and verify the API key and a different workspace cannot read the row.
export function documentAccess<T = unknown>(t: TestSystem, kind: Kind, title: string) {
  const { a, b, owner, apiKey } = t.fixture
  const write = (value: T, id: string = randomUUID(), version: number | null = null) =>
    t.app.write(owner, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'start')
      await tx.execute(sql`SELECT data.save_document(${a},${id},${kind},${title},
        ${JSON.stringify(value)}::jsonb,${version},${'f'.repeat(64)})`)
    })
  async function assertHidden(id: DocumentId) {
    await assert.rejects(readDocument(t.app, apiKey.identity, a, kind, id), { code: 'forbidden' })
    await t.app.read(owner, async (tx) => {
      const [scope] = await listScopes(tx, b)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      assert.equal((await tx.execute(sql`SELECT id FROM data.document WHERE id=${id}`)).rows.length, 0)
    })
  }
  return { write, assertHidden }
}
