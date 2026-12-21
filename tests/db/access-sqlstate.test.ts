import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import {
  bind,
  listScopes,
  modules,
  setDatabaseLog,
  StorageError,
  type DatabaseEvent,
  type Tx,
} from '@crawlfoundry/database'
import { codeFor } from '../../apps/server/src/transport.ts'
import { setup } from '../setup.ts'

// ADR 0013. Access guards raise CF403 (forbidden), limit backstops CF409
// (limit_reached). A violated CHECK is a programming error: it is logged and
// reaches the caller as internal_error.
await test('access guards, limits and violated checks keep their own meaning', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const raise = (state: string) => (tx: Tx) =>
    tx.execute(sql.raw(`DO $$ BEGIN RAISE EXCEPTION 'probe' USING ERRCODE='${state}'; END $$`))
  const logged: DatabaseEvent[] = []
  setDatabaseLog((event) => logged.push(event))
  try {
    await assert.rejects(t.app.write(owner, raise('CF403')), (error) => {
      assert.ok(error instanceof StorageError)
      assert.equal(codeFor(error), 'forbidden')
      return true
    })
    await assert.rejects(t.app.write(owner, raise('CF409')), (error) => {
      assert.ok(error instanceof StorageError)
      assert.equal(codeFor(error), 'limit_reached')
      return true
    })
    assert.deepEqual(logged, [])

    // A real CHECK of the keyword library, written past the service's validation.
    await assert.rejects(
      t.app.write(owner, async (tx) => {
        const [scope] = await listScopes(tx, a)
        assert.ok(scope)
        await bind(tx, scope, 'start')
        await modules.ensure(tx, scope, 'keywords')
        const now = Date.now()
        await tx.execute(sql`INSERT INTO data.keyword(workspace_id,phrase,normalized,source,market,language,
          device,location,engine,lists,tracked,created_at,updated_at)
          VALUES (${a},'Iris','iris','manual','de','de','desktop','','google','{}',false,${now},${now})`)
      }),
      (error) => {
        assert.ok(!(error instanceof StorageError))
        assert.equal(codeFor(error), 'internal_error')
        return true
      },
    )
    assert.deepEqual(logged, ['database.check_violation'])
  } finally {
    setDatabaseLog(undefined)
  }
})
