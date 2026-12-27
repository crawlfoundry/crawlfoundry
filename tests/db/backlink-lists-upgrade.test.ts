// Lists of nothing but lost links counted as the list of all links before backlink_packages.sql.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { digest } from '@crawlfoundry/core'
import { beforeMigration } from './before-migration.ts'
import { market } from './market-channel-fixture.ts'

const date = (ago: number) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10)

await test('an update keeps saved lists and tells the lost links apart', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, upgrade } = await beforeMigration(resources, 'backlink_packages.sql', 'lostLinks')
  const save = async (ago: number, name: string, lost: (string | null)[]) => {
    const links = lost.map((day, i) => ({
      ...{ from: `https://${name}.example/${i}`, to: 'https://garten.example/', anchor: null },
      ...{ follow: true, first: null, lost: day },
    }))
    const body = {
      ...{ kind: 'marketLinks', domain: 'garten.example', date: date(ago), market, partial: false },
      ...{ source: 'Fixture', origin: 'snapshot', total: links.length, links },
    }
    const id = randomUUID()
    await db.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES ($1,$2,'marketLinks',$3,$4,$5,$6,$6)`,
      [f.a, id, name, body, digest(id), Date.now() - ago * 86400000],
    )
  }
  const modules = async () =>
    (
      await db.query<{ title: string; module: string }>(
        `SELECT d.title,o.module FROM data.domain_observation o
         JOIN data.document d ON d.workspace_id=o.workspace_id AND d.id=o.document_id ORDER BY d.title`,
      )
    ).rows.map(({ title, module }) => [title, module])
  await save(9, 'alle', [null, null])
  await save(6, 'gemischt', [null, date(8)])
  await save(3, 'leer', [])
  await save(2, 'verloren', [date(4), date(5)])
  await db.query('COMMIT')
  assert.deepEqual(new Set((await modules()).map(([, module]) => module)), new Set(['links']))
  await db.query('UPDATE data.domain_profile SET stale=false')
  await upgrade('all')
  assert.deepEqual(await modules(), [
    ['alle', 'links'],
    ['gemischt', 'links'],
    ['leer', 'links'],
    ['verloren', 'lostLinks'],
  ])
  // The merged entries are built again without them.
  const { rows } = await db.query<{ id: string; stale: boolean }>(
    'SELECT id,stale FROM data.domain_profile',
  )
  assert.deepEqual(
    rows.map((row) => row.stale),
    [true],
  )
  await db.query('SELECT data.domain_rebuild($1)', [rows[0]?.id])
  const { rows: left } = await db.query(
    `SELECT count(*)::integer AS n FROM data.domain_entity WHERE kind='link' AND value->>'from' LIKE 'https://verloren.%'`,
  )
  assert.deepEqual(left, [{ n: 0 }])
})
