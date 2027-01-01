import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { sql } from 'drizzle-orm'
import { keywords } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { importKeywords, library, modifyKeywords } from '@crawlfoundry/core'
import { Priority } from '@crawlfoundry/contracts/keywords'
import { setup } from '../setup.ts'

const market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
  engine: 'google',
} as const

await test('list, saved view, and keyword planning constraints + RLS enforce tenant and role boundaries', async () => {
  await using t = await setup()
  const { a, b, c, editor, reader, other, owner } = t.fixture

  // Editor creates manual list and smart list, imports keywords into manual list.
  const manual = await modifyKeywords(t.app, editor, a, {
    kind: 'createList',
    input: { mode: 'manual', name: 'Q2 Planung' },
  })
  assert.equal(manual.list.mode, 'manual')
  assert.equal(manual.list.count, 0)

  const imported = await importKeywords(t.app, editor, a, {
    ...market,
    source: 'manual',
    list: 'Q2 Planung',
    tracked: false,
    maximumCents: 0,
    entries: [
      { phrase: 'e-bike kaufen', topic: 'Kaufberatung' },
      { phrase: 'fahrrad leasing', topic: null },
    ],
  })
  assert.equal(imported.changed, 2)

  // Reader can read lists & views, cannot create/update/delete or bulk modify.
  const readerLists = await library(t.app, reader, a, { kind: 'lists' })
  assert.equal(readerLists.lists.length, 1)
  assert.equal(readerLists.lists[0]?.count, 2)

  await assert.rejects(
    modifyKeywords(t.app, reader, a, {
      kind: 'createList',
      input: { mode: 'manual', name: 'Blocked' },
    }),
    /forbidden/,
  )
  await assert.rejects(
    modifyKeywords(t.app, reader, a, {
      kind: 'createView',
      input: { name: 'ReaderView', state: { order: 'volume', desc: true, columns: 'standard' } },
    }),
    /forbidden/,
  )

  // Cross-tenant and sibling workspace isolation.
  assert.equal((await library(t.app, owner, b, { kind: 'lists' })).lists.length, 0)
  await assert.rejects(library(t.app, other, a, { kind: 'lists' }), /not_found/)
  await assert.rejects(library(t.app, editor, c, { kind: 'views' }), /not_found/)

  // Duplicate list name rejects cleanly without breaking session.
  await assert.rejects(
    modifyKeywords(t.app, editor, a, {
      kind: 'createList',
      input: { mode: 'manual', name: 'Q2 Planung' },
    }),
    /duplicate/,
  )

  // Rename manual list updates both data.keyword_list and data.keyword.lists[].
  const renamed = await modifyKeywords(t.app, owner, a, {
    kind: 'updateList',
    id: manual.list.id,
    input: { name: 'Sommer Kampagne' },
  })
  assert.equal(renamed.list.name, 'Sommer Kampagne')
  assert.equal(renamed.list.count, 2)
  const libAfterRename = await library(t.app, reader, a, {
    page: 1,
    order: 'phrase',
    desc: false,
    list: 'Sommer Kampagne',
  })
  assert.equal(libAfterRename.total, 2)
  assert.deepEqual(libAfterRename.lists, ['Sommer Kampagne'])

  // Database CHECK constraints guard planning fields, lists, and saved views.
  await assert.rejects(
    t.admin.query(`UPDATE data.keyword SET priority='urgent' WHERE workspace_id=$1`, [a]),
    { code: '23514' },
  )
  await assert.rejects(
    t.admin.query(`UPDATE data.keyword SET target_page='javascript:alert(1)' WHERE workspace_id=$1`, [
      a,
    ]),
    { code: '23514' },
  )
  await assert.rejects(
    t.admin.query(
      `INSERT INTO data.keyword_list(workspace_id,name,mode,rules,created_at,updated_at)
       VALUES($1,'   ','manual',NULL,1000,1000)`,
      [a],
    ),
    { code: '23514' },
  )
  await assert.rejects(
    t.admin.query(
      `INSERT INTO data.keyword_saved_view(workspace_id,name,state,created_at,updated_at)
       VALUES($1,'BadView','[]'::jsonb,1000,1000)`,
      [a],
    ),
    { code: '23514' },
  )

  // Ensure cf_app cannot bypass workspace RLS directly.
  const appClient = new Client({ connectionString: t.urls.app })
  await appClient.connect()
  try {
    const leaked = await appClient.query(`SELECT id FROM data.keyword_list WHERE workspace_id=$1`, [a])
    assert.equal(leaked.rows.length, 0)
  } finally {
    await appClient.end()
  }

  // Delete manual list removes list membership without erasing keywords.
  const removal = { kind: 'deleteList', id: manual.list.id } as const
  await assert.rejects(modifyKeywords(t.app, editor, a, removal), /forbidden/)
  const deleted = await modifyKeywords(t.app, owner, a, removal)
  assert.equal(deleted.deleted, true)
  const afterDelete = await library(t.app, reader, a, { page: 1, order: 'phrase', desc: false })
  assert.equal(afterDelete.total, 2)
  assert.deepEqual(afterDelete.lists, [])
  assert.ok(Priority.safeParse('high').success)
  assert.ok(randomUUID())
})

await test('creating and renaming lists use the whole-library plan even with stale statistics', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  await moduleCommand('keywords', t.app, editor, a, async (tx, s) => {
    const plan = async () => {
      const row = await tx.execute(sql`SELECT current_setting('enable_nestloop') AS loops,
        current_setting('work_mem') AS memory`)
      assert.equal(row.rows[0]?.loops, 'off')
      assert.equal(row.rows[0]?.memory, '64MB')
    }
    await tx.execute(sql`SET LOCAL enable_nestloop=on`)
    const made = await keywords.createList(tx, s, { name: 'Rad', mode: 'manual' }, Date.now())
    assert.equal(made.status, 'ok')
    await plan()
    await tx.execute(sql`SET LOCAL enable_nestloop=on`)
    const renamed = await keywords.updateList(tx, s, made.list.id, { name: 'Räder' }, Date.now())
    assert.equal(renamed.status, 'ok')
    assert.equal(renamed.list.name, 'Räder')
    await plan()
  })
})

await test('invalid text reaching PostgreSQL still yields an input error', async () => {
  await using t = await setup()
  const read = (text: string) =>
    t.app.read(
      t.fixture.editor,
      async (tx) => (await tx.execute(sql`SELECT ${text}::text AS word`)).rows[0],
    )
  await assert.rejects(read('a\0b'), { code: 'invalid_request' })
  assert.equal((await read('a b'))?.word, 'a b')
})
