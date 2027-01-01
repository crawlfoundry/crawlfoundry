// Large selections for the market part of the load probe.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { answerRule, promptLimit } from '@crawlfoundry/contracts/visibility'
import { exportService, exportSources } from '@crawlfoundry/core'
import type { TestSystem } from '../setup.ts'
import { market } from './market-lists-fixture.ts'
import { at, iso, today } from './rankings-fixture.ts'

export async function marketRankings(t: TestSystem) {
  const { a } = t.fixture
  await t.admin.query(
    `INSERT INTO data.competitor(workspace_id,host,state,sources,created_at,updated_at,confirmed_at)
     SELECT $1,'rival'||n||'.example','confirmed','{manual}',$2,$2,$2::bigint+n FROM generate_series(1,10) n`,
    [a, at(today - 30)],
  )
  await t.admin.query(
    `INSERT INTO data.keyword(workspace_id,phrase,normalized,topic,market,language,device,engine,location,
       source,tracked,lists,status,tags,created_at,updated_at,adopted_at)
     SELECT $1,word,word,'topic '||(i%10),'DE','de','desktop','google','','manual',true,'{}',
       CASE WHEN i%2=0 THEN 'researched' ELSE 'backlog' END,'{}',$2,$2,$2
     FROM generate_series(1,100000) i CROSS JOIN LATERAL (SELECT 'probe '||lpad(i::text,6,'0') AS word) k`,
    [a, at(today - 30)],
  )
  await t.admin.query('ANALYZE data.keyword')
  await t.admin.query("SET work_mem='64MB'")
  const points = await t.admin.query(
    `INSERT INTO data.rank_point(workspace_id,keyword_id,day,observed_at,source,device,market,language,
       location,depth,"position",absolute,url,results,topic,own_urls)
     SELECT workspace_id,id,$2,$3,'manual','desktop','DE','de','',100,6,6,'https://garten.example/',100,topic,1
     FROM data.keyword WHERE workspace_id=$1 ORDER BY id`,
    [a, today - 1, at(today - 1)],
  )
  assert.equal(points.rowCount, 100000)
  await t.admin.query('RESET work_mem')
  await t.admin.query('ANALYZE data.rank_point,data.rank_latest,data.rank_step')
  // Bound the pending foreign key checks and keep the hits in primary key order.
  for (let offset = 0; offset < 100000; offset += 2500) {
    const hits = await t.admin.query(
      `INSERT INTO data.rank_hit(workspace_id,keyword_id,day,profile,absolute,organic,host,url)
       SELECT p.workspace_id,p.keyword_id,p.day,p.profile,i,i,host,'https://'||host||'/'
       FROM (SELECT workspace_id,keyword_id,day,profile,depth FROM data.rank_point
         WHERE workspace_id=$1 ORDER BY keyword_id LIMIT 2500 OFFSET $2) p
       CROSS JOIN LATERAL generate_series(1,p.depth) i
       CROSS JOIN LATERAL (SELECT CASE WHEN i=6 THEN 'garten.example'
         WHEN i<=11 THEN 'shop.rival'||(CASE WHEN i>6 THEN i-1 ELSE i END)||'.example'
         WHEN i=12 THEN 'site-'||p.keyword_id||'.example'
         ELSE 'other'||i||'.example' END AS host) h`,
      [a, offset],
    )
    assert.equal(hits.rowCount, 250000)
  }
  await t.admin.query('ANALYZE data.rank_hit,data.competitor')
}

export async function marketLinks(t: TestSystem) {
  const { a } = t.fixture
  const domain = 'garten.example'
  const saved = await t.admin.query(
    `WITH pages AS (
       SELECT p,encode(sha256(convert_to('probe-'||p,'UTF8')),'hex') AS fingerprint,
         (SELECT jsonb_agg(jsonb_build_object('from','https://source'||i||'.example/'||p,
           'to','https://garten.example/','anchor','Probe','follow',true,'first',null,'lost',null) ORDER BY i)
          FROM generate_series(1,1000) i) AS links
       FROM generate_series(1,100) p
     )
     INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     SELECT $1,jobs.market_document_id(fingerprint),'marketLinks','Probe',
       jsonb_build_object('kind','marketLinks','delivery','library','domain',$2::text,'date',$3::text,
         'market',$4::jsonb,'source','Fixture','origin','snapshot','partial',true,'total',100000,'links',links),
       fingerprint,$5::bigint+p,$5::bigint+p FROM pages`,
    [a, domain, iso(today - 1), market, at(today - 1)],
  )
  assert.equal(saved.rowCount, 100)
  const grouped = await t.admin.query(
    `UPDATE data.domain_observation SET delivery=$2,page=(fetched_at-$3::bigint)::int
     WHERE workspace_id=$1 AND module='links'`,
    [a, randomUUID(), at(today - 1)],
  )
  assert.equal(grouped.rowCount, 100)
  await t.admin.query('ANALYZE data.domain_observation')
}

