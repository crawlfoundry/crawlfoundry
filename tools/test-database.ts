import { Client } from 'pg'
import { migrate, restore } from '@crawlfoundry/database/migrate'
import { policy } from '@crawlfoundry/core'
import type { disposablePostgres } from './postgres.ts'
import type { sharedPostgres } from './shared-postgres.ts'

type Server = Awaited<ReturnType<typeof disposablePostgres | typeof sharedPostgres>>

// Only this helper may unpause an empty, disposable predecessor automatically.
export async function testDatabase(pg: Server) {
  const upgrade = process.env.CF_TEST_UPGRADE === '1'
  if (!upgrade && 'installed' in pg) return pg.installed()
  const db = await pg.create()
  if (!upgrade) {
    await migrate(db.urls.migrate, db.epoch, policy)
    return db
  }
  await migrate(db.urls.migrate, db.epoch, policy, { baseline: true })
  const copy = await pg.create(db.name)
  const epoch = await restore(copy.urls.migrate, policy)
  const check = new Client({ connectionString: copy.urls.migrate })
  await check.connect()
  try {
    const resumed = await check.query(
      `UPDATE app.installation SET paused=false WHERE paused AND epoch=$1
      AND NOT EXISTS (SELECT FROM auth."user") AND NOT EXISTS (SELECT FROM jobs.operation)
      AND NOT EXISTS (SELECT FROM app.organization)`,
      [epoch],
    )
    if (resumed.rowCount !== 1 || epoch === db.epoch) throw new Error('Invalid upgrade rehearsal')
  } finally {
    await check.end()
  }
  return { ...copy, epoch }
}
