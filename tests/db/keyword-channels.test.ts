import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { sql } from 'drizzle-orm'
import { rankingService } from '@crawlfoundry/core/rankings'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import {
  agentConnections,
  agentContext,
  digest,
  importKeywords,
  issueReader,
  keywordHistory,
  keywordOverview,
  keywordSerpMoves,
  library,
  policy,
  serpHistory,
  serpPages,
  serpRivals,
  storedFigures,
  storedPage,
  visibilitySummary,
} from '@crawlfoundry/core'
import {
  bind,
  keywordOrders,
  keywords,
  listScopes,
  openDatabase,
  type Principal,
} from '@crawlfoundry/database'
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
  const { a, b, org, customerA, customerB, owner } = await seed(urls.migrate, epoch)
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
  // The same phrase in another website, bought once for metrics and once for its results.
  const twin = KeywordId.parse(randomUUID())
  const receiptOf = (term: string) => ({
    tickets: [{ id: term, tag: 'test', taskId: randomUUID(), costUsd: '0.01' }],
    statuses: [{ id: term, state: 'complete' }],
    costCents: 1,
    costUsd: '0.01',
  })
  const receipt = receiptOf(term)
  const home = [a, customerA, term] as const
  const saveOrder = async (
    id: string,
    channel: 'cloud' | 'selfhost',
    key: string,
    kind: 'metrics' | 'serp' = 'metrics',
    [a, customerA, term]: readonly string[] = home,
    observed = at,
  ) => {
    const receipt = receiptOf(String(term))
    const plan = {
      scope: key,
      quote: {
        id,
        organizationId: org,
        workspaceId: a,
        kind,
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
    const metrics = {
      ...{ volume: 400, difficulty: 20, competition: 30, intent: 'commercial', trend: [] },
      cpc: { minor: 85, currency: 'EUR' },
    }
    const results = [
      { absolute: 1, organic: 1, url: 'https://rival.example/', title: 'Rosen' },
      { absolute: 2, organic: 2, url: 'https://radhaus.example/rosen', title: 'Rosen' },
    ]
    await db.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,position)
      VALUES ($1,$2,$3,$4,'provider',$5,$6,$7,$8)`,
      [
        ...[a, term, kind, observed, id],
        ...(kind === 'metrics' ? [metrics, null, null] : [{ depth: 10, results, ended: true }, 10, 2]),
      ],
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
    VALUES ($1,$2,'Rosen','rosen','DE','de','desktop','google','','manual',true,'{}',$3,$3),
      ($4,$5,'Rosen','rosen','DE','de','desktop','google','','manual',true,'{}',$3,$3)`,
    [a, term, at, b, twin],
  )
  await saveOrder(order, 'cloud', account)
  for (const kind of ['metrics', 'serp'] as const)
    await saveOrder(randomUUID(), 'cloud', account, kind, [b, customerB, twin])
  const older = randomUUID()
  await saveOrder(older, 'cloud', account, 'serp', [b, customerB, twin], at - 1)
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
    site = a,
  ) => {
    const id = randomUUID()
    await db.query(
      `INSERT INTO billing.supplier_contract
      (id,epoch,mode,organization_id,workspace_id,supplier,account_hash,channel,product,recipient,
         reference,evidence_hash,expires_at)
      VALUES ($1,$2,'selfhost',$3,$4,'dataforseo',$5,$6,$7,$8,'test-approval',$9,$10)`,
      [id, epoch, org, site, hash, channel, product, recipient, digest(id), Date.now() + 60000],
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
    'an export requires cloud source grants and valid receipts while own selfhost orders stay exportable',
    async () => {
      assert.equal(await exportTerm(own), true)
      assert.equal(await exportTerm(randomUUID()), false)
      assert.equal(await exportTerm(sibling), false)
      const revokeCloud = await grant('export', customerA)
      assert.equal(await exportTerm(sibling), true)
      await db.query("UPDATE jobs.keyword_order SET receipt=receipt-'tickets' WHERE id=$1", [order])
      assert.equal(await exportTerm(term), false)
      await db.query('UPDATE jobs.keyword_order SET receipt=$1 WHERE id=$2', [receipt, order])
      await revokeCloud()
      assert.equal(await exportTerm(sibling), false)
    },
  )

  await suite.test('a ranking needs the report agreement of this website and customer', async () => {
    const date = new Date(at).toISOString().slice(0, 10)
    const allowed = async (customer: string | null, sections: object[] = [{ chapter: 'rankShare' }]) => {
      const body = { period: { from: date, to: date }, language: 'en', sections }
      const result = await db.query<{ ok: boolean }>(
        "SELECT app.report_channel($1,$2,'report',$3) AS ok",
        [b, body, customer],
      )
      return result.rows[0]?.ok
    }
    const metric = { label: 'Clicks', value: '12' }
    const search = { chapter: 'search', metrics: [metric] }
    const summary = { chapter: 'summary', heading: 'Summary', source: 'All sources', metrics: [metric] }
    const prose = async (recipient: string | null, expected: boolean) => {
      for (const fields of [
        { intro: 'Position 2', sections: [search] },
        { sections: [{ ...search, text: 'Position 2' }] },
        { sections: [{ source: 'Own text', text: 'Position 2' }] },
        { sections: [{ ...summary, text: 'Position 2' }, search] },
      ]) {
        const body = { kind: 'report', period: { from: date, to: date }, language: 'en', ...fields }
        const result = await db.query<{ ok: boolean }>(
          "SELECT app.report_channel($1,$2,'report',$3) AS ok",
          [b, body, recipient],
        )
        assert.equal(result.rows[0]?.ok, expected)
      }
    }
    assert.equal(await allowed(null, [summary, search]), true)
    assert.equal(await allowed(customerB), false)
    const wrongSite = await grant('report', customerB, 'organic')
    assert.equal(await allowed(customerB), false)
    await prose(customerB, false)
    await wrongSite()
    const revoke = await grant('report', customerB, 'organic', account, b)
    assert.equal(await allowed(customerB), true)
    assert.equal(await allowed(customerA), false)
    assert.equal(await allowed(null), false)
    assert.equal(await allowed(customerB, [{ text: 'Position 2' }]), false)
    assert.equal(await allowed(customerB, [{ ...summary, text: 'Position 2' }, search]), false)
    await prose(null, false)
    await prose(customerA, false)
    await prose(customerB, true)
    const detached = {
      kind: 'report',
      period: { from: date, to: date },
      language: 'en',
      sections: [{ ...summary, text: 'Position 2', metrics: [{ ...metric, value: '99' }] }, search],
    }
    const result = await db.query<{ ok: boolean }>(
      "SELECT app.report_channel($1,$2,'report',$3) AS ok",
      [b, detached, customerB],
    )
    assert.equal(result.rows[0]?.ok, false)
    await revoke()
    await prose(customerB, false)
    assert.equal(await allowed(customerB), false)
  })

  await suite.test('a connection reads bought figures only on a way the agreement names', async () => {
    const profile = keywordOrders.withProfile(app, account, 'cloud')
    const permit = (channel: string, recipient: string, product = 'keywordMetrics') =>
      grant(channel, recipient, product, account, b)
    for (const kind of ['api', 'mcp'] as const) {
      const { connection, token, resource } = await agentConnections.createConnection(
        app,
        owner,
        org,
        'http://127.0.0.1:3100',
        {
          kind,
          label: 'Kanal ' + kind,
          customerId: customerB,
          sites: [b],
          rights: presetRights('view'),
          lifetimeDays: null,
          requestId: randomUUID(),
        },
      )
      const actor: Principal = {
        ...{ kind, digest: digest(token), client: '', resource },
        ...{ area: 'keywords', right: 'read' },
      }
      const seen = async () => {
        const { items } = await library(profile, actor, b, {
          order: 'phrase',
          desc: false,
          page: 1,
          size: 25,
        })
        const row = items.find(({ id }) => id === twin)
        return {
          volume: row?.metrics?.value.volume ?? null,
          position: row?.position?.organic ?? null,
          withheld: await agentContext.withheldKeywordData(profile, actor, b),
          // The archive of rankings, which does not know the orders behind it.
          archive: (await keywordSerpMoves(profile, actor, b, { id: twin })).measuredAt !== null,
        }
      }
      // Every other way to the same data: stored pages, insights and figures by phrase.
      const reader: Principal = { ...actor, area: 'research' }
      const wide = async () => {
        const rows = { limit: 10, offset: 0 }
        const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)
        const span = { from: dayOf(at - 86400000), to: dayOf(at), interval: 'day' as const }
        const phrases = { market: 'DE' as const, language: 'de' as const, phrases: ['rosen'] }
        const { figures: sums } = await keywordOverview(profile, actor, b, { filter: {} })
        const course = await keywordHistory(profile, actor, b, { id: twin, ...span })
        const page = await storedPage(profile, reader, b, { id: twin })
        const listed = await serpPages(profile, reader, b, rows)
        const rivals = await serpRivals(profile, reader, b, rows)
        const past = await serpHistory(profile, reader, b, { id: twin, ...span })
        const figures = await storedFigures(profile, reader, b, phrases).then(
          (found) => found.rows[0]?.volume,
          (error: unknown) => (error as { code: string }).code,
        )
        return {
          metrics: [sums.volume, course.figures.length, figures],
          pages: [
            course.positions.length,
            page.position,
            page.results.length,
            listed.total,
            rivals.total,
            past.pages.length,
          ],
        }
      }
      const noPages = [0, null, 0, 0, 0, 0]
      const closed = { volume: null, position: null, withheld: ['metrics', 'serp'], archive: false }
      const others = [
        await permit('app', b),
        await permit('app', b, 'organic'),
        await permit(kind === 'api' ? 'mcp' : 'api', connection.id),
      ]
      assert.deepEqual(await seen(), closed)
      assert.deepEqual(await wide(), { metrics: [null, 0, 'not_shared'], pages: noPages })
      const filtered = () =>
        rankingService(profile).competitorHeatmap({ ...actor, area: 'competitors' }, b, {
          period: {
            from: new Date(at - 86400000).toISOString().slice(0, 10),
            to: new Date(at).toISOString().slice(0, 10),
          },
          filter: { intent: 'commercial' },
        })
      await assert.rejects(filtered(), { code: 'not_shared' })
      const metrics = await permit(kind, connection.id)
      await filtered()
      assert.deepEqual(await seen(), { ...closed, volume: 400, withheld: ['serp'] })
      assert.deepEqual(await wide(), { metrics: [400, 1, 400], pages: noPages })
      const results = await permit(kind, connection.id, 'organic')
      const open = { volume: 400, position: 2, withheld: [], archive: true }
      assert.deepEqual(await seen(), open)
      assert.deepEqual(await wide(), { metrics: [400, 1, 400], pages: [1, 2, 2, 1, 2, 1] })
      // One order without proof keeps the whole archive in the app.
      await db.query("UPDATE jobs.keyword_order SET receipt=receipt-'tickets' WHERE id=$1", [older])
      assert.deepEqual(await seen(), { ...open, withheld: ['serp'], archive: false })
      await db.query('UPDATE jobs.keyword_order SET receipt=$1 WHERE id=$2', [receiptOf(twin), older])
      for (const revoke of [metrics, results, ...others]) await revoke()
      assert.deepEqual(await seen(), closed)
    }
  })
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
          new Set(['hecke', 'frei']),
        )
        const checks = await tx.execute(sql`SELECT
          data.market_export(${a},jsonb_build_object('kind','discovery','run',${runId}::uuid,'keys','["frei"]'::jsonb)) AS free,
          data.market_export(${a},jsonb_build_object('kind','discovery','run',${runId}::uuid,'keys','["hecke"]'::jsonb)) AS own_discovery`)
        assert.deepEqual(checks.rows[0], { free: true, own_discovery: true })
      })
      // An imported volume cannot release supplier-only link figures.
      await db.query(
        `UPDATE data.discovery_metric SET serp_links='{"links":21,"domains":4}' WHERE workspace_id=$1 AND key='hecke'`,
        [a],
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
          data.market_export(${a},jsonb_build_object('kind','discovery','run',${runId}::uuid,'keys','["hecke"]'::jsonb)) AS mixed`)
        assert.deepEqual(checks.rows[0], { free: true, mixed: false })
      })
      await db.query(
        "UPDATE data.discovery_metric SET serp_links=NULL WHERE workspace_id=$1 AND key='hecke'",
        [a],
      )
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
      assert.equal(await exportTerm(own), true)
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
