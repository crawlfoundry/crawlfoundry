// Shared by the tests of lasting Connect links. No network, no purchases.
import { createHash } from 'node:crypto'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { setup, type TestSystem } from '../setup.ts'

export const hash = (text: string) => createHash('sha256').update(text).digest('hex')
export const key = (name: string) => ({
  keyHash: hash(name),
  publicKey: 'spki-' + name.padEnd(44, '.'),
})
export const refused = { code: '42501' }

export async function connectCloud() {
  const t = await setup()
  await t.admin.query('ALTER TABLE app.installation DISABLE TRIGGER USER')
  await t.admin.query("UPDATE app.installation SET service_mode='cloud'")
  await t.admin.query('ALTER TABLE app.installation ENABLE TRIGGER USER')
  return t
}

// One transaction with the role and the session of a real request.
export async function role(stack: AsyncDisposableStack, url: string, epoch: string) {
  const client = new Client({ connectionString: url })
  await client.connect()
  stack.defer(() => client.end())
  return async <T = unknown>(actor: unknown, call: string, values: unknown[] = []) => {
    await client.query('BEGIN')
    try {
      await client.query(
        `SELECT set_config('cf.epoch',$1,true),set_config('cf.policy',$2,true),
          set_config('cf.credential',$3,true)`,
        [epoch, policy, actor ? JSON.stringify(actor) : ''],
      )
      const { rows } = await client.query<{ value: T }>('SELECT ' + call + ' AS value', values)
      await client.query('COMMIT')
      return rows[0]!.value
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }
  }
}
export type Run = Awaited<ReturnType<typeof role>>

// One value read as the owner of the schema.
export async function value<T>(admin: TestSystem['admin'], query: string, values: unknown[] = []) {
  const { rows } = await admin.query<{ v: T }>('SELECT (SELECT ' + query + ') AS v', values)
  return rows[0]!.v
}

export async function access(admin: TestSystem['admin'], org: string, user: string) {
  const { rows } = await admin.query<{ stamp: string; revision: string }>(
    `SELECT app.org_stamp(m) AS stamp,o.revision FROM app.membership m
      JOIN app.organization o ON o.id=m.organization_id WHERE m.organization_id=$1 AND m.user_id=$2`,
    [org, user],
  )
  return [org, rows[0]!.stamp, rows[0]!.revision]
}
export async function releaseTexts(admin: Client) {
  await admin.query(`CREATE OR REPLACE FUNCTION billing.connect_texts_released() RETURNS boolean
    LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT true $$`)
}
