import assert from 'node:assert/strict'
import { mock } from 'node:test'
import type { Client } from 'pg'

const day = 86400000
// The start of the next UTC day. A local check buys only while the rest of its
// day is long enough, so a test picks its own hour instead of the current one.
export const tomorrow = (Math.floor(Date.now() / day) + 1) * day
export const noon = tomorrow + day / 2

// The area functions the worker calls read one clock in this disposable
// database. Saving and approving a schedule keeps the real time.
export async function clockOf(db: Client) {
  const set = (at: number) =>
    db.query(`CREATE OR REPLACE FUNCTION jobs.test_clock() RETURNS timestamptz LANGUAGE sql STABLE
      SET search_path=pg_catalog,pg_temp AS $$ SELECT to_timestamp(${at}/1000.0) $$`)
  await set(noon)
  const names = [
    'area_due',
    'area_claim',
    'area_step',
    'area_start',
    'area_close',
    'missing_area_points',
    'lock_area_redelivery',
    'claim_area_redelivery',
    'save_area_redelivery',
  ]
  const { rows } = await db.query<{ definition: string }>(
    `SELECT pg_get_functiondef(p.oid) AS definition FROM pg_proc p
     WHERE p.pronamespace='jobs'::regnamespace AND p.proname=ANY($1)`,
    [names],
  )
  assert.equal(rows.length, names.length)
  for (const { definition } of rows) {
    const changed = definition.replaceAll(/(?:clock|statement)_timestamp\(\)/g, 'jobs.test_clock()')
    assert.notEqual(changed, definition)
    await db.query(changed)
  }
  return set
}

// Stops the worker and the database at the same noon. The result moves both.
export async function stopAtNoon(resources: AsyncDisposableStack, db: Client) {
  const setClock = await clockOf(db)
  const move = async (now: number) => {
    await setClock(now)
    mock.timers.reset()
    mock.timers.enable({ apis: ['Date'], now })
  }
  resources.defer(() => mock.timers.reset())
  await move(noon)
  return move
}
