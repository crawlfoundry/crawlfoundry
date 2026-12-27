import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { suggestionGap } from '../../packages/core/src/keyword-discovery.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'

// The Discovery fixture skips this pace, so its rules are checked here.
await test('all services share one pace for Google suggestions, and no other role takes a turn', async () => {
  await using stack = new AsyncDisposableStack()
  const pg = stack.use(await sharedPostgres())
  const { urls } = await pg.installed()
  const connect = async (connectionString: string) => {
    const db = new Client({ connectionString })
    await db.connect()
    stack.defer(() => db.end())
    return db
  }
  const [admin, app, worker, auth] = [
    await connect(urls.migrate),
    await connect(urls.app),
    await connect(urls.worker),
    await connect(urls.auth),
  ]
  const take = async (db: Client, gap: number, patience: number) =>
    (
      await db.query<{ wait: number }>('SELECT app.take_autocomplete_slot($1,$2) AS wait', [
        gap,
        patience,
      ])
    ).rows[0]!.wait
  const next = async () =>
    Number(
      (await admin.query<{ at: string }>('SELECT next_at AS at FROM app.autocomplete_pace')).rows[0]!.at,
    )
  // A gap of ten seconds leaves enough time for the following calls.
  const gap = 10_000
  assert.equal(await take(worker, gap, 0), 0)
  const first = await next()
  const wait = await take(app, gap, 30_000)
  assert.ok(wait > 0 && wait <= gap, String(wait))
  assert.equal(await next(), first + gap)
  await take(worker, suggestionGap, 60_000)
  assert.equal(await next(), first + gap + 250)

  // Whoever does not want to wait that long takes nothing.
  assert.equal(await take(app, gap, 0), -1)
  assert.equal(await next(), first + gap + 250)
  for (const [db, step, patience] of [
    [admin, gap, 30_000],
    [auth, gap, 30_000],
    [worker, 49, 30_000],
    [worker, gap, 600_001],
  ] as const)
    await assert.rejects(take(db, step, patience), { code: '42501' })
  assert.equal(await next(), first + gap + 250)

  for (const db of [auth, worker])
    await assert.rejects(db.query('SELECT app.operator_suggestions(false)'), { code: '42501' })
  await assert.rejects(app.query('UPDATE app.autocomplete_pace SET enabled=false'), { code: '42501' })
  await worker.query('SELECT app.pause_suggestions()')
  assert.equal(await take(app, gap, 600_000), -1)
  assert.equal(await take(worker, gap, 600_000), -1)
  assert.equal(await next(), first + gap + 250)
  await admin.query('UPDATE app.autocomplete_pace SET paused_until=0,enabled=false')
  assert.equal(await take(worker, gap, 600_000), -1)
  await admin.query('UPDATE app.autocomplete_pace SET enabled=true')
  assert.ok((await take(worker, gap, 600_000)) >= 0)
})
