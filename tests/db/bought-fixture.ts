// A keyword whose volume and position were bought, and the agreement that lets connections see it.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { digest, importKeywords } from '@crawlfoundry/core'
import type { Channel } from '../agent.ts'
import type { TestSystem } from '../setup.ts'

// Answers the account the readings were bought with. url stands on place 4.
export async function boughtKeyword(t: TestSystem, site: WorkspaceId, url: string, previous = false) {
  const { org, customerA, owner } = t.fixture
  const accountId = randomUUID()
  const account = digest(JSON.stringify(['keyword-data/v1', accountId, false]))
  const { ids } = await importKeywords(t.app, owner, site, {
    entries: [{ phrase: 'Rosen', topic: null }],
    ...{ tracked: true, maximumCents: 0, source: 'manual', list: null, market: 'DE', language: 'de' },
    ...{ engine: 'google', device: 'desktop', location: null },
  })
  const [keyword] = ids
  assert.ok(keyword)
  const tables = ['jobs.keyword_order', 'data.keyword_reading']
  for (const name of tables) await t.admin.query(`ALTER TABLE ${name} DISABLE TRIGGER USER`)
  const metrics = {
    ...{ volume: 400, difficulty: 20, competition: 30, intent: 'informational', trend: [] },
    cpc: { minor: 85, currency: 'EUR' },
  }
  const serp = { depth: 10, ended: true, results: [{ absolute: 4, organic: 4, url, title: 'Rosen' }] }
  for (const [kind, value, depth, position, ago] of [
    ['metrics', metrics, null, null, 0],
    ['serp', serp, 10, 4, 0],
    ...(previous ? [['serp', serp, 10, 4, 86400000] as const] : []),
  ] as const) {
    const id = randomUUID()
    const quote = { id, organizationId: org, workspaceId: site, kind }
    const plan = {
      scope: account,
      quote: {
        ...{ ...quote, channel: 'selfhost', simulated: false },
        items: [{ id: keyword, unit: keyword }],
      },
      rates: { accountId, channel: 'selfhost', simulated: false, eurPerUsd: '1' },
    }
    const receipt = {
      tickets: [{ id: keyword, tag: 'test', taskId: randomUUID(), costUsd: '0.01' }],
      statuses: [{ id: keyword, state: 'complete' }],
      ...{ costCents: 1, costUsd: '0.01' },
    }
    await t.admin.query(
      `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
         access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at,
         accepted_at,sent_at,settled_at,charged,delivered,tags,receipt)
       VALUES($1,$2,$3,$4,$5,$6,'session','stamp','modules',$7,$8,'completed',3,1,1,100,200,110,115,120,3,1,$9,$10)`,
      [
        ...[id, site, org, customerA, t.epoch, owner.subject, account, plan],
        ...[JSON.stringify([{ id: keyword, tag: 'test' }]), receipt],
      ],
    )
    await t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,
         position,absolute,landing)
       VALUES($1,$2,$3,$4,'provider',$5,$6,$7,$8,$8,$9)`,
      [
        ...[site, keyword, kind, Date.now() - 2000 - ago, id, value, depth, position],
        position ? url : null,
      ],
    )
  }
  for (const name of tables) await t.admin.query(`ALTER TABLE ${name} ENABLE TRIGGER USER`)
  if (previous)
    await t.admin.query(
      `UPDATE data.keyword_reading r SET profile=jobs.keyword_profile(o) FROM jobs.keyword_order o
     WHERE r.workspace_id=$1 AND r.keyword_id=$2 AND r.kind='serp' AND o.workspace_id=$1 AND o.id=r.order_id`,
      [site, keyword],
    )
  return account
}
// The supplier agreed that this product may leave the app on this way.
export async function supplierAgreement(
  t: TestSystem,
  site: WorkspaceId,
  account: string,
  { product, way, recipient }: { product: string; way: Channel; recipient: string },
) {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO billing.supplier_contract(id,epoch,mode,organization_id,workspace_id,supplier,account_hash,
       channel,product,recipient,reference,evidence_hash,expires_at)
     SELECT $1,$2,service_mode,$3,$4,'dataforseo',$5,$6,$7,$8,'test-approval',$9,$10 FROM app.installation`,
    [
      ...[id, t.epoch, t.fixture.org, site, account, way, product, recipient],
      ...[digest(id), Date.now() + 60000],
    ],
  )
}
