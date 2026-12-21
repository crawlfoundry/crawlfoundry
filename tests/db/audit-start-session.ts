import assert from 'node:assert/strict'
import { policy } from '@crawlfoundry/core'
import { Client } from 'pg'
import type { TestSystem } from '../setup.ts'

// Exercise the operation triggers as a signed-in owner without using the app's input validation.
export async function withAuditStartSession(
  t: TestSystem,
  check: (app: Client, stamp: string) => Promise<void>,
) {
  const { a, owner } = t.fixture
  const app = new Client({ connectionString: t.urls.app })
  await app.connect()
  try {
    await app.query('BEGIN')
    await app.query(
      `SELECT set_config('cf.epoch',$1,true),set_config('cf.policy',$2,true),set_config('cf.credential',$3,true)`,
      [t.epoch, policy, JSON.stringify(owner)],
    )
    const [site] = (
      await app.query<{ site: string; org: string; actor: string; stamp: string }>(
        'SELECT site,org,actor,stamp FROM app.sites($1)',
        [a],
      )
    ).rows
    assert.ok(site)
    await app.query(
      `SELECT set_config('cf.site',$1,true),set_config('cf.org',$2,true),set_config('cf.actor',$3,true),
         set_config('cf.action','start',true),set_config('cf.stamp',$4,true)`,
      [site.site, site.org, site.actor, site.stamp],
    )
    await check(app, site.stamp)
    await app.query('ROLLBACK')
  } finally {
    await app.end()
  }
}
