// Lists saved before domain_list_quality.sql stay as they are, and the next one compares.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { digest } from '@crawlfoundry/core'
import { beforeMigration } from './before-migration.ts'
import { market } from './market-channel-fixture.ts'

const date = (ago: number) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10)

await test('an update keeps saved lists and their merged entries', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, upgrade } = await beforeMigration(resources, 'domain_list_quality.sql', 'list_order')
  const save = async (ago: number, phrases: string[]) => {
    const id = randomUUID()
    const rows = phrases.map((phrase) => ({
      phrase,
      organic: [{ position: 4, url: 'https://garten.example/' + phrase }],
    }))
    const body = {
      kind: 'domainSnapshot',
      domain: 'garten.example',
      date: date(ago),
      market,
      partial: false,
      source: 'Fixture',
      origin: 'snapshot',
      depth: 100,
      total: rows.length,
      rows,
    }
    await db.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES ($1,$2,'domainSnapshot','Fixture',$3,$4,$5,$5)`,
      [f.a, id, body, digest(id), Date.now() - ago * 86400000],
    )
  }
  const entries = async () =>
    (await db.query('SELECT * FROM data.domain_entity ORDER BY kind,key')).rows as unknown[]
  await save(9, ['alt', 'bleibt'])
  await save(5, ['bleibt', 'neu'])
  await db.query('COMMIT')
  const before = await entries()
  assert.equal(before.length, 3)
  await upgrade('next')
  assert.deepEqual(await entries(), before)
  const { rows } = await db.query('SELECT DISTINCT list_order FROM data.domain_observation')
  assert.deepEqual(rows, [{ list_order: null }])
  await save(1, ['bleibt'])
  const after = await db.query('SELECT key,state,lost_day FROM data.domain_entity ORDER BY key')
  assert.deepEqual(after.rows, [
    { key: 'alt', state: 'lost', lost_day: date(5) },
    { key: 'bleibt', state: 'current', lost_day: null },
    { key: 'neu', state: 'lost', lost_day: date(1) },
  ])
})
