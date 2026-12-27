import assert from 'node:assert/strict'
import { Client } from 'pg'
import { testDatabase } from '../tools/test-database.ts'
import { seed } from '@crawlfoundry/database/testing'
import { installation, openDatabase } from '@crawlfoundry/database'
import type { Feature } from '@crawlfoundry/contracts/modules'
import { policy } from '@crawlfoundry/core'
import { disposablePostgres } from '../tools/postgres.ts'
import { sharedPostgres } from '../tools/shared-postgres.ts'
import type { StartInput } from '@crawlfoundry/contracts/audit'
export const standard = { mode: 'sample', pageLimit: 25 } satisfies StartInput
export const euro = { maximum: 100, priceVersion: 1 }

// Tests that change roles need their own server. All others share one.
export async function setup(
  options: NonNullable<Parameters<typeof seed>[2]> = {},
  server: { own?: boolean } = {},
) {
  const pg = await (server.own ? disposablePostgres() : sharedPostgres())
  try {
    const { urls, epoch, name } = await testDatabase(pg)
    const fixture = await seed(urls.migrate, epoch, options)
    const errors: Error[] = []
    const onError = (e: Error) => {
      errors.push(e)
    }
    const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy, onError })
    const admin = new Client({ connectionString: urls.migrate })
    await admin.connect()
    const worker = async () => openDatabase({ url: urls.worker, role: 'worker', epoch, policy, onError })
    const close = async () => {
      try {
        await Promise.all([app.close(), admin.end()])
      } finally {
        await pg.close()
      }
      if (errors.length > 0) throw new AggregateError(errors, 'Unexpected queue errors')
    }
    return { pg, name, urls, epoch, app, fixture, worker, admin, close, [Symbol.asyncDispose]: close }
  } catch (error) {
    await pg.close()
    throw error
  }
}
export type TestSystem = Awaited<ReturnType<typeof setup>>

export async function setSetupModules(
  { app, admin }: Pick<TestSystem, 'app' | 'admin'>,
  owner: TestSystem['fixture']['owner'],
  hidden: Feature[],
  applyExisting = true,
) {
  await admin.query('UPDATE app.installation SET operator_id=$1 WHERE operator_id IS NULL', [
    owner.subject,
  ])
  await app.write(owner, async (tx) => {
    const current = await installation.defaults(tx)
    assert.ok(current)
    const enabled = current.available.filter((feature) => !hidden.includes(feature))
    const saved = await installation.defaults(tx, { version: current.version, enabled, applyExisting })
    assert.deepEqual(saved?.enabled, enabled)
  })
}