export async function marketContent(t: TestSystem) {
  const { a, owner } = t.fixture
  await t.admin.query(
    `WITH op AS (
       INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,
         created_at,status,result_id,price_version,access_revision,number)
       SELECT gen_random_uuid(),organization_id,id,customer_id,$2,'{"mode":"http","pageLimit":5000}',
         $3,'completed',gen_random_uuid(),1,'probe',1 FROM app.workspace WHERE id=$1
       RETURNING id,organization_id,workspace_id,actor,price,created_at,result_id
     ), request AS (
       INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id)
       SELECT organization_id,'user:'||actor,'audit.start',gen_random_uuid(),'fixture',id FROM op
     ), delivery AS (
       INSERT INTO pgboss.job(name,id,data)
       SELECT 'audit-v1',id,jsonb_build_object('v',1,'operationId',id) FROM op
     ), journal AS (
       INSERT INTO billing.journal(workspace_id,operation_id,entry,amount,created_at)
       SELECT workspace_id,id,entry,price,created_at FROM op CROSS JOIN (VALUES ('reserve'),('capture')) j(entry)
     ), audit AS (
       INSERT INTO data.audit(id,workspace_id,operation_id,domain,revision,checked_at,page_limit,pages_checked,
         finding_count,coverage,source,next_action,number)
       SELECT result_id,workspace_id,id,'garten.example',1,created_at,5000,5000,0,'complete','http','repeat_audit',1
       FROM op RETURNING id
     ), urls AS (
       INSERT INTO data.url_ref(workspace_id,normalization,path)
       SELECT $1,1,'/probe/'||n FROM generate_series(0,4999) n
       RETURNING id,workspace_id,split_part(path,'/',3)::int AS ordinal
     ) INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
     SELECT u.workspace_id,audit.id,u.id,ordinal,200,jsonb_build_object('title','Probe '||ordinal,
       'titles',1,'description',null,'noindex',false,'canonicals',0),'{}',0,0 FROM urls u CROSS JOIN audit`,
    [a, owner.subject, at(today - 1)],
  )
  await t.admin.query('ANALYZE data.audit_page,data.url_ref')
}

export async function marketVisibility(t: TestSystem) {
  const { org, a, owner, customerA } = t.fixture
  const extra = await t.admin.query<{ id: string }>(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
     SELECT gen_random_uuid(),$1,$2,'answers'||i||'.example'
     FROM generate_series(2,$3::int) i RETURNING id`,
    [org, customerA, Math.ceil(500 / promptLimit)],
  )
  const sites = [a, ...extra.rows.map(({ id }) => WorkspaceId.parse(id))]
  for (const [index, site] of sites.entries()) {
    const count = Math.min(promptLimit, 500 - index * promptLimit)
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at,number)
       SELECT $1,gen_random_uuid(),'prompt','Probe '||i,jsonb_build_object('kind','prompt','text','Probe '||i,
         'brand','GartenHaus','market','DE','language','de','tracked',true),repeat('a',64),$3,$3,1000+i
       FROM generate_series(1,$2::int) i`,
      [site, count, at(today - 366)],
    )
    await t.admin.query(
      `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,actor,authority,provider,profile,model,
         maximum_cents,started_at,sent_at,finished_at)
       SELECT gen_random_uuid(),q.workspace_id,q.id,gen_random_uuid(),$2,repeat('a',64),'openai',repeat('b',64),
         'openai',0,ms,ms,ms FROM data.document q CROSS JOIN generate_series(1,365) i
       CROSS JOIN LATERAL (SELECT $3::bigint-i*86400000::bigint AS ms) d
       WHERE q.workspace_id=$1 AND q.kind='prompt'`,
      [site, owner.subject, at(today)],
    )
    await t.admin.query('ANALYZE data.visibility_run,data.document')
    const answers = await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at,number)
       SELECT workspace_id,id,'answer',model,jsonb_build_object('kind','answer','prompt',prompt,'model',model,
         'observedAt',started_at,'citations','[]'::jsonb,'sources','[]'::jsonb,'followUps','[]'::jsonb,
         'response','Probe.'),repeat('c',64),started_at,started_at,2000+row_number() OVER ()
       FROM data.visibility_run WHERE workspace_id=$1`,
      [site],
    )
    assert.equal(answers.rowCount, count * 365)
  }
  const counted = await t.admin.query(
    `UPDATE data.visibility_answer SET mentioned=false,cited=false,rule=$2,counted_at=measured_at
     WHERE workspace_id=ANY($1::uuid[])`,
    [sites, answerRule],
  )
  assert.equal(counted.rowCount, 182500)
  await t.admin.query('ANALYZE data.visibility_answer,data.document')
  return sites
}

export async function marketCsv(
  t: TestSystem,
  kind: string,
  filter: Record<string, unknown>,
  expected: number,
) {
  const { owner, a } = t.fixture
  const service = exportService(t.app, exportSources(t.app))
  const file = await service.create(owner, a, { kind, format: 'csv', filter })
  const { body } = await service.open(owner, a, file.id)
  let lines = 0
  for await (const chunk of body) for (const byte of chunk) if (byte === 10) lines++
  assert.equal(file.rows, expected)
  assert.equal(lines, expected + 1)
}
