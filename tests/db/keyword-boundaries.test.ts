import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { Client } from 'pg'
import { changeModule, importKeywords, keyword, modifyKeywords, digest } from '@crawlfoundry/core'
import { bind, listScopes, trash } from '@crawlfoundry/database'
import type { ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { setup } from '../setup.ts'
import { eraseTrash } from './keyword-discovery-fixture.ts'

const body = {
  entries: [
    { phrase: 'Alpha', topic: null },
    { phrase: 'Beta', topic: null },
  ],
  tracked: false,
  maximumCents: 0,
  source: 'manual',
  list: null,
  market: 'DE',
  language: 'de',
  engine: 'google',
  device: 'desktop',
  location: null,
} satisfies ImportKeywords

await test('keyword writes, consent and withdrawal remain scoped during database waits', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner, other, editor, apiKey } = t.fixture
  const save = () => importKeywords(t.app, owner, a, body)
  const first = await save()
  const [id] = first.ids
  assert.ok(id)
  const deletion = {
    targets: first.ids.map((id) => ({ id, version: 0 })),
    change: { type: 'delete' as const, confirmed: true as const },
  }
  await importKeywords(t.app, owner, b, body)
  await suite.test('RLS filters even an unrestricted projection and excludes read grants', async () => {
    await t.app.read(editor, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      assert.equal((await tx.execute(sql`SELECT id FROM data.keyword`)).rows.length, 2)
    })
    await t.app.read(apiKey.identity, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      assert.equal((await tx.execute(sql`SELECT id FROM data.keyword`)).rows.length, 0)
    })
    await assert.rejects(keyword(t.app, apiKey.identity, a, id), { code: 'forbidden' })
    await assert.rejects(
      t.admin.query(
        'UPDATE app.workspace SET customer_id=(SELECT customer_id FROM app.workspace WHERE id=$1) WHERE id=$2',
        [b, a],
      ),
      { code: 'CF403' },
    )
  })
  await suite.test('an editor cannot bulk delete using the application', async () => {
    await assert.rejects(modifyKeywords(t.app, editor, a, deletion), { code: 'forbidden' })
  })
  await save()
  await suite.test('direct editor deletion has no effect', async () => {
    await assert.rejects(
      t.app.write(editor, async (tx) => {
        const [scope] = await listScopes(tx, a)
        assert.ok(scope)
        await bind(tx, scope, 'start')
        await tx.execute(sql`DELETE FROM data.keyword`)
      }),
      { code: 'forbidden' },
    )
  })
  const lock = new Client({ connectionString: t.urls.migrate })
  await lock.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => lock.end())
  const blocked = async () => {
    for (let i = 0; i < 200; i++) {
      if (
        (
          await lock.query(
            'SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
          )
        ).rowCount
      )
        return
      await wait(25)
    }
    throw new Error('Expected request to wait')
  }
  const toggle = (enabled: boolean, version: number) =>
    changeModule(t.app, owner, a, { level: 'organization', feature: 'keywords', enabled, version })
  await suite.test('a locked site and organization switch do not block another tenant', async () => {
    await lock.query('BEGIN')
    try {
      await lock.query('SELECT FROM app.workspace WHERE id=$1 FOR UPDATE', [a])
      const pending = toggle(false, 0)
      await blocked()
      const foreign = importKeywords(t.app, other, c, body)
      const result = await Promise.race([foreign, wait(1000, undefined, { ref: false })])
      await lock.query('COMMIT')
      await Promise.all([pending, foreign])
      assert.equal(result?.changed, 2)
    } finally {
      await lock.query('ROLLBACK')
    }
  })
  await toggle(true, 1)
  const refreshed = await save()
  const [target] = refreshed.ids
  assert.ok(target)
  await suite.test(
    'a withdrawal while a read is stalled ends it, and a reactivation makes it start over',
    async () => {
      await lock.query('BEGIN')
      try {
        await lock.query('LOCK TABLE data.keyword_reading IN ACCESS EXCLUSIVE MODE')
        const pending = keyword(t.app, editor, a, target)
        await blocked()
        await toggle(false, 2)
        await lock.query('COMMIT')
        await assert.rejects(pending, { code: 'forbidden' })
        await toggle(true, 3)

        await lock.query('BEGIN')
        await lock.query('LOCK TABLE data.keyword_reading IN ACCESS EXCLUSIVE MODE')
        const repeated = keyword(t.app, editor, a, target)
        await blocked()
        await toggle(false, 4)
        await toggle(true, 5)
        await lock.query("UPDATE data.keyword SET topic='Afterwards' WHERE id=$1", [target])
        await lock.query('COMMIT')
        // The stalled snapshot does not know the new topic, so it was not returned.
        assert.equal((await repeated).entry.topic, 'Afterwards')
      } finally {
        await lock.query('ROLLBACK')
      }
    },
  )
  await suite.test(
    'a confirmed manager deletion generates non-reversible restore receipts',
    async () => {
      await modifyKeywords(t.app, owner, a, {
        ...deletion,
        targets: refreshed.ids.map((id) => ({ id, version: 0 })),
      })
      const receipts = () => t.admin.query('SELECT FROM app.erasure')
      const before = (await receipts()).rowCount
      const worker = await t.worker()
      try {
        // Until the 30 days are over nothing is final.
        assert.deepEqual(await trash.empty(worker), { erased: 0, failed: [] })
        assert.equal((await receipts()).rowCount, before)
        await eraseTrash(t, worker)
      } finally {
        await worker.close()
      }
      for (const id of refreshed.ids) {
        assert.equal(
          (
            await t.admin.query('SELECT FROM app.erasure WHERE digest=$1', [
              digest('keyword:' + a + ':' + id),
            ])
          ).rowCount,
          1,
        )
      }
    },
  )
})
