import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { sql } from 'drizzle-orm'
import { digest, importKeywords, issueReader, policy, visibilitySummary } from '@crawlfoundry/core'
import { bind, keywordOrders, keywords, listScopes, openDatabase } from '@crawlfoundry/database'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'

await test('channel rights follow the original purchase through cache, exports and reader summaries', async (suite) => {
  // Non-simulation profile in a disposable loopback cluster. All reservations,
  // responses and receipts below are fixtures. There is no supplier transport.
  await using pg = await disposablePostgres()
  const urls = await pg.developer(true)
  const epoch = randomUUID()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const { a, b, org, customerA, owner } = await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  await using resources = new AsyncDisposableStack()
  resources.defer(() => db.end())
  const at = Date.now() - 2000
  const accountId = randomUUID()
  const account = digest(JSON.stringify(['keyword-data/v1', accountId, false]))
  const directId = randomUUID()
  const direct = digest(JSON.stringify(['keyword-data/v1', directId, false]))
  const order = randomUUID()
  const term = randomUUID()
  const receipt = {
    tickets: [{ id: term, tag: 'test', taskId: randomUUID(), costUsd: '0.01' }],
    statuses: [{ id: term, state: 'complete' }],
    costCents: 1,
    costUsd: '0.01',
  }
  const saveOrder = async (id: string, channel: 'cloud' | 'selfhost', key: string) => {
    const plan = {
      scope: key,
      quote: {
        id,
        organizationId: org,
        workspaceId: a,
        kind: 'metrics',
        channel,
        simulated: false,
        items: [{ id: term, unit: term }],
      },
      rates: {
        accountId: channel === 'cloud' ? accountId : directId,
        channel,
        simulated: false,
        eurPerUsd: '1',
      },
    }
    await db.query(
      `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,
      session_hash,access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,
      created_at,expires_at,accepted_at,sent_at,settled_at,charged,delivered,tags,receipt)
      VALUES($1,$2,$3,$4,$5,$6,'session','stamp','modules',$7,$8,'completed',3,1,1,
       100,200,110,115,120,3,1,$9,$10)`,
      [
        id,
        a,
        org,
        customerA,
        epoch,
        owner.subject,
        key,
        plan,
        JSON.stringify([{ id: term, tag: 'test' }]),
        receipt,
      ],
    )
    await db.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,order_id,value)
      VALUES ($1,$2,'metrics',$3,'provider',$4,'{"volume":400}')`,
      [a, term, at, id],
    )
  }
  // The new hosted purchase guard rejects direct inserts. Upgrade a real
  // pre-profile row to exercise the cached data already owned by a site.
  const { pending } = await validateHistory(db)
  const cut = pending.findIndex((change) => change.name === '0032_keyword_reading_profile.sql')
  assert.ok(cut > 0)
  await db.query('BEGIN')
  for (const { id, source, digest } of pending.slice(0, cut)) {
    await db.query(source)
    await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
  }
  await db.query(
    `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
    VALUES ($1,$2,'Rosen','rosen','DE','de','desktop','google','','manual',true,'{}',$3,$3)`,
    [a, term, at],
  )
  await saveOrder(order, 'cloud', account)
  await db.query('UPDATE app.installation SET paused=true')
  await db.query('COMMIT')
  await migrate(urls.migrate, epoch, policy)
  await db.query('UPDATE app.installation SET paused=false')
  await db.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    epoch,
    policy,
  ])
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  resources.defer(() => app.close())
  const {
    ids: [sibling, own],
  } = await importKeywords(app, owner, a, {
    entries: [
      { phrase: 'Rosen', topic: null },
      { phrase: 'Hecke', topic: null },
    ],
    tracked: true,
    maximumCents: 0,
    source: 'manual',
    list: null,
    market: 'DE',
    language: 'de',
    engine: 'google',
    device: 'mobile',
    location: null,
  })
  assert.ok(sibling && own)
  const grant = async (
    channel: string,
    recipient: string,
    product = 'keywordMetrics',
    hash = account,
  ) => {
    const id = randomUUID()
    await db.query(
      `INSERT INTO billing.supplier_contract
      (id,epoch,mode,organization_id,workspace_id,supplier,account_hash,channel,product,recipient,
         reference,evidence_hash,expires_at)
      VALUES ($1,$2,'selfhost',$3,$4,'dataforseo',$5,$6,$7,$8,'test-approval',$9,$10)`,
      [id, epoch, org, a, hash, channel, product, recipient, digest(id), Date.now() + 60000],
    )
    return async () => db.query('UPDATE billing.supplier_contract SET revoked_at=1 WHERE id=$1', [id])
  }
  const read = (channel: 'cloud' | 'selfhost', key = account) =>
    keywordOrders.withProfile(app, key, channel).write(owner, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'start')
      const row = await tx.execute(sql`SELECT
       (SELECT count(*)::int FROM data.keyword_reading WHERE source='provider') AS raw,
       (SELECT count(*)::int FROM data.keyword_metrics(${a},ARRAY[${sibling}]::uuid[]) WHERE source='provider') AS cache,
       jsonb_array_length(jobs.keyword_measurements(${a},ARRAY[${sibling}]::uuid[],${key},${channel},'metrics',NULL)) AS reused`)
      return row.rows[0]
    })
  const exportTerm = (id: string) =>
    app.read(owner, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      return keywords.rankingExportAllowed(tx, scope, [id])
    })
  await suite.test(
    'one product grant scopes raw, sibling and quote data and handles revocation',
    async () => {
      const denied = { raw: 0, cache: 0, reused: 0 }
      const available = { raw: 1, cache: 1, reused: 1 }
      await grant('app', a, 'organic')
      await grant('app', b)
      await grant('app', a, 'keywordMetrics', digest('other account'))
      assert.deepEqual(await read('cloud'), denied)
      const revoke = await grant('app', a)
      assert.deepEqual(await read('cloud'), available)
      assert.equal(await exportTerm(sibling), false)
      await revoke()
      assert.deepEqual(await read('cloud'), denied)
      await saveOrder(randomUUID(), 'selfhost', direct)
      assert.deepEqual(await read('selfhost', direct), available)
    },
  )
  await suite.test(
    'an export requires all source accounts and valid receipts, free terms remain available',
    async () => {
      assert.equal(await exportTerm(own), true)
      assert.equal(await exportTerm(randomUUID()), false)
      await grant('export', customerA)
      assert.equal(await exportTerm(sibling), false)
      const revoke = await grant('export', customerA, 'keywordMetrics', direct)
      assert.equal(await exportTerm(sibling), true)
      await db.query("UPDATE jobs.keyword_order SET receipt=receipt-'tickets' WHERE id=$1", [order])
      assert.equal(await exportTerm(term), false)
      await db.query('UPDATE jobs.keyword_order SET receipt=$1 WHERE id=$2', [receipt, order])
      await revoke()
      assert.equal(await exportTerm(sibling), false)
    },
  )

  await suite.test(
    'a discovery copy cannot become a freely exportable import on cache refresh',
    async () => {
      const runId = randomUUID()
      await db.query(
        `INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,
          created_by,created_at,updated_at)
         VALUES($1,$2,$3,1,'["Hecke"]','DE','de','{base}',$4,$5,$5)`,
        [runId, a, org, owner.subject, at],
      )
      await db.query(
        `INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,sources,provenance,created_at)
          VALUES($1,$2,'hecke','Hecke',1,'{seed}','[]',$3),($1,$2,'frei','Frei',1,'{saved}','[]',$3)`,
        [runId, a, at],
      )
      await db.query(
        `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,measured_at)
       VALUES ($1,'DE','de','hecke','Hecke',90,$2)`,
        [a, at],
      )
      await app.read(owner, async (tx) => {
        const [scope] = await listScopes(tx, a)
        assert.ok(scope)
        await bind(tx, scope, 'read')
        assert.deepEqual(
          await keywords.discoveryExportKeys(tx, scope, runId, ['hecke', 'frei']),
          new Set(['frei']),
        )
        const checks = await tx.execute(sql`SELECT
          data.market_export(${a},jsonb_build_object('kind','discovery','run',${runId}::uuid,'keys','["frei"]'::jsonb)) AS free,
          data.market_export(${a},jsonb_build_object('kind','discovery','run',${runId}::uuid,'keys','["hecke"]'::jsonb)) AS blocked`)
        assert.deepEqual(checks.rows[0], { free: true, blocked: false })
      })
      await db.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value)
       VALUES ($1,$2,'metrics',$3,'file','{"volume":90}')`,
        [a, own, at],
      )
      await db.query(
        'UPDATE data.discovery_metric SET measured_at=measured_at+1 WHERE workspace_id=$1',
        [a],
      )
      const copy = await db.query<{ free: boolean }>(
        'SELECT billing.discovery_reading_free($1,$2,$3) AS free',
        [a, own, at],
      )
      assert.equal(copy.rows[0]?.free, false)
      assert.equal(await exportTerm(own), false)
      const evidence = await db.query<{ volume: number | null }>(
        "SELECT item->>'volume' AS volume FROM jsonb_array_elements(data.evidence_rankings($1,NULL,10)->'keywords') item",
        [a],
      )
      assert.equal(evidence.rows.length, 3)
      for (const entry of evidence.rows) assert.equal(entry.volume, null)
    },
  )

  const prompt = randomUUID()
  const provider = 'google_ai_overview'
  const run = async (name: string, maximum: number, simulated = false) => {
    const id = randomUUID()
    await db.query(
      `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,actor,authority,provider,profile,model,
       maximum_cents,started_at,sent_at,finished_at,receipt)
       VALUES ($1,$2,$3,gen_random_uuid(),$4,repeat('a',64),$5,repeat('b',64),$5,$6,$7,$7,$7,$8)`,
      [id, a, prompt, owner.subject, name, maximum, at, { provider: name, simulated }],
    )
    return id
  }
  async function explore(maximum: number) {
    await db.query(
      `INSERT INTO data.visibility_exploration
       (workspace_id,organization_id,customer_id,actor,request,prompt_text,brand,market,language,providers,
        maximum_cents,state,results,created_at,saved_prompt_id)
       VALUES($1,$2,$3,$4,gen_random_uuid(),'Test','Test','DE','de',$5,$6,'completed',$7,$8,$9)`,
      [
        a,
        org,
        customerA,
        owner.subject,
        JSON.stringify([
          { provider: 'openai', maximumCents: 1 },
          { provider, maximumCents: maximum },
        ]),
        maximum + 1,
        JSON.stringify([{ provider, model: 'explorer', state: 'completed' }]),
        at,
        prompt,
      ],
    )
  }
  await suite.test(
    'visibility market purchases with no account proof cannot reserve wallet funds',
    async () => {
      await assert.rejects(run(provider, 1), { code: '42501' })
      await assert.rejects(explore(1), { code: '42501' })
      await explore(0)
    },
  )
  await suite.test(
    'API and MCP count imports, models and simulations, without direct or explorer supplier answers',
    async () => {
      const result = async (id: string, model: string) => {
        const body = {
          kind: 'answer',
          prompt,
          model,
          observedAt: at,
          response: 'Stored',
          citations: ['https://garten.example/'],
        }
        await db.query(
          `INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
        VALUES ($1,$2,'answer',$3,$4,$5,$5,$6)`,
          [a, id, model, body, at, digest(id)],
        )
      }
      await result(randomUUID(), 'Imported')
      await result(await run('openai', 2), 'openai')
      await result(await run('google_ai_mode', 0, true), 'google_ai_mode')
      const restricted = await run(provider, 0)
      await result(restricted, provider)
      await result(randomUUID(), 'explorer')
      const input = { workspaceId: a, span: 7 } as const
      assert.equal((await visibilitySummary(app, owner, input)).answers, 5)
      for (const kind of ['api', 'mcp'] as const) {
        const issued = await issueReader(
          app,
          owner,
          a,
          {
            requestId: randomUUID(),
            client: 'Visibility-' + kind,
            kind,
            domain: 'garten.example',
            scope: 'audit:read',
            confirmed: true,
            measurements: { visibility: true },
          },
          'http://127.0.0.1:3100',
        )
        const reader = {
          kind: issued.kind,
          client: issued.client,
          resource: issued.resource,
          digest: digest(issued.token),
        }
        const summary = await visibilitySummary(app, reader, input)
        assert.equal(summary.answers, 3)
        assert.equal(summary.citingWebsite, 3)
      }
      const checks = await db.query(
        `SELECT billing.visibility_export($1,$2) AS allowed,
      billing.visibility_permitted($1,$3,'report',NULL) AS public,
      billing.visibility_permitted($4,$3,'report',$2) AS foreign_site`,
        [a, customerA, restricted, b],
      )
      assert.deepEqual(checks.rows[0], { allowed: false, public: false, foreign_site: false })
    },
  )
  await suite.test('the internal grant evaluators cannot be used as access oracles', async () => {
    const checks = await db.query(`SELECT p.proname FROM pg_proc p
      CROSS JOIN (VALUES('cf_app'),('cf_worker'),('cf_auth')) r(name)
      WHERE p.pronamespace='billing'::regnamespace
      AND p.proname IN ('keyword_permitted','keyword_export','visibility_permitted','visibility_export','discovery_export')
      AND has_function_privilege(r.name,p.oid,'EXECUTE')`)
    assert.deepEqual(checks.rows, [])
  })
})
