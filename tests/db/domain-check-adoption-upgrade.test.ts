// Lists that websites took over before receipts existed (domain_adoption_receipts.sql). An
// update proves those with a single order. Everything else stays closed until somebody takes
// the check over again.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { digest, policy } from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { domainCheckService } from '../../packages/core/src/domain-checks.ts'
import { beforeMigration } from './before-migration.ts'
import { assertCloud, becomeCloud, openCloud } from './cloud-fixture.ts'
import { market } from './market-channel-fixture.ts'

const today = () => new Date().toISOString().slice(0, 10)
// Check 1 is whole, 2 is still settling, 3 has two orders for one page, 4 gets deleted.
const domains = ['eins.example', 'zwei.example', 'drei.example', 'vier.example'] as const

await test('an update proves the lists that were already taken over', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, epoch, urls, upgrade } = await beforeMigration(resources, 'domain_adoptions.sql')
  const scope = digest('the account that bought it')
  const at = Date.now() - 60_000

  const checks: string[] = []
  for (const [index, domain] of domains.entries()) {
    const id = randomUUID()
    checks.push(id)
    await db.query(
      `INSERT INTO data.domain_check(id,organization_id,number,kind,domain,market_key,scope,actor,state,simulated,created_at,finished_at)
       VALUES($1,$2,$3,'links',$4,'global','{"modules":[{"module":"referrers","rows":2000}]}',$5,'complete',false,$6,$6)`,
      [id, f.org, index + 1, domain, f.owner.subject, at],
    )
    const pages = index ? [1] : [1, 2]
    for (const page of pages) {
      const body = {
        kind: 'linkReport',
        source: domain,
        domain,
        date: today(),
        market,
        partial: index === 0,
        total: pages.length * 2,
        delivery: 'purchase',
        report: {
          type: 'referrers',
          rows: [1, 2].map((n) => ({ domain: `seite-${String(page)}-${String(n)}.example`, links: n })),
        },
      }
      await db.query(
        `INSERT INTO data.domain_check_page(check_id,module,page,observed_day,rows,total,body)
         VALUES($1,'referrers',$2,$3,2,$4,$5)`,
        [id, page, today(), body.total, body],
      )
    }
    for (let order = 0; order < (index === 2 ? 2 : 1); order++) {
      const open = index === 1
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO jobs.check_order(organization_id,check_id,epoch,actor,kind,input,payer,channel,scope_key,price_version,
           eur_per_usd,external_usd,external_cents,maximum_cents,simulated,state,created_at,expires_at,accepted_at,settled_at,charged_cents)
         VALUES($1,$2,$3,$4,'links','{}','wallet','cloud',$5,1,0.95,0.1,10,10,false,$6,$7::bigint,$7::bigint+600000,$7::bigint,$8,$9)
         RETURNING id`,
        [
          f.org,
          id,
          epoch,
          f.owner.subject,
          scope,
          open ? 'accepted' : 'settled',
          at,
          open ? null : at + order,
          open ? null : 5,
        ],
      )
      for (const page of pages)
        await db.query(
          `INSERT INTO jobs.check_call(order_id,module,step,maximum_usd,sent_at,state,actual_usd,closed_at)
           VALUES($1,'referrers',$2,0.05,$3,'stored',0.02,$3)`,
          [rows[0]!.id, page, at],
        )
    }
  }
  await db.query('COMMIT')
  // Hosted before the first copy is made, as in an installation that is updated.
  await becomeCloud(db)

  // The former function itself makes the copies, called by the signed-in owner.
  const former = new Client({ connectionString: urls.app })
  await former.connect()
  try {
    for (const [site, number, copied] of [
      [f.a, 1, 2],
      [f.b, 1, 2],
      [f.a, 2, 1],
      [f.a, 3, 1],
      [f.a, 4, 1],
    ] as const) {
      await former.query('BEGIN')
      await former.query(
        `SELECT set_config('cf.epoch',$1,true),set_config('cf.policy',$2,true),set_config('cf.credential',$3,true)`,
        [epoch, policy, JSON.stringify(f.owner)],
      )
      const { rows: modes } = await former.query('SELECT app.service_mode() AS mode')
      assert.deepEqual(modes, [{ mode: 'cloud' }])
      await former.query(
        `SELECT set_config('cf.site',site::text,true),set_config('cf.org',org::text,true),set_config('cf.actor',actor,true),
           set_config('cf.action','start',true),set_config('cf.stamp',stamp,true),
           app.pin_site_for_work(site,stamp) FROM app.sites($1)`,
        [site],
      )
      const { rows } = await former.query<{ copied: number }>(
        'SELECT data.adopt_check($1,$2,$3) AS copied',
        [f.org, number, site],
      )
      assert.equal(rows[0]!.copied, copied)
      await former.query('COMMIT')
    }
  } finally {
    await former.end()
  }
  // Since then the second website changed its customer, the fourth check was deleted, and
  // the first one dropped its rows as it does after six months.
  await db.query(
    `INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target)
     VALUES($1,$2,'assign',$3,$4,'shop.example')`,
    [f.org, Date.now() + 1000, f.owner.subject, f.b],
  )
  await db.query('DELETE FROM data.domain_check WHERE id=$1', [checks[3]])
  await db.query('UPDATE data.domain_check_page SET body=NULL WHERE check_id=$1', [checks[0]])
  // Another organization with the same domain. The fingerprint names a foreign check.
  await db.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  await db.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     SELECT $1::uuid,gen_random_uuid(),kind,title,body,encode(sha256(convert_to('check:'||$2||':referrers:1:'||$1,'UTF8')),'hex'),
       created_at,updated_at FROM data.document WHERE workspace_id=$3 AND body->>'domain'='zwei.example'`,
    [f.c, checks[1], f.a],
  )
  await db.query('ALTER TABLE data.document ENABLE TRIGGER market_report_guard')
  const documents = async () =>
    (await db.query('SELECT * FROM data.document ORDER BY workspace_id,id')).rows as unknown[]
  const before = await documents()

  await upgrade('all')
  assert.deepEqual(await documents(), before)
  const receipts = async () =>
    (
      await db.query<{ site: string; domain: string; page: number; delivery: string; place: number }>(
        `SELECT r.workspace_id AS site,d.body->>'domain' AS domain,r.page,o.delivery,o.page AS place
         FROM jobs.check_adoption r JOIN data.document d ON d.workspace_id=r.workspace_id AND d.id=r.document_id
         JOIN data.domain_observation o ON o.workspace_id=r.workspace_id AND o.document_id=r.document_id
         ORDER BY domain,r.page`,
      )
    ).rows
  const proven = [
    { site: f.a, domain: 'eins.example', page: 1, delivery: checks[0], place: 1 },
    { site: f.a, domain: 'eins.example', page: 2, delivery: checks[0], place: 2 },
    { site: f.a, domain: 'zwei.example', page: 1, delivery: checks[1], place: 1 },
  ]
  assert.deepEqual(await receipts(), proven)

  // A second run finds nothing to do and touches nothing.
  const source = await readFile(
    new URL('../../packages/database/migrations/domain_adoption_receipts.sql', import.meta.url),
    'utf8',
  )
  await db.query(source)
  assert.deepEqual(await receipts(), proven)
  assert.deepEqual(await documents(), before)

  // On a hosted installation only the receipt opens a list.
  await db.query(
    `INSERT INTO billing.supplier_agreement(id,epoch,channel,supplier,account_hash,products,uses,
       reference,evidence_hash,starts_at,created_at)
     VALUES($1,$2,'cloud','dataforseo',$3,ARRAY['marketLinks'],ARRAY['app','export'],'test-agreement',$4,1,1)`,
    [randomUUID(), epoch, scope, digest('evidence')],
  )
  const app = await openCloud({ urls, epoch }, 'app')
  resources.defer(() => app.close())
  await assertCloud(app, f.owner)
  const links = backlinkService(app)
  const shown = async (site: WorkspaceId, domain: string) =>
    (await links.table(f.owner, site, { domain, span: 30, table: 'domains', size: 100 })).total
  assert.equal(await shown(f.a, 'eins.example'), 4)
  assert.equal(await shown(f.b, 'eins.example'), 0)
  assert.equal(await shown(f.a, 'drei.example'), 0)
  assert.equal(await shown(f.a, 'vier.example'), 0)
  // The open order counts once it is settled.
  assert.equal(await shown(f.a, 'zwei.example'), 0)
  await db.query(
    "UPDATE jobs.check_order SET state='settled',settled_at=accepted_at,charged_cents=5 WHERE check_id=$1",
    [checks[1]],
  )
  assert.equal(await shown(f.a, 'zwei.example'), 2)

  // Taking the check over again proves what the update could not decide, without a new copy.
  const again = await domainCheckService(app, () => undefined).adopt(f.owner, f.a, 3)
  assert.deepEqual(again, { workspaceId: f.a, copied: 0, present: 1, missing: [] })
  assert.equal(await shown(f.a, 'drei.example'), 2)

  // The merged lists follow with the next maintenance. No page hides the other one.
  await db.query('SELECT data.domain_maintain()')
  const { rows: states } = await db.query<{ state: string; count: number }>(
    `SELECT e.state,count(*)::integer AS count FROM data.domain_entity e JOIN data.domain_profile p ON p.id=e.profile_id
     WHERE p.customer_id=$1 AND p.domain='eins.example' AND e.kind='referrer' GROUP BY 1`,
    [f.customerA],
  )
  assert.deepEqual(states, [{ state: 'current', count: 4 }])
})
