// Who may reach the pause, kept answers, retries and clicks (order_reliability.sql).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { keywordWork, marketOrders } from '@crawlfoundry/database'
import { Client } from 'pg'
import { setup } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { order } from './market-dispatch-fixture.ts'

const id = randomUUID()
const tables = ['jobs.supplier_pause', 'jobs.market_answer']
const workerOnly = [
  `jobs.supplier_down('${id}')`,
  'jobs.supplier_up()',
  `jobs.requeue_keyword_order('${id}','${id}','${id}',1)`,
  `jobs.keyword_order_failure('${id}','busy')`,
  `jobs.retry_market_order('${id}',1)`,
  `jobs.retry_keyword_order('${id}','${id}','${id}',1)`,
  `jobs.keep_market_answer('${id}',current_date,'{}')`,
  "jobs.market_answer_due('x',1)",
  `jobs.deliver_market_answer('${id}','x','{}','${id}','x','{}')`,
]
const internal = [
  `jobs.supplier_turn('${id}',1,1)`,
  'jobs.supplier_wake(1)',
  `billing.supplier_invoices('${id}',0,1)`,
  `billing.supplier_spend('${id}',1)`,
]

await test('no role reaches what belongs to another role, account or workspace', async () => {
  await using t = await setup()
  const { a, org } = t.fixture
  await using resources = new AsyncDisposableStack()
  const open = async (connectionString: string) => {
    const client = new Client({ connectionString })
    await client.connect()
    resources.defer(() => client.end())
    return client
  }
  const app = await open(t.urls.app)
  const worker = await open(t.urls.worker)
  const denied = (client: Client, statement: string) =>
    assert.rejects(client.query(statement), { code: '42501' }, statement)

  for (const client of [app, worker]) {
    for (const table of tables) {
      await denied(client, `SELECT * FROM ${table}`)
      await denied(client, `DELETE FROM ${table}`)
    }
    for (const call of internal) await denied(client, `SELECT ${call}`)
  }
  for (const call of workerOnly) await denied(app, `SELECT ${call}`)
  await denied(worker, 'SELECT jobs.supplier_outage()')
  await denied(worker, `SELECT jobs.bundle_market('${id}','${id}','${id}','domain')`)

  // An approved order joins a click only in the request that approved it.
  const config = marketSupplier(t, a)
  const paid = await order(t, config, 'mine.example')
  await denied(app, `SELECT jobs.bundle_market('${a}','${paid}','${id}','domain')`)

  // A raised lease of the right order says nothing about another workspace.
  await t.admin.query(
    `UPDATE jobs.market_order SET state='checking',generation=1,sent_at=accepted_at,
       lease_until=extract(epoch FROM clock_timestamp())*1000+60000 WHERE id=$1`,
    [paid],
  )
  const db = await t.worker()
  resources.defer(() => db.close())
  assert.equal(await marketOrders.retry(db, paid, 2), false)
  assert.equal(await marketOrders.retry(db, randomUUID(), 1), false)
  const foreign = { id: paid, workspaceId: a, organizationId: org }
  assert.equal(await keywordWork.retry(db, foreign as Parameters<typeof keywordWork.retry>[1], 1), false)
  assert.equal(await marketOrders.retry(db, paid, 1), true)
  const { rows } = await t.admin.query(
    'SELECT state,retries,sent_at FROM jobs.market_order WHERE id=$1',
    [paid],
  )
  assert.deepEqual(rows, [{ state: 'queued', retries: 1, sent_at: null }])

  // Deleting the order deletes the kept answer with it.
  const { rows: link } = await t.admin.query<{ rule: string }>(
    `SELECT confdeltype AS rule FROM pg_constraint WHERE conrelid='jobs.market_answer'::regclass AND contype='f'`,
  )
  assert.deepEqual(link, [{ rule: 'c' }])
})
