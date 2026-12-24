// A hosted installation that keeps the test profile, so played purchases still work. Every
// rule that asks for the mode sees a cloud. Switch before the first purchase of a test.
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import type { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { openDatabase, type Database, type Principal } from '@crawlfoundry/database'

export async function becomeCloud(admin: Client) {
  await admin.query('ALTER TABLE app.installation DISABLE TRIGGER USER')
  await admin.query("UPDATE app.installation SET service_mode='cloud'")
  await admin.query('ALTER TABLE app.installation ENABLE TRIGGER USER')
}

// A connection states the mode of its installation and is refused in any other one.
export const openCloud = (
  { urls, epoch }: { urls: Record<'app' | 'worker', string>; epoch: string },
  role: 'app' | 'worker',
) =>
  openDatabase({
    url: urls[role],
    role,
    epoch,
    policy,
    serviceMode: 'cloud',
    onError(error) {
      throw error
    },
  })

// What the rules in the database see in a request of this person.
export async function assertCloud(app: Database, person: Principal) {
  assert.equal(app.serviceMode, 'cloud')
  const { rows } = await app.read(person, (tx) => tx.execute(sql`SELECT app.service_mode() AS mode`))
  assert.deepEqual(rows, [{ mode: 'cloud' }])
}
