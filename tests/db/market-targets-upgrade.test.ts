// market_targets.sql on an installation with saved lists and open orders.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { beforeMigration } from './before-migration.ts'
import { market } from './market-channel-fixture.ts'
import { date, saveBody } from './market-targets-fixture.ts'

await test('an update keeps lists, orders and what blocks a purchase', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, epoch, upgrade } = await beforeMigration(resources, 'market_targets.sql', 'target_key')
  const t = { admin: db }
  await saveBody(t, f.a, 'domainSnapshot', 4, {
    origin: 'snapshot',
    depth: 100,
    total: 1,
    rows: [{ phrase: 'rosen', organic: [{ position: 4, url: 'https://garten.example/rosen' }] }],
  })
  await saveBody(t, f.a, 'marketLinks', 2, { origin: 'snapshot', total: 0, links: [] })
  const order = (state: 'queued' | 'unresolved', key: string, report?: object) => {
    const at = Date.now() - 40 * 86400000
    const settled = state === 'unresolved'
    return db.query(
      `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
         access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,
         created_at,expires_at,accepted_at,sent_at,settled_at,charged)
       VALUES ($1,$2,$3,$4,$5,'fixture','x','x','x',$6,$7,$8,'domainSnapshot',$9,6,1,$10,$11,$10,$12,$12,$13)`,
      [
        randomUUID(),
        f.a,
        f.org,
        f.customerA,
        epoch,
        'e'.repeat(64),
        key.repeat(64),
        JSON.stringify({
          selection: {
            kind: 'domainSnapshot',
            domain: 'garten.example',
            market,
            from: date(),
            to: date(),
            page: 1,
          },
          simulated: true,
          ...(report && { report }),
        }),
        state,
        at,
        at + 600000,
        settled ? at : null,
        settled ? 0 : null,
      ],
    )
  }
  await order('unresolved', 'a')
  await order('queued', 'b')
  await db.query('COMMIT')
  const lists = async () =>
    (
      await db.query('SELECT to_jsonb(o)-$1::text AS o FROM data.domain_observation o ORDER BY id', [
        'target_key',
      ])
    ).rows as unknown[]
  const orders = async () =>
    (await db.query('SELECT * FROM jobs.market_order ORDER BY id')).rows as unknown[]
  const before = { lists: await lists(), orders: await orders() }
  await upgrade('next')
  assert.deepEqual({ lists: await lists(), orders: await orders() }, before)
  const { rows } = await db.query('SELECT DISTINCT target_key FROM data.domain_observation')
  assert.deepEqual(rows, [{ target_key: null }])

  // An unclear order of the whole domain still allows no second one.
  await assert.rejects(order('queued', 'a'), { code: '23505' })
  await assert.rejects(order('queued', 'b'), { code: '23505' })
  // One of a folder leaves that to the function that knows the time.
  const report = { type: 'targetKeywords', target: { scope: 'folder', path: '/blog' } }
  await order('unresolved', 'c', report)
  await order('queued', 'c', report)
  await assert.rejects(order('queued', 'c', report), { code: '23505' })

  // The database asks for the agreement of the supplier before it shows the new kinds.
  const guarded = await db.query<{ using: string }>(
    `SELECT pg_get_expr(polqual,polrelid) AS using FROM pg_policy WHERE polname='market_channel'`,
  )
  assert.match(guarded.rows[0]?.using ?? '', /targetReport.*targetLinkReport/s)
})
