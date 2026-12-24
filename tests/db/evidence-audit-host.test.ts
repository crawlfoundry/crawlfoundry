import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setup } from '../setup.ts'

// data.url_ref has a column "host" since crawl_hosts.sql. The parameter of the
// same name made the agent tool "site_audit" fail for every audited website.
await test('the stored audit of a website reaches its agents with the host of each page', async () => {
  await using t = await setup()
  const { a } = t.fixture
  const [op, audit] = [randomUUID(), randomUUID()]
  await t.admin.query('BEGIN')
  const tables = ['jobs.operation', 'data.audit', 'data.url_ref', 'data.audit_page', 'data.site_host']
  for (const name of tables) await t.admin.query(`ALTER TABLE ${name} DISABLE TRIGGER USER`)
  await t.admin.query(
    `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,result_id,price_version,access_revision,number)
     SELECT $1,organization_id,id,customer_id,'test','{}',1,'completed',$2,1,'stamp',1 FROM app.workspace WHERE id=$3`,
    [op, audit, a],
  )
  await t.admin.query(
    `INSERT INTO data.audit(id,workspace_id,operation_id,checked_at,domain,revision,page_limit,pages_checked,finding_count,coverage,source,next_action,number)
     SELECT $1,id,$2,100,domain,1,2,2,1,'complete','crawl','none',1 FROM app.workspace WHERE id=$3`,
    [audit, op, a],
  )
  await t.admin.query(
    `INSERT INTO data.site_host(workspace_id,id,name) VALUES($1,1,'shop.garten.example')`,
    [a],
  )
  for (const [n, path] of ['/', '/beete'].entries()) {
    const url = randomUUID()
    await t.admin.query(
      'INSERT INTO data.url_ref(workspace_id,id,normalization,path,host) VALUES($1,$2,1,$3,$4)',
      [a, url, path, n],
    )
    await t.admin.query(
      `INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
       VALUES($1,$2,$3,$4,200,'{}',$5,0,0)`,
      [a, audit, url, n, n ? ['description_missing'] : []],
    )
  }
  const read = async (page: string | null) =>
    (
      await t.admin.query<{ data: { findings: unknown[]; page: { url: string } | null } }>(
        `SELECT data.evidence_audit($1,'garten.example',$2,5) AS data`,
        [a, page],
      )
    ).rows[0]!.data
  assert.deepEqual((await read(null)).findings, [
    { code: 'description_missing', pages: 1, examples: ['https://shop.garten.example/beete'] },
  ])
  assert.equal((await read('https://garten.example/')).page?.url, 'https://garten.example/')
  await t.admin.query('ROLLBACK')
})
