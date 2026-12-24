import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed, type Fixture } from '@crawlfoundry/database/testing'
import { files } from '../../packages/database/src/history.ts'
import { sharedPostgres, type Kind } from '../../tools/shared-postgres.ts'

type Step = Awaited<ReturnType<typeof validateHistory>>['pending'][number]
async function run(db: Client, steps: Step[]) {
  for (const { id, source, digest } of steps) {
    await db.query(source)
    await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
  }
}

// The first schema with its sample rows, and every fiftieth one after it, are prepared once.
const stride = 50
type Notes = { epoch: string; fixture: Fixture }
function former(level: number): Kind<Notes> {
  const kind = { profile: 'test', suffix: '_former_' + level } as const
  if (level === 1)
    return {
      ...kind,
      async build(url) {
        const epoch = randomUUID()
        await migrate(url, epoch, policy, { baseline: true })
        return { epoch, fixture: await seed(url, epoch) }
      },
    }
  return {
    ...kind,
    from: former(Math.max(1, level - stride)),
    async build(url, notes) {
      const db = new Client({ connectionString: url })
      await db.connect()
      try {
        const { pending, existing } = await validateHistory(db)
        await db.query('BEGIN')
        await run(db, pending.slice(0, level - existing))
        await db.query('COMMIT')
      } finally {
        await db.end()
      }
      return notes!
    },
  }
}

// Leave the predecessor transaction open for legacy rows. Commit it before
// checking the old behavior and applying one change or every remaining step.
export async function beforeMigration(
  resources: AsyncDisposableStack,
  migration: string,
  marker?: string,
) {
  const pg = resources.use(await sharedPostgres())
  const position = files.indexOf(migration)
  assert.ok(position > 1, migration)
  const level = 1 + Math.floor((position - 1) / stride) * stride
  const { urls, notes } = await pg.prepare(former(level))
  const { epoch, fixture: f } = notes
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  resources.defer(async () => {
    if (db.getTransactionStatus() !== 'I') await db.query('ROLLBACK')
  })
  // The sample sessions and grants may be hours old by now.
  await db.query(`UPDATE auth.session SET "expiresAt"=now()+interval '2 hours';
    ALTER TABLE app.access_grant DISABLE TRIGGER USER;
    UPDATE app.access_grant SET expires_at=now()+interval '1 hour';
    ALTER TABLE app.access_grant ENABLE TRIGGER USER`)
  const { pending } = await validateHistory(db)
  const cut = pending.findIndex(({ name }) => name === migration)
  assert.ok(cut >= 0, migration)
  if (marker) assert.ok(pending[cut]?.source.includes(marker), marker)

  async function apply(steps: Step[]) {
    await db.query('BEGIN')
    await run(db, steps)
  }
  await apply(pending.slice(0, cut))
  async function upgrade(scope: 'next' | 'all') {
    assert.equal(db.getTransactionStatus(), 'I')
    const { pending: rest } = await validateHistory(db)
    assert.equal(rest[0]?.name, migration)
    if (marker) assert.ok(rest[0]?.source.includes(marker), marker)
    await apply(scope === 'next' ? rest.slice(0, 1) : rest)
    await db.query('COMMIT')
  }
  return { db, f, epoch, urls, upgrade }
}
