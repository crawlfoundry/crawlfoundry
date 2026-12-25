import { createHash } from 'node:crypto'
import { Pool } from 'pg'
import { schemaLevel } from './history.ts'
import { z } from 'zod'
import { guardClients, StorageError, verifyRole } from './connection.ts'
import { reportDatabase } from './log.ts'

export async function authConnection(url: string, epoch: string, policy: string) {
  const db = new Pool({
    connectionString: url,
    max: 5,
    options:
      '-c search_path=auth,pg_catalog -c cf.epoch=' +
      z.uuid().parse(epoch) +
      ' -c cf.policy_hash=' +
      createHash('sha256').update(policy).digest('hex'),
    application_name: 'cf-auth',
    connectionTimeoutMillis: 10000,
    statement_timeout: 20000,
  })
  db.on('error', (error) => reportDatabase('identity.unavailable', error))
  guardClients(db)
  async function assertReady() {
    if (
      (
        await db.query(
          'SELECT 1 WHERE app.login_allowed() AND (SELECT count(*) FROM cf_schema.change)=$1',
          [schemaLevel],
        )
      ).rowCount !== 1
    )
      throw new StorageError('recovery_required')
  }
  try {
    await verifyRole(db, 'auth')
    await assertReady()
  } catch (error) {
    await db.end()
    throw error
  }
  // Use a separate bounded pool. Session creation itself must always be able to acquire a connection.
  const gate = new Pool({
    connectionString: url,
    max: 4,
    application_name: 'cf-login',
    connectionTimeoutMillis: 10000,
    statement_timeout: 20000,
    idle_in_transaction_session_timeout: 30000,
  })
  gate.on('error', (error) => reportDatabase('login_guard.unavailable', error))
  guardClients(gate)
  async function duringLogin<T>(run: () => Promise<T>) {
    const c = await gate.connect()
    try {
      await c.query('BEGIN')
      await c.query("SELECT pg_advisory_xact_lock_shared(hashtext('cf.schema'))")
      await assertReady()
      const result = await run()
      await assertReady()
      await c.query('COMMIT')
      return result
    } finally {
      c.release(true)
    }
  }
  const close = async () => {
    await Promise.all([db.end(), gate.end()])
  }
  // The database clock decides whether a session has ended, as in every SQL check.
  const live = async (sessionId: string) =>
    (
      await db.query('SELECT 1 FROM auth.session WHERE id=$1 AND "expiresAt">clock_timestamp()', [
        sessionId,
      ])
    ).rowCount === 1
  // A blocked account keeps its password, so sign-in asks here before a session exists.
  const open = async (userId: string) =>
    (await db.query('SELECT 1 WHERE app.account_open($1)', [userId])).rowCount === 1
  // The operator of a hosted installation must keep the second step (second_factor.sql).
  const factorRequired = async (userId: string) =>
    (await db.query('SELECT 1 WHERE app.factor_required($1)', [userId])).rowCount === 1
  return { db, duringLogin, live, open, factorRequired, close }
}
