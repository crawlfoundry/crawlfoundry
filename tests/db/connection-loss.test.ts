// A connection lost between two queries fails its transaction and never ends the process.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { authConnection, type Tx } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { sql } from 'drizzle-orm'
import { Client } from 'pg'
import { setup } from '../setup.ts'

const backend = async (tx: Tx) =>
  Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0]?.pid)

await test('a transaction whose connection ends between two queries fails alone', async () => {
  const t = await setup()
  try {
    const [first, second] = [await t.worker(), await t.worker()]
    try {
      let continued = false
      await assert.rejects(
        first.process(async (tx) => {
          const pid = await backend(tx)
          await second.process((other) => other.execute(sql`SELECT pg_terminate_backend(${pid})`))
          await delay(300)
          continued = true
          return backend(tx)
        }),
      )
      assert.ok(continued, 'the loss itself threw nothing')
      assert.ok((await first.process(backend)) > 0, 'the pool opens a new connection')
    } finally {
      await first.close()
      await second.close()
    }
  } finally {
    await t.close()
  }
})

await test('a login whose guard connection ends fails alone', async () => {
  const t = await setup()
  try {
    const auth = await authConnection(t.urls.auth, t.epoch, policy)
    const other = new Client({ connectionString: t.urls.auth })
    await other.connect()
    try {
      let continued = false
      await assert.rejects(
        auth.duringLogin(async () => {
          const { rowCount } = await other.query(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='cf-login' AND datname=current_database()",
          )
          assert.equal(rowCount, 1)
          await delay(300)
          continued = true
        }),
      )
      assert.ok(continued, 'the loss itself threw nothing')
      assert.equal(await auth.duringLogin(() => Promise.resolve('in')), 'in')
    } finally {
      await other.end()
      await auth.close()
    }
  } finally {
    await t.close()
  }
})
