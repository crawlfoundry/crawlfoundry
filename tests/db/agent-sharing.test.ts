import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { agentContext, digest } from '@crawlfoundry/core'
import { bind, listScopes, type Principal } from '@crawlfoundry/database'
import { agentServer, origin, type Channel, type Program } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { marketReceipt } from './market-channel-fixture.ts'
import { account, fresh, opened, order, row, run, supplier, towns } from './local-volume-fixture.ts'

// Bought data leaves the app only on a way that the stored supplier agreement names.
// Metrics and search results are in keyword-channels.test.ts, which has a real purchase.
const programOf = ({ token, channel, address }: Program, area: AgentArea): Principal => ({
  kind: channel,
  digest: digest(token),
  client: '',
  resource: origin + address,
  area,
  right: 'read',
})
const count = (t: TestSystem, actor: Principal, table: 'document' | 'local_volume') =>
  t.app.read(actor, async (tx) => {
    const [scope] = await listScopes(tx, t.fixture.a)
    assert.ok(scope)
    await bind(tx, scope, 'read')
    const { rows } = await tx.execute(
      table === 'document'
        ? sql`SELECT kind AS name,count(*)::int AS n FROM data.document GROUP BY kind ORDER BY kind`
        : sql`SELECT 'volume' AS name,count(*)::int AS n FROM data.local_volume`,
    )
    return Object.fromEntries(rows.map(({ name, n }) => [name, n])) as Record<string, number>
  })

for (const channel of ['api', 'mcp'] satisfies Channel[])
  await test(`the search volume of a town as ${channel}`, async () => {
    await using t = await setup()
    await using server = await agentServer(t)
    await towns(t)
    const { a, org, owner } = t.fixture
    const config = account(t)
    const phrase = fresh()
    const id = await order(t, config, [phrase])
    {
      await using open = await opened(t)
      await run(open.worker, config, supplier().send).processOrder(id)
    }
    assert.equal((await row(t, id))?.delivered, 1)
    const program = await server.connect(channel)
    const actor = programOf(program, 'keywords')
    const withheld = () => agentContext.withheldKeywordData(t.app, actor, a)
    assert.equal((await count(t, owner, 'local_volume')).volume, 1)
    assert.equal((await count(t, actor, 'local_volume')).volume, 0)
    assert.deepEqual(await withheld(), ['local'])

    const agree = async (way: string, product: string) => {
      const agreement = randomUUID()
      await t.admin.query(
        `INSERT INTO billing.supplier_contract
          (id,epoch,mode,organization_id,workspace_id,supplier,account_hash,channel,product,recipient,
           reference,evidence_hash,expires_at)
         SELECT $1,$2,i.service_mode,$3,$4,'dataforseo',o.scope_key,$5,$6,$7,'test-approval',$8,$9
         FROM jobs.local_volume_order o CROSS JOIN app.installation i WHERE o.id=$10`,
        [
          ...[agreement, t.epoch, org, a, way, product, program.connection.id],
          ...[digest(agreement), Date.now() + 60000, id],
        ],
      )
      return () =>
        t.admin.query('UPDATE billing.supplier_contract SET revoked_at=issued_at+1 WHERE id=$1', [
          agreement,
        ])
    }
    // Neither another way nor another product opens it.
    await agree(channel === 'api' ? 'mcp' : 'api', 'localKeywordMetrics')
    await agree(channel, 'keywordMetrics')
    assert.deepEqual(await withheld(), ['local'])
    const revoke = await agree(channel, 'localKeywordMetrics')
    assert.equal((await count(t, actor, 'local_volume')).volume, 1)
    assert.deepEqual(await withheld(), [])
    await revoke()
    assert.deepEqual(await withheld(), ['local'])
  })

await test('a stored document stays in the app until its kind has a check of its own', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner } = t.fixture
  const kinds = ['note', 'competitor', 'links', 'prompt', 'domainSnapshot', 'marketLinks']
  for (const kind of kinds) {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
       VALUES($1,$2,$3,$3,'{}',1,1,$4)`,
      [a, id, kind, digest(kind)],
    )
    // Without a stored agreement a purchase counts as bought data that stays.
    if (kind === 'domainSnapshot' || kind === 'marketLinks') await marketReceipt(t, a, id, false)
  }
  assert.deepEqual(Object.keys(await count(t, owner, 'document')).sort(), [...kinds].sort())
  for (const channel of ['api', 'mcp'] satisfies Channel[]) {
    const actor = programOf(await server.connect(channel), 'knowledge')
    assert.deepEqual(await count(t, actor, 'document'), { note: 1 })
  }
})

await test('checks that asked for a browser follow the opened areas', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org, foreignOrg, owner } = t.fixture
  // A question of either website and one of the organization, which names no client.
  for (const [n, site, domain] of [
    [1, a, 'garten.example'],
    [2, b, 'radhaus.example'],
    [3, null, 'shop.example'],
  ])
    await t.admin.query(
      `INSERT INTO data.domain_check(organization_id,workspace_id,number,kind,domain,market_key,scope,actor,state,simulated,created_at,finished_at)
       VALUES($1,$2,$3,'prompt',$4,'DE|de','{}',$5,'complete',true,1,1)`,
      [org, site, n, domain, owner.subject],
    )
  const seen = (actor: Principal, home: string | null, team: string = org) =>
    t.app.read(actor, async (tx) => {
      const { rows } = await tx.execute(
        sql`SELECT data.list_checks(${team}::uuid,10,0,${home}::uuid)->'total' AS total`,
      )
      return rows[0]?.total ?? null
    })
  const program = await server.connect('api')
  const actor = programOf(program, 'ai_visibility')
  assert.deepEqual([await seen(owner, a), await seen(owner, b), await seen(owner, null)], [1, 1, 1])
  const { rows: opened } = await t.admin.query(
    `DELETE FROM app.grant_opening WHERE area='ai_visibility' AND need='read' AND feature='visibility' RETURNING 1`,
  )
  assert.equal(opened.length, 1)
  assert.equal(await seen(actor, a), null)
  await t.admin.query(
    `INSERT INTO app.grant_opening(area,need,feature) VALUES('ai_visibility','read','visibility')`,
  )
  assert.deepEqual([await seen(actor, a), await seen(actor, b), await seen(actor, null)], [1, 0, 0])
  assert.equal(await seen(actor, a, foreignOrg), null)
  // Another area of the same connection and a key of one website stay outside.
  assert.equal(await seen(programOf(program, 'keywords'), a), null)
  const { identity } = t.fixture.apiKey
  assert.equal(await seen({ ...identity }, a), null)
})
