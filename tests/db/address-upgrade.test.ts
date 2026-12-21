// Readable addresses on an installation that already holds data (ADR 0010, plan 8.17).
// The release before address_slugs.sql wrote organizations, workspaces, runs, jobs
// (one with an HTTPS approval that has expired since, one started by a schedule),
// schedules, work packages and documents. The upgrade, including the crawler migrations
// that follow it, must number and name all of them and leave every guard switched on.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'

const numbered = [
  'data.audit',
  'jobs.operation',
  'jobs.automation_schedule',
  'data.work_package',
  'data.document',
]

await test('the address upgrade numbers and names existing data and keeps its guards', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const now = Date.now()
  const id = { twin: randomUUID(), mill: randomUUID(), approval: randomUUID(), schedule: randomUUID() }
  const ops = [
    {
      id: randomUUID(),
      result: randomUUID(),
      org: f.org,
      ws: f.a,
      customer: f.customerA,
      at: now - 3000,
    },
    {
      id: randomUUID(),
      result: randomUUID(),
      org: f.org,
      ws: f.a,
      customer: f.customerA,
      at: now - 2000,
    },
    {
      id: randomUUID(),
      result: randomUUID(),
      org: f.org,
      ws: f.a,
      customer: f.customerA,
      at: now - 1000,
    },
    {
      id: randomUUID(),
      result: randomUUID(),
      org: f.foreignOrg,
      ws: f.c,
      customer: f.customerC,
      at: now - 1500,
    },
  ]
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) => source.includes('CREATE TABLE app.address_counter'))
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id: change, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [change, digest])
    }
    // Rows as earlier releases stored them. Today's insert guards would refuse some of
    // them (an approval that has expired since), so they are written directly.
    const written = [...numbered, 'app.https_approval']
    for (const table of written) await db.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    await db.query(
      `INSERT INTO app.organization SELECT (jsonb_populate_record(o, jsonb_build_object('id',$2::uuid,'name',$3::text))).*
       FROM app.organization o WHERE id=$1`,
      [f.org, id.twin, 'Studio Nord'],
    )
    await db.query(
      `INSERT INTO app.organization SELECT (jsonb_populate_record(o, jsonb_build_object('id',$2::uuid,'name',$3::text))).*
       FROM app.organization o WHERE id=$1`,
      [f.org, id.mill, 'Ölmühle & Söhne'],
    )
    await db.query(
      `INSERT INTO app.https_approval(id,workspace_id,organization_id,epoch,actor,membership,member_revision,
         version,origin,slot,approved_at,expires_at)
       VALUES ($1,$2,$3,$4,'legacy',gen_random_uuid(),1,1,'https://garten.example',0,$5::bigint-120000,$5::bigint-60000)`,
      [id.approval, f.a, f.org, epoch, now],
    )
    await db.query(
      `INSERT INTO jobs.automation_schedule(id,workspace_id,organization_id,customer_id,epoch,created_by,access_stamp,
         modules_stamp,tool_kind,name,scope,rhythm,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,'legacy','stamp','modules','audit','Nächtlicher Site Audit',
         '{"kind":"audit","mode":"standard","maxPages":3}',
         '{"frequency":"daily","timeOfDay":"03:00","timezone":"UTC","startDate":"2026-01-01"}',$6,$6)`,
      [id.schedule, f.a, f.org, f.customerA, epoch, now - 5000],
    )
    for (const [index, op] of ops.entries()) {
      await db.query(
        `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
           result_id,price_version,access_revision,https_approval_id,automation_schedule_id)
         VALUES ($1,$2,$3,$4,'legacy','{}',$5,$6,$7,1,'stamp',$8,$9)`,
        [
          op.id,
          op.org,
          op.ws,
          op.customer,
          op.at,
          index === 2 ? 'queued' : 'completed',
          op.result,
          index === 1 ? id.approval : null,
          index === 2 ? id.schedule : null,
        ],
      )
    }
    for (const [revision, op] of ops.slice(0, 2).entries()) {
      await db.query(
        `INSERT INTO data.audit(id,workspace_id,operation_id,checked_at,domain,revision,page_limit,pages_checked,
           finding_count,coverage,source,next_action)
         VALUES ($1,$2,$3,$4,'garten.example',$5,3,3,0,'complete','crawl','none')`,
        [op.result, op.ws, op.id, op.at + 100, revision + 1],
      )
    }
    for (const [ws, at] of [
      [f.a, now - 900],
      [f.a, now - 800],
      [f.b, now - 700],
    ] as const) {
      await db.query(
        `INSERT INTO data.work_package(workspace_id,id,creator,fingerprint,created_at)
         VALUES ($1,gen_random_uuid(),'legacy',md5($2::text)||md5($2::text),$2::bigint)`,
        [ws, at],
      )
    }
    // Rule set 13 (audit_devices.sql, rule_set_thirteen.sql): a crawled page with a
    // lab result, stored before the device columns existed.
    const page = { url: randomUUID(), audit: ops[0]!.result }
    const performance = [
      'data.url_ref',
      'data.audit_page',
      'data.audit_performance',
      'data.audit_page_performance',
    ]
    for (const table of performance) await db.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    await db.query(
      `INSERT INTO data.url_ref(workspace_id,id,normalization,path) VALUES ($1,$2,1,'/beete')`,
      [f.a, page.url],
    )
    await db.query(
      `INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
       VALUES ($1,$2,$3,0,200,'{"title":"Beete","headings":1,"technical":{"viewport":true}}','{}',0,0)`,
      [f.a, page.audit, page.url],
    )
    await db.query(
      `INSERT INTO data.audit_performance(workspace_id,audit_id,stored_at,lab_pages,lab_state,lab_at)
       VALUES ($1,$2,$3,3,'measured',$3)`,
      [f.a, page.audit, now],
    )
    await db.query(
      `INSERT INTO data.audit_page_performance(workspace_id,audit_id,ordinal,scripts,inline_scripts,stylesheets,
         inline_styles,images,fonts,iframes,third_party,blocking_scripts,blocking_styles,preloads,lab)
       VALUES ($1,$2,0,1,0,1,0,2,0,0,0,0,1,0,'{"state":"failed","reason":"timeout"}')`,
      [f.a, page.audit],
    )
    for (const table of performance) await db.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    await db.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES ($1,gen_random_uuid(),'note','Notiz','{"kind":"note"}',repeat('b',64),$2,$2)`,
      [f.a, now - 600],
    )
    for (const table of written) await db.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
    await db.query('UPDATE app.installation SET paused=true')
    await db.query('COMMIT')
  } finally {
    await db.end()
  }

  // address_slugs.sql and every later change, the crawler migrations included.
  await migrate(urls.migrate, epoch, policy)

  const check = new Client({ connectionString: urls.migrate })
  await check.connect()
  try {
    const one = async <T>(query: string, values: unknown[] = []) =>
      (await check.query(query, values)).rows as T[]
    const slugs = await one<{ id: string; slug: string }>('SELECT id,slug FROM app.organization')
    const slug = (org: string) => slugs.find((row) => row.id === org)?.slug
    // Equal names have no older side without a creation time: one keeps the base, one counts.
    assert.deepEqual([slug(f.org), slug(id.twin)].sort(), ['studio-nord', 'studio-nord-2'])
    assert.equal(slug(id.mill), 'oelmuehle-soehne')
    assert.ok(
      (await one<{ slug: string | null }>('SELECT slug FROM app.workspace')).every((row) => row.slug),
    )
    const jobs = await one<{ id: string; number: number }>('SELECT id,number FROM jobs.operation')
    assert.deepEqual(
      ops.map((op) => jobs.find((row) => row.id === op.id)?.number),
      [1, 2, 3, 1],
    )
    assert.deepEqual(
      (await one<{ number: number }>('SELECT number FROM data.audit ORDER BY checked_at')).map(
        (r) => r.number,
      ),
      [1, 2],
    )
    assert.deepEqual(await one('SELECT number FROM jobs.automation_schedule'), [{ number: 1 }])
    assert.deepEqual(
      await one('SELECT workspace_id,number FROM data.work_package ORDER BY created_at'),
      [
        { workspace_id: f.a, number: 1 },
        { workspace_id: f.a, number: 2 },
        { workspace_id: f.b, number: 1 },
      ],
    )
    assert.deepEqual(await one('SELECT number FROM data.document'), [{ number: 1 }])
    // Rule set 13. Existing runs and lab results stay as they were, without device values.
    assert.deepEqual(await one('SELECT device FROM data.audit WHERE device IS NOT NULL'), [])
    assert.deepEqual(
      await one(
        `SELECT f.lab->>'state' AS lab,f.lab_desktop,r.lab_desktop AS run FROM data.audit_page_performance f
         JOIN data.audit_performance r ON r.workspace_id=f.workspace_id AND r.audit_id=f.audit_id`,
      ),
      [{ lab: 'failed', lab_desktop: null, run: null }],
    )
    assert.deepEqual(
      await one(
        `SELECT data.rule_matches(12,13,'link_http_internal') AS kept,
           data.rule_matches(12,13,'device_content_delta') AS older,
           data.rule_matches(13,13,'device_content_delta') AS same,
           data.rule_matches(11,13,'external_link_insecure') AS insecure`,
      ),
      [{ kept: true, older: false, same: true, insecure: false }],
    )
    // The desktop readers answer only the bound app session.
    assert.deepEqual(await one('SELECT data.audit_devices($1,$2) AS v', [f.a, ops[0]?.result]), [
      { v: null },
    ])
    assert.deepEqual(await one('SELECT data.performance_rows($1,$2) AS v', [f.a, ops[0]?.result]), [
      { v: null },
    ])
    assert.deepEqual(
      await one(
        `SELECT owner,kind,last FROM app.address_counter WHERE owner = ANY($1) ORDER BY kind,last`,
        [[f.org, f.foreignOrg, f.a, f.b]],
      ),
      [
        { owner: f.b, kind: 'package', last: 1 },
        { owner: f.a, kind: 'document', last: 1 },
        { owner: f.foreignOrg, kind: 'job', last: 1 },
        { owner: f.org, kind: 'job', last: 3 },
        { owner: f.a, kind: 'package', last: 2 },
        { owner: f.a, kind: 'run', last: 2 },
        { owner: f.org, kind: 'schedule', last: 1 },
      ].sort((x, y) => x.kind.localeCompare(y.kind) || x.last - y.last),
    )
    // Every guard on the numbered tables runs again, and new rows continue the count.
    assert.deepEqual(
      await one(
        `SELECT count(*)::int AS off FROM pg_trigger WHERE NOT tgisinternal AND tgenabled<>'O'
         AND tgrelid = ANY($1::regclass[])`,
        [numbered],
      ),
      [{ off: 0 }],
    )
    const [added] = await one<{ number: number }>(
      `INSERT INTO data.work_package(workspace_id,id,creator,fingerprint,created_at)
       VALUES ($1,gen_random_uuid(),'next',repeat('c',64),$2) RETURNING number`,
      [f.a, now],
    )
    assert.equal(added?.number, 3)
    // The expired approval stays enforced when the input of the finished run changes.
    // A plain update of the finished row passes (https_completion_once.sql).
    await check.query(`UPDATE jobs.operation SET status='completed' WHERE id=$1`, [ops[1]?.id])
    await assert.rejects(
      check.query(`UPDATE jobs.operation SET input='{"changed":true}' WHERE id=$1`, [ops[1]?.id]),
      { code: '42501' },
    )
    // Keyword discovery (keyword_discovery.sql) arrives empty on existing data, with
    // forced row security on every table. Stored audit pages stay as they were. The
    // dispatch migration replaced its own monthly budget with the registered limits.
    const discovery = [
      'data.discovery_run',
      'data.discovery_candidate',
      'data.discovery_metric',
      'data.discovery_task',
      'data.discovery_fanout',
      'data.discovery_usage',
      'app.autocomplete_cache',
    ]
    assert.deepEqual(
      await one(
        `SELECT count(*)::int AS guarded FROM pg_class WHERE oid = ANY($1::regclass[])
         AND relrowsecurity AND relforcerowsecurity`,
        [discovery],
      ),
      [{ guarded: discovery.length }],
    )
    for (const table of discovery)
      assert.deepEqual(await one(`SELECT count(*)::int AS n FROM ${table}`), [{ n: 0 }])
    assert.deepEqual(
      await one(
        `SELECT p.facts->>'title' AS title FROM data.audit_page p JOIN data.audit a
           ON a.workspace_id=p.workspace_id AND a.id=p.audit_id WHERE p.workspace_id=$1`,
        [f.a],
      ),
      [{ title: 'Beete' }],
    )
  } finally {
    await check.end()
  }
})
