import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { z } from 'zod'
import type { LookupRows, LookupView } from '@crawlfoundry/contracts/agent/serp-lookups'
import { saveBusinessReference } from '@crawlfoundry/core/local-businesses'
import { work } from '@crawlfoundry/database'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'

// Bought data without a research ages like the same data elsewhere (market_retention.sql).
await test('page content goes after 400 days and everything else after three years', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner } = t.fixture
  const ago = (days: number) => Date.now() - days * 86_400_000
  const page = { depth: 10, results: [{ absolute: 1, organic: 1, url: 'https://platz1.example/' }] }
  for (const days of [399, 401, 1097])
    await t.admin.query(
      `INSERT INTO data.serp_lookup(workspace_id,order_id,kind,phrase,normalized,market,language,device,
         measured_at,asked,depth,position,url,types,value,created_at)
       VALUES($1,$2,'page',$3,$3,'DE','de','desktop',$4,10,10,1,'https://garten.example/','{}',$5,$4)`,
      [a, randomUUID(), `phrase ${days}`, ago(days), JSON.stringify(page)],
    )
  const { id: business } = await saveBusinessReference(t.app, owner, a, {
    ...{ reference: '1001', name: 'Gärtnerei' },
  })
  for (const [n, days] of [1095, 1097].entries()) {
    await t.admin.query(
      `INSERT INTO data.target_check(workspace_id,number,market,language,figures,targets,created_at)
       VALUES($1,$2,'DE','de','{authority}','{firma.auditfixture}',$3)`,
      [a, n + 1, ago(days)],
    )
    await t.admin.query(
      `INSERT INTO data.target_value(workspace_id,order_id,figure,target,market,language,measured_at,value)
       VALUES($1,$2,'authority','firma.auditfixture','','',$3,40)`,
      [a, randomUUID(), ago(days)],
    )
    await t.admin.query(
      `INSERT INTO data.search_trend(workspace_id,order_id,phrase,normalized,market,language,measured_at,months,
         season,strong,index)
       VALUES($1,$2,'gartenhaus','gartenhaus','DE','de',$3,'[]','unknown','{}','{}')`,
      [a, randomUUID(), ago(days)],
    )
    const measure = randomUUID()
    await t.admin.query(
      `INSERT INTO data.business_measure(id,workspace_id,business_id,order_id,kind,market,language,measured_at,asked,received)
       VALUES($1,$2,$3,$4,'reviews','DE','de',$5,10,1)`,
      [measure, a, business, randomUUID(), ago(days)],
    )
    await t.admin.query(
      `INSERT INTO data.business_review(workspace_id,business_id,measure_id,digest,written_at,rating,photos)
       VALUES($1,$2,$3,$4,$5,5,0)`,
      [a, business, measure, randomBytes(32), ago(days)],
    )
  }
  const worker = await t.worker()
  await using end = new AsyncDisposableStack()
  end.defer(() => worker.close())
  await work.cleanup(worker)
  const count = async (table: string) =>
    (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM data.${table}`)).rows[0]?.n
  for (const table of [
    ...['target_check', 'target_value', 'search_trend', 'business_measure', 'business_review'],
  ])
    assert.equal(await count(table), 1, table)

  // The place stays when the content is gone, and the answer says why.
  const program = await server.connect('mcp')
  const list = await server.call(program, 'serp_get', { view: 'lookups', fields: ['all'] })
  const { items } = list.body.data as z.infer<typeof LookupRows>
  assert.deepEqual(items.map(({ phrase }) => phrase).sort(), ['phrase 399', 'phrase 401'])
  const lookupId = items.find(({ phrase }) => phrase === 'phrase 401')?.lookupId
  const old = await server.call(program, 'serp_get', { view: 'lookup', lookupId })
  assert.equal(old.status, 200, old.text)
  const view = old.body.data as z.infer<typeof LookupView>
  assert.deepEqual([view.position, view.results], [1, []])
  assert.ok(old.text.includes('expired'), old.text)
})
