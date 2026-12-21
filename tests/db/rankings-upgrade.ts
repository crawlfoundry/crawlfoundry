import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'

// Each test replays the original SQL in its own cluster. Insert legacy rows
// before upgrade() commits the predecessor and applies the remaining changes.
export async function rankingsBefore(
  resources: AsyncDisposableStack,
  migration: string,
  marker: string,
) {
  const pg = resources.use(await disposablePostgres())
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const { pending } = await validateHistory(db)
  const cut = pending.findIndex(({ name }) => name === migration)
  assert.ok(cut > 0 && pending[cut]?.source.includes(marker))

  async function apply(steps: typeof pending) {
    await db.query('BEGIN')
    for (const { id, source, digest } of steps) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
  }
  await apply(pending.slice(0, cut))
  async function upgrade() {
    await db.query('COMMIT')
    const { pending: rest } = await validateHistory(db)
    assert.equal(rest[0]?.name, migration)
    assert.ok(rest[0]?.source.includes(marker))
    await apply(rest)
    await db.query('COMMIT')
  }

  async function keyword(workspace: string, phrase: string, device: 'desktop' | 'mobile' = 'desktop') {
    const id = randomUUID()
    await db.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,
         tracked,lists,created_at,updated_at)
       VALUES ($1,$2,$3,lower($3),'DE','de',$4,'google','','manual',true,'{}',1,1)`,
      [workspace, id, phrase, device],
    )
    return id
  }
  return { db, f, keyword, upgrade }
}

export function legacyTopThree(own: number | null, landing = 'https://garten.example/a') {
  return [1, 2, 3].map((organic) => ({
    absolute: organic,
    organic,
    url: organic === own ? landing : `https://www.rival${organic}.example/`,
    title: null,
  }))
}
