// CF_LOAD_PROBE=1 for general views, rankings for daily tables, market for large selections.
import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'drizzle-orm'
import { Client, type QueryConfig } from 'pg'
import { jobsPerPage } from '@crawlfoundry/contracts/audit'
import { ReportChapter } from '@crawlfoundry/contracts/documents'
import {
  agentContext,
  auditInsights,
  auditQueries,
  bind,
  keywordDiscovery,
  sessionScope,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import {
  answerMatrix,
  answersNamed,
  auditLog,
  auditPages,
  contentPages,
  dashboard,
  dashboardStates,
  importKeywords,
  keywordOrderService,
  library,
  ordersPage,
  readAnswerResults,
  readVisibilitySummary,
  reports,
  runService,
  startAudit,
} from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { competitorAnalysisService } from '@crawlfoundry/core/competitors'
import { rankingService } from '@crawlfoundry/core/rankings'
import { completeBillingAudit } from '../billing-audit.ts'
import { confirmation, exampleRates } from '../keyword-orders.ts'
import { setup, standard, type TestSystem } from '../setup.ts'
import { beforeMigration } from './before-migration.ts'
import { due } from './closure-fixture.ts'
import { gardenAudit } from './content-fixture.ts'
import {
  marketContent,
  marketCsv,
  marketLinks,
  marketRankings,
  marketVisibility,
} from './load-probe-market.ts'
import { at, iso, keywords, today } from './rankings-fixture.ts'
import { visibilityRows } from './visibility-rows.ts'

type Read = () => Promise<void>
type Plan = { 'QUERY PLAN': [{ Plan: { 'Shared Read Blocks': number; 'Shared Hit Blocks': number } }] }

// Explain the same Drizzle reads on their bound connection, outside the timed runs.
// Only the root includes all children without counting buffers twice.
async function buffers(context: TestContext, read: Read) {
  const scope = new AsyncLocalStorage<boolean>()
  const totals = { queries: 0, readPages: 0, cachedPages: 0 }
  const traced = new Proxy(Reflect.get(Client.prototype, 'query'), {
    apply(query, client: Client, args: [QueryConfig | string, unknown[]?]) {
      const [input, values] = args
      const run = (): unknown => Reflect.apply(query, client, args)
      if (!scope.getStore() || typeof input === 'string' || !/^\s*(select|with)\b/i.test(input.text))
        return run()
      if (/\bset_config\s*\(/i.test(input.text)) return run()
      // EXPLAIN ANALYZE executes the statement. Never replay a file write or its lock.
      if (/\b(?:app\.export_(?:open|add|close)|pg_advisory_xact_lock_shared)\s*\(/i.test(input.text))
        return run()
      return client
        .query<Plan>(
          'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ' + input.text,
          values ?? input.values,
        )
        .then(({ rows }) => {
          const root = rows[0]!['QUERY PLAN'][0].Plan
          totals.queries++
          totals.readPages += root['Shared Read Blocks']
          totals.cachedPages += root['Shared Hit Blocks']
          return run()
        })
    },
  })
  const { mock } = context.mock.method(Client.prototype, 'query', traced)
  try {
    await scope.run(true, read)
    assert.ok(totals.queries > 0 && totals.readPages + totals.cachedPages > 0)
    return totals
  } finally {
    mock.restore()
    scope.disable()
  }
}

async function measure(context: TestContext, view: string, limit: number, read: Read) {
  await read()
  const times = []
  for (let i = 0; i < 3; i++) {
    const start = performance.now()
    await read()
    times.push(performance.now() - start)
  }
  const pages = await buffers(context, read)
  return {
    view,
    ms: times.map((n) => n.toFixed(1)).join(' / '),
    limitMs: limit,
    ...pages,
    pass: times.every((n) => n < limit),
  }
}

async function websites(t: TestSystem) {
  const { org, customerA } = t.fixture
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
     SELECT gen_random_uuid(),$1,$2,'probe-'||i||'.example'
     FROM generate_series(1,200-(SELECT count(*)::int FROM app.workspace WHERE organization_id=$1)) i`,
    [org, customerA],
  )
  await t.admin.query('ANALYZE app.workspace')
}

async function inventory(t: TestSystem) {
  const audit = await gardenAudit(t)
  const { a } = t.fixture
  // Extend the small simulated run in storage only. The admission limit stays unchanged.
  await t.admin.query(
    `WITH added AS (
       INSERT INTO data.url_ref(workspace_id,normalization,path)
       SELECT $1,1,'/probe/'||i FROM generate_series(
         (SELECT max(ordinal)+1 FROM data.audit_page WHERE workspace_id=$1 AND audit_id=$2),49999) i
       RETURNING workspace_id,id,split_part(path,'/',3)::int AS ordinal
     ) INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
     SELECT workspace_id,$2,id,ordinal,CASE WHEN ordinal%10=0 THEN 404 ELSE 200 END,
       (SELECT facts FROM data.audit_page WHERE workspace_id=$1 AND audit_id=$2 AND ordinal=0),'{}',0,0
     FROM added`,
    [a, audit],
  )
  await t.admin.query('ANALYZE data.audit_page,data.url_ref')
}

async function jobs(t: TestSystem) {
  const { b, org, customerB, owner } = t.fixture
  const now = Date.now()
  // The deferred admission checks look up every row. They need statistics after the first batch.
  for (let start = 1; start <= 100000; start += 2000) {
    await t.admin.query(
      `WITH ops AS (
         INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,
           created_at,status,result_id,price_version,access_revision,number)
         SELECT gen_random_uuid(),$1,$2,$3,$4,'{"mode":"sample","pageLimit":25}',
           $5::bigint-i*1000,'completed',gen_random_uuid(),1,'probe',i
         FROM generate_series($6::int,$6::int+1999) i
         RETURNING id,organization_id,workspace_id,actor,price,created_at
       ), requests AS (
         INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id)
         SELECT organization_id,'user:'||actor,'audit.start',gen_random_uuid(),'fixture',id FROM ops
       ), deliveries AS (
         INSERT INTO pgboss.job(name,id,data)
         SELECT 'audit-v1',id,jsonb_build_object('v',1,'operationId',id) FROM ops
       )
       INSERT INTO billing.journal(workspace_id,operation_id,entry,amount,created_at)
       SELECT workspace_id,id,entry,price,created_at
       FROM ops CROSS JOIN (VALUES ('reserve'),('capture')) j(entry)`,
      [org, b, customerB, owner.subject, now, start],
    )
    if (start === 1 || start % 20000 === 18001)
      await t.admin.query('ANALYZE jobs.operation,jobs.request,billing.journal,pgboss.job')
  }
}

async function rankings(t: TestSystem) {
  const { a, owner } = t.fixture
  await rankingService(t.app).addCompetitor(owner, a, { domain: 'rival.example' })
  const { rows } = await t.admin.query<{ id: string; n: number }>(
    `WITH added AS (
       INSERT INTO data.keyword(workspace_id,phrase,normalized,market,language,device,engine,location,source,
         tracked,lists,status,tags,created_at,updated_at,adopted_at)
       SELECT $1,'probe '||i,'probe '||i,'DE','de','desktop','google','','manual',true,'{}','backlog','{}',$2,$2,$2
       FROM generate_series(1,10000) i RETURNING id,phrase
     ) SELECT id,split_part(phrase,' ',2)::int AS n FROM added ORDER BY id`,
    [a, at(today - 731)],
  )
  await t.admin.query('ANALYZE data.keyword')
  const ids = rows.map((k) => k.id)
  // Several connections write whole histories in primary key order. The statement
  // triggers wait for each other on the same daily sums, so these follow afterwards.
  await t.admin.query('ALTER TABLE data.rank_point DISABLE TRIGGER USER')
  const pool = await Promise.all(
    Array.from({ length: 6 }, async () => {
      const db = new Client({ connectionString: t.urls.migrate })
      await db.connect()
      return db
    }),
  )
  try {
    let next = 0
    await Promise.all(
      pool.map(async (db) => {
        for (let offset = next; offset < rows.length; offset = next) {
          next += 100
          await histories(db, a, rows.slice(offset, offset + 100))
        }
      }),
    )
  } finally {
    await Promise.all(pool.map((db) => db.end()))
  }
  await t.admin.query('ALTER TABLE data.rank_point ENABLE TRIGGER USER')
  await t.admin.query('ANALYZE data.rank_point,data.rank_hit')
  console.log('Rankings: 10000 histories written')
  await t.admin.query("SET work_mem='64MB'")
  await t.admin.query('SELECT data.rank_latest_rebuild($1),data.rank_day_rebuild($1)', [a])
  for (let offset = 0; offset < ids.length; offset += 200)
    await t.admin.query(
      `SELECT data.rank_step_diff(NULL,ARRAY(SELECT p FROM data.rank_point p
         WHERE p.workspace_id=$1 AND p.keyword_id=ANY($2::uuid[])))`,
      [a, ids.slice(offset, offset + 200)],
    )
  await t.admin.query(
    `INSERT INTO data.rank_dirty(workspace_id,day,marked_at)
     SELECT DISTINCT workspace_id,day,0 FROM data.rank_day WHERE workspace_id=$1 AND day>=data.rank_horizon()
     ON CONFLICT ON CONSTRAINT rank_dirty_pk DO NOTHING`,
    [a],
  )
  await t.admin.query('RESET work_mem')
  await t.admin.query('ANALYZE data.rank_latest,data.rank_step,data.rank_day')
  return ids
}

async function histories(db: Client, workspace: string, terms: { id: string; n: number }[]) {
  const batch = await db.query(
    `WITH points AS (
       INSERT INTO data.rank_point(workspace_id,keyword_id,day,observed_at,source,device,market,language,
         location,depth,"position",absolute,url,results)
       SELECT $1,k.id,d,d::bigint*86400000+21600000,'manual','desktop','DE','de','',10,
         CASE WHEN own THEN 1 END,CASE WHEN own THEN 1 END,CASE WHEN own THEN 'https://garten.example/' END,1
       FROM unnest($3::uuid[],$4::int[]) k(id,n) CROSS JOIN generate_series($2::int-731,$2::int) d
       CROSS JOIN LATERAL (SELECT n%3<1+d%2 AS own) result
       ORDER BY k.id,d
       RETURNING workspace_id,keyword_id,day,url
     ) INSERT INTO data.rank_hit(workspace_id,keyword_id,day,profile,absolute,organic,host,url)
     SELECT workspace_id,keyword_id,day,'',1,1,CASE WHEN url IS NULL THEN 'rival.example' ELSE 'garten.example' END,
       coalesce(url,'https://rival.example/') FROM points`,
    [workspace, today, terms.map((k) => k.id), terms.map((k) => k.n)],
  )
  assert.equal(batch.rowCount, 73200)
}

function measurements(suite: TestContext) {
  const results: Awaited<ReturnType<typeof measure>>[] = []
  const probe = async (view: string, limit: number, read: Read) => {
    await suite.test(view, async (context) => {
      const result = await measure(context, view, limit, read)
      results.push(result)
      assert.ok(result.pass, `${view} took ${result.ms} ms (limit ${limit} ms)`)
    })
  }
  suite.after(() => console.table(results))
  return probe
}

await test('large views', { skip: process.env.CF_LOAD_PROBE !== '1' }, async (suite) => {
  const probe = measurements(suite)
  {
    await using t = await setup()
    const { owner } = t.fixture
    await websites(t)
    await probe('Overview (200 websites)', 1000, async () => {
      const page = await dashboard(t.app, owner)
      assert.equal(page.sites.length, 200)
    })
    const { view } = await dashboard(t.app, owner)
    assert.ok(view)
    await probe('Overview figures (200 websites)', 1000, async () => {
      const page = await dashboardStates(t.app, owner, { view, figures: '1' })
      assert.equal(page.items?.length, 200)
    })
  }
  {
    await using t = await setup()
    const { owner, a } = t.fixture
    await inventory(t)
    await probe('Audit pages (50000)', 500, async () => {
      const page = await auditPages(t.app, owner, a, { limit: 50 })
      assert.equal(page.total, 50000)
      assert.equal(page.items.length, 50)
    })
    await probe('Audit log (50000, 4xx)', 500, async () => {
      const page = await auditLog(t.app, owner, a, { order: 'asc', status: '4xx' })
      assert.ok(page.total >= 4999 && page.rows.length > 0)
    })
  }
  {
    await using t = await setup()
    const { owner, org } = t.fixture
    await jobs(t)
    const { view } = await dashboard(t.app, owner)
    assert.ok(view)
    await probe('All jobs (100000)', 500, async () => {
      const page = await ordersPage(t.app, owner, { view })
      assert.equal(page.total, 100000)
      assert.ok(page.rows.length)
    })
    await probe('Job search (100000)', 500, async () => {
      const page = await ordersPage(t.app, owner, { view, term: 'audit' })
      assert.equal(page.total, 100000)
      assert.ok(page.rows.length)
    })
    const runs = runService(t.app)
    await probe('Run search (all areas)', 500, async () => {
      const found = await runs.organization.list(owner, org, { q: 'audit' })
      assert.equal(found.items.length, 50)
    })
  }
})

await test('large rankings', { skip: process.env.CF_LOAD_PROBE !== 'rankings' }, async (suite) => {
  const probe = measurements(suite)
  await using t = await setup()
  const { owner, a } = t.fixture
  const ids = await rankings(t)
  const service = rankingService(t.app)
  const period = { from: iso(today - 731), to: iso(today) }
  await probe('Rank history (10000 x 732)', 1500, async () => {
    const timeline = await service.timeline(owner, a, { period, filter: {} })
    assert.equal(timeline.points.length, 732)
    assert.ok(timeline.points.every((p) => p.measured === 10000))
  })
  await probe('Ranking table (10000 x 732)', 1500, async () => {
    const page = await service.table(owner, a, { period, sort: 'position' })
    assert.equal(page.total, 10000)
    assert.ok(page.items.length)
  })
  const competition = competitorAnalysisService(t.app)
  await probe('Competitors (current + previous)', 1500, async () => {
    for (const end of [today, today - 366]) {
      const window = { from: iso(end - 365), to: iso(end) }
      const data = await competition.analysis(owner, a, { period: window })
      assert.equal(data.sample, 10000)
      assert.equal(data.compared, 10000)
      assert.ok(data.hosts.some((host) => !host.own && host.keywords > 0))
    }
  })
  // The next daily check writes its keywords in batches of 100.
  await probe('New day for 100 keywords', 1500, async () => {
    await t.admin.query('BEGIN')
    try {
      const { rowCount } = await t.admin.query(
        `INSERT INTO data.rank_point(workspace_id,keyword_id,day,observed_at,source,device,market,language,
           location,depth,"position",absolute,url,results)
         SELECT $1,id,$2::int+1,($2::int+1)::bigint*86400000,'manual','desktop','DE','de','',10,2,2,
           'https://garten.example/',1 FROM unnest($3::uuid[]) id`,
        [a, today, ids.slice(0, 100)],
      )
      assert.equal(rowCount, 100)
    } finally {
      await t.admin.query('ROLLBACK')
    }
  })
})

await test('large market views', { skip: process.env.CF_LOAD_PROBE !== 'market' }, async (suite) => {
  const probe = measurements(suite)
  await using t = await setup()
  const { a, owner } = t.fixture
  const start = performance.now()
  await marketRankings(t)
  await marketLinks(t)
  await marketContent(t)
  const sites = await marketVisibility(t)
  const elapsed = performance.now() - start
  suite.diagnostic(`Market setup: ${elapsed.toFixed(1)} ms`)
  await suite.test('market setup under three minutes', () => assert.ok(elapsed < 180000))

  const period = { from: iso(today - 30), to: iso(today - 1) }
  const analysis = competitorAnalysisService(t.app)
  const rankings = rankingService(t.app)
  const domain = 'garten.example'
  await probe('Competitors: overview (100000 x 100)', 1500, async () => {
    const data = await analysis.analysis(owner, a, { period })
    assert.equal(data.sample, 100000)
    assert.equal(data.hosts.length, 11)
    assert.ok(data.hosts.every((h) => h.keywords === 100000))
  })
  await probe('Competitors: topics', 1500, async () => {
    const { topics } = await analysis.analysis(owner, a, { period })
    assert.equal(topics.length, 10)
    assert.ok(topics.every((row) => row.keywords === 10000 && row.top10[1] === 10000))
  })
  await probe('Competitors: keywords', 1500, async () => {
    const grid = await rankings.competitorHeatmap(owner, a, { period })
    assert.equal(grid.total, 100000)
    assert.equal(grid.relations.behind, grid.total)
    assert.equal(grid.rows[0]?.cells.length, 10)
  })
  await probe('Competitors: duel', 1500, async () => {
    const duel = await analysis.duel(owner, a, { period, a: domain, b: 'rival1.example' })
    assert.equal(duel.shared, 100000)
    assert.equal(duel.winsB, 100000)
  })
  await probe('Competitors: CSV (10000)', 10000, () =>
    marketCsv(t, 'competitors.keywords', { period, filter: { topic: 'topic 0' } }, 10000),
  )
  const keywords = { order: 'phrase', desc: true, size: 50 } as const
  await probe('Keywords: sorted (100000)', 500, async () => {
    const first = await library(t.app, owner, a, { ...keywords, page: 1 })
    assert.equal(first.total, 100000)
    assert.equal(first.items[0]?.phrase, 'probe 100000')
  })
  await probe('Keywords: filtered and sorted', 500, async () => {
    const page = await library(t.app, owner, a, { ...keywords, status: 'researched', page: 1 })
    assert.equal(page.total, 50000)
    assert.equal(page.items[1]?.phrase, 'probe 099998')
  })
  await probe('Keywords: last page', 500, async () => {
    const last = await library(t.app, owner, a, { ...keywords, page: 2000 })
    assert.equal(last.items.length, 50)
    assert.equal(last.items.at(-1)?.phrase, 'probe 000001')
  })
  const links = backlinkService(t.app)
  const list = { domain, span: 30, table: 'links', size: 100 } as const
  await probe('Backlinks: first page (100000 stored)', 500, async () => {
    const first = await links.table(owner, a, list)
    assert.equal(first.excerpt?.rows, 100000)
    assert.equal(first.rows.length, 100)
  })
  // The unfiltered view shows ten parts. An exact anchor searches all saved parts.
  await probe('Backlinks: last visible page', 500, async () => {
    const last = await links.table(owner, a, { ...list, page: 100 })
    assert.deepEqual([last.total, last.page, last.rows.length], [10000, 100, 100])
  })
  await probe('Backlinks: last of 100000', 500, async () => {
    const last = await links.table(owner, a, { ...list, anchor: 'Probe', page: 1000 })
    assert.deepEqual([last.total, last.page, last.rows.length], [100000, 1000, 100])
  })
  await probe('Backlinks: CSV (100000)', 10000, () =>
    marketCsv(t, 'backlinks.links', { domain, span: 30 }, 100000),
  )
  await probe('Content (5000 pages)', 1000, async () => {
    const pages = await contentPages(t.app, owner, a, {})
    assert.equal(pages.total, 5000)
    assert.ok(pages.items.length)
  })
  await probe('AI visibility (500 questions x 365 days)', 1000, async () => {
    let answers = 0
    for (const site of sites) {
      const view = await readVisibilitySummary(t.app, owner, site, {
        period: { from: iso(today - 365), to: period.to },
      })
      assert.equal(view.measurements, 365)
      answers += view.total?.answers ?? 0
    }
    assert.equal(answers, 182500)
  })
  await probe('Report: all chapters', 1000, async () => {
    const { body } = await reports.preview(t.app, owner, a, {
      period,
      settings: { chapters: ReportChapter.options },
    })
    assert.ok(body?.sections.length)
  })
})

// Read the installed predecessor, including every previous function patch.
async function formerReaders(migration: string, names: string[]) {
  await using resources = new AsyncDisposableStack()
  const { db } = await beforeMigration(resources, migration)
  const { rows } = await db.query<{ definition: string }>(
    `SELECT pg_get_functiondef(name::regprocedure) AS definition FROM unnest($1::text[]) name`,
    [names],
  )
  return rows.map(({ definition }) => definition)
}

async function smallViews(t: TestSystem) {
  const { a, b, owner, reader, org, customerB } = t.fixture
  const audit = await gardenAudit(t)
  const data = visibilityRows(t)
  const question = await data.question(a, 'Wer baut Gartenhäuser?')
  const time = Date.UTC(2026, 11, 12, 12)
  await data.answer(a, question, 'openai', time, {
    response: 'GartenHaus.',
    citations: ['https://garten.example/a'],
  })
  await data.count()
  const blocked = randomUUID()
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
     VALUES ($1,$2,$3,'blocked.example'),(gen_random_uuid(),$2,$3,'unassigned.example')`,
    [blocked, org, customerB],
  )
  await t.admin.query(
    'INSERT INTO app.assignment(user_id,organization_id,target) VALUES ($1,$2,$3),($1,$2,$4)',
    [reader.subject, org, b, blocked],
  )
  await due(t, 'site', blocked, org, owner.subject)
  const archive = await due(t, 'site', b, org, owner.subject)
  await t.admin.query("UPDATE app.closure SET state='archived',due_at=NULL WHERE id=$1", [archive])
  await t.admin.query(
    `WITH run AS (
       INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,
         created_by,created_at,updated_at)
       VALUES(gen_random_uuid(),$1,$2,1,'["Hecke"]','DE','de','{base}',$3,1,1) RETURNING id
     ) INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,sources,provenance,created_at,hidden)
       SELECT id,$1,k,k,1,'{seed}','[]',1,k='hidden' FROM run CROSS JOIN unnest(ARRAY['hecke','hidden','baum']) k`,
    [a, org, owner.subject],
  )
  await t.admin.query(
    `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,measured_at)
     VALUES ($1,'DE','de','hecke','hecke',90,1),($1,'DE','de','hidden','hidden',9,1)`,
    [a],
  )
  await t.admin.query(
    `INSERT INTO data.search_trend(workspace_id,order_id,phrase,normalized,market,language,measured_at,
       months,season,strong,index)
     VALUES($1,gen_random_uuid(),'gartenhaus','gartenhaus','DE','de',$2,'[]','unknown','{}','{}')`,
    [a, time],
  )
  await t.admin.query(
    `INSERT INTO data.target_value(workspace_id,order_id,figure,target,market,language,measured_at,value)
     VALUES($1,gen_random_uuid(),'authority','firma.auditfixture','','',$2,40)`,
    [a, time],
  )
  return audit
}

async function metricOrder(t: TestSystem) {
  const { a, owner } = t.fixture
  const { ids } = await importKeywords(
    t.app,
    owner,
    a,
    keywords([
      { phrase: 'Rosen', topic: null },
      { phrase: 'Hecken', topic: null },
    ]),
  )
  const orders = keywordOrderService(t.app, exampleRates({ channel: 'selfhost' }))
  const quote = await orders.quote(owner, a, {
    kind: 'metrics',
    depth: null,
    fresh: true,
    targets: ids.map((id) => ({ id, version: 0 })),
  })
  await orders.admit(owner, a, randomUUID(), confirmation(quote))
  return { ids, quote }
}

async function compareRetryKeys(t: TestSystem) {
  const { a, owner, reader, other } = t.fixture
  const { ids, quote } = await metricOrder(t)
  for (const actor of [owner, reader, other]) {
    await t.app.read(actor, async (tx) => {
      for (const s of (await sessionScope(tx)).scopes) {
        await bind(tx, s, 'read')
        const { rows } = await tx.execute(sql`
          SELECT jobs.dashboard_metric_ids(${s.site},ARRAY[${quote.id}::uuid],0,NULL) AS actual,
            coalesce((SELECT jsonb_build_object(p.operation_id,jsonb_agg(i->>'id' ORDER BY i->>'id'))
              FROM jobs.purchase_entries(${s.site},${quote.id},false,NULL,ARRAY['metrics'],0,NULL,false,false) p
              CROSS JOIN LATERAL jsonb_array_elements(p.detail->'targets') i
              WHERE p.kind='metrics' AND p.operation_id=${quote.id} GROUP BY p.operation_id,p.detail->>'requested'
              HAVING count(*)=(p.detail->>'requested')::int),'{}') AS previous`)
        assert.deepEqual(rows[0]?.actual, rows[0]?.previous)
        const expected = actor === owner && s.site === a ? { [quote.id]: ids.toSorted() } : {}
        assert.deepEqual(rows[0]?.actual, expected)
      }
    })
  }
}

async function compareResearch(tx: Tx, s: Scope) {
  const run = await keywordDiscovery.runByNumber(tx, s.site, 1)
  const info = await keywordDiscovery.runByNumber(tx, s.site, 1, false)
  const list = await keywordDiscovery.listRuns(tx, s.site, 1, 1)
  if (!run) {
    assert.equal(info, undefined)
    assert.equal(list.total, 0)
    return
  }
  const { candidates, hidden, measured, with_volume, ...rest } = run
  assert.deepEqual(info, rest)
  assert.deepEqual(await keywordDiscovery.runById(tx, s.site, run.id), run)
  assert.partialDeepStrictEqual(list.runs[0], run)
  const { rows } = await tx.execute(sql`
    SELECT count(*) FILTER (WHERE NOT c.hidden)::int AS candidates,
      count(*) FILTER (WHERE c.hidden)::int AS hidden,
      count(m.measured_at) FILTER (WHERE NOT c.hidden)::int AS measured,
      count(m.volume) FILTER (WHERE NOT c.hidden)::int AS with_volume
    FROM data.discovery_candidate c LEFT JOIN data.discovery_metric m
      ON m.workspace_id=c.workspace_id AND m.key=c.key AND m.market=${run.market} AND m.language=${run.language}
    WHERE c.workspace_id=${s.site} AND c.run_id=${run.id}`)
  assert.deepEqual({ candidates, hidden, measured, with_volume }, rows[0])
  assert.deepEqual([candidates, hidden, measured, with_volume], [2, 1, 1, 1])
}

async function compareLists(tx: Tx, s: Scope, audit: Awaited<ReturnType<typeof gardenAudit>>) {
  await bind(tx, s, 'read')
  await auditInsights.resize(tx, 2)
  for (const filter of [
    {},
    { page: '2', order: 'status', direction: 'desc' },
    { criterion: 'no_title' },
    { term: 'rosen' },
    { page: '99' },
  ] as const) {
    const query = { part: 'inventory' as const, ...filter }
    const before = await auditInsights.inventory(tx, s, audit, query)
    assert.deepEqual(
      await auditInsights.inventoryRows(tx, s, audit, query),
      before && { rows: before.rows, total: before.total },
    )
  }
  await compareResearch(tx, s)
  const kinds = [
    'result_pages',
    'result_history',
    'result_comparisons',
    'search_trends',
    'bulk_figures',
    'business_profiles',
    'business_reviews',
  ] as const
  const groups = kinds.map((kind, since) => ({ kind, since }))
  const prior = []
  for (const { kind, since } of groups) prior.push(await agentContext.heldData(tx, s, kind, since))
  assert.deepEqual(await agentContext.heldGroups(tx, s, groups), prior)
}

async function compareAnswers(
  t: TestSystem,
  actor: TestSystem['fixture']['owner'],
  site: Scope['site'],
) {
  const input = { period: { from: '2026-12-01', to: '2026-12-21' }, day: '2026-12-12' }
  const old = await readAnswerResults(t.app, actor, site, input)
  const matrix = await answerMatrix(t.app, actor, site, input)
  assert.deepEqual([matrix.days, matrix.day], [old.days, old.day])
  assert.equal(matrix.table.length, site === t.fixture.a ? 1 : 0)
  const prior = await t.app.read(actor, async (tx) => {
    const s = (await sessionScope(tx)).scopes.find((item) => item.site === site)
    assert.ok(s)
    await bind(tx, s, 'read')
    return (
      await tx.execute(sql`
      SELECT a.answer AS id,data.visibility_origin(${site},a.answer) AS "localRun",
        ARRAY(SELECT m.domain FROM data.visibility_mention m WHERE m.workspace_id=a.workspace_id AND m.answer=a.answer
          AND m.named AND NOT m.own ORDER BY m.domain) AS competitors,
        ARRAY(SELECT DISTINCT c.domain FROM data.visibility_citation c WHERE c.workspace_id=a.workspace_id AND c.answer=a.answer
          AND c.kind='cited' ORDER BY c.domain) AS links,
        (SELECT count(*)::int FROM data.visibility_citation c
          WHERE c.workspace_id=${site} AND c.answer=a.answer AND c.kind='cited') AS citations,
        (SELECT count(*)::int FROM data.visibility_citation c
          WHERE c.workspace_id=${site} AND c.answer=a.answer AND c.kind='read') AS sources
      FROM data.visibility_answer a WHERE a.workspace_id=${site} AND a.mentioned IS NOT NULL`)
    ).rows
  })
  const named = await answersNamed(
    t.app,
    actor,
    site,
    matrix.table.map(({ id }) => id),
  )
  assert.deepEqual(
    matrix.table.map(({ id, localRun, citations, sources }) => {
      const row = named.find((r) => r.answer === id)
      return { id, localRun, citations, sources, competitors: row?.competitors, links: row?.sources }
    }),
    prior,
  )
  assert.deepEqual(
    matrix.table.map(({ question, topic, ...cell }) => {
      assert.equal(question, 'Wer baut Gartenhäuser?')
      assert.equal(topic, null)
      return cell
    }),
    old.cells,
  )
}

async function stateSnapshots(t: TestSystem) {
  const results = []
  for (const actor of [t.fixture.owner, t.fixture.reader, t.fixture.other]) {
    const { view } = await dashboard(t.app, actor)
    assert.ok(view)
    for (const range of [{}, { from: 1, to: 2, currentAgents: 'yes' as const }])
      results.push(await dashboardStates(t.app, actor, { view, figures: '1', ...range }))
  }
  return results
}

async function orderSnapshots(t: TestSystem) {
  const { owner, reader, other, a, c, org, foreignOrg } = t.fixture
  const { view } = await dashboard(t.app, owner)
  assert.ok(view)
  const all = await ordersPage(t.app, owner, { view })
  const query = { view, term: 'AuDiT' }
  const first = await ordersPage(t.app, owner, query)
  assert.ok(first.next)
  const second = await ordersPage(t.app, owner, { ...query, cursor: first.next })
  assert.ok(second.previous)
  const back = await ordersPage(t.app, owner, { ...query, cursor: second.previous })
  assert.deepEqual(back, first)
  assert.deepEqual(second.counts, first.counts)
  assert.equal(first.total, jobsPerPage + 1)
  assert.equal(new Set([...first.rows, ...second.rows].map((r) => r.operationId)).size, first.total)
  assert.ok([...first.rows, ...second.rows].every((r) => r.organizationId === org))
  const completed = await ordersPage(t.app, owner, { ...query, status: 'completed' })
  assert.deepEqual(completed.counts, { queued: jobsPerPage, completed: 1 })
  assert.equal(completed.total, 1)
  assert.partialDeepStrictEqual(completed.rows[0], {
    detail: { maximumCents: 10, chargedCents: 7, releasedCents: 3 },
  })
  const queued = await ordersPage(t.app, owner, { ...query, state: 'queued' })
  assert.deepEqual(queued.counts, { queued: jobsPerPage })
  const connection = await ordersPage(t.app, owner, { ...query, agent: 'connection' })
  assert.equal(connection.total, 1)
  const metrics = await ordersPage(t.app, owner, { view, term: 'Rosen', kind: 'metrics' })
  assert.equal(metrics.total, 1)
  const { view: limited } = await dashboard(t.app, reader)
  assert.ok(limited)
  const hidden = await ordersPage(t.app, reader, { view: limited, term: 'prüfung' })
  assert.ok(hidden.rows.some((row) => row.status === 'completed'))
  for (const row of hidden.rows)
    assert.partialDeepStrictEqual(row, {
      workspaceId: a,
      cancellable: false,
      detail: { priceVersion: null, maximumCents: null, chargedCents: null, releasedCents: null },
    })
  await assert.rejects(ordersPage(t.app, reader, { view: limited, workspaceId: c }), {
    code: 'not_found',
  })
  const { view: foreign } = await dashboard(t.app, other)
  assert.ok(foreign)
  const separate = await ordersPage(t.app, other, { view: foreign, term: 'audit' })
  assert.equal(separate.total, 1)
  assert.equal(separate.rows[0]?.organizationId, foreignOrg)
  return { all, first, second, back, completed, queued, connection, metrics, hidden, separate }
}

// The old search concatenated every field, including the subject from the full receipt.
async function previousMatches(t: TestSystem, terms: string[]) {
  const { owner, a } = t.fixture
  return t.app.read(owner, async (tx) => {
    const site = (await sessionScope(tx)).scopes.find((s) => s.site === a)
    assert.ok(site)
    await bind(tx, site, 'read')
    const result = await tx.execute(sql`
      WITH entries AS MATERIALIZED (
        SELECT * FROM jobs.run_entries(${a},NULL,NULL,0,NULL,false,true)
        UNION ALL SELECT * FROM jobs.purchase_entries(${a},NULL,true,NULL,NULL,0,NULL,false,false)
        UNION ALL SELECT * FROM jobs.work_entries(${a},NULL,NULL,0,NULL,false,false)
        UNION ALL SELECT * FROM jobs.link_check_entries(${a},NULL,NULL,0,NULL,false,false)
        UNION ALL SELECT * FROM jobs.check_entries(${site.org},${a},NULL,NULL,0,NULL,false,false)
      )
      SELECT term,ARRAY(SELECT operation_id FROM entries
        WHERE strpos(lower(concat_ws(' ',${site.organization}::text,${site.domain}::text,
          (SELECT display_name FROM app.workspace WHERE id=${a}),operation_id,terms,detail->>'subject')
          COLLATE pg_catalog.pg_unicode_fast),lower(term COLLATE pg_catalog.pg_unicode_fast))>0
        ORDER BY created_at DESC,operation_id DESC) AS ids
      FROM unnest(${sql.param(terms)}::text[]) WITH ORDINALITY t(term,n) ORDER BY n`)
    return result.rows
  })
}

await test('job searches match the previous SQL reader, including receipts and cursor edges', async () => {
  const previous = await formerReaders('job_search_speed.sql', [
    'jobs.run_entries(uuid,uuid[],text[],bigint,bigint,boolean,boolean)',
    'jobs.work_entries(uuid,uuid[],text[],bigint,bigint,boolean,boolean)',
    'jobs.link_check_entries(uuid,uuid[],text[],bigint,bigint,boolean,boolean)',
    'jobs.check_entries(uuid,uuid,uuid[],text[],bigint,bigint,boolean,boolean)',
  ])
  await using t = await setup({ price: 10 })
  const { a, b, c, owner, other, grantB } = t.fixture
  const consent = { maximum: 10, priceVersion: 1 }
  const { operationId: id } = await startAudit(t.app, owner, a, randomUUID(), standard, consent)
  const worker = await t.worker()
  try {
    await completeBillingAudit(worker, id, 7)
  } finally {
    await worker.close()
  }
  await metricOrder(t)
  await t.admin.query(
    `INSERT INTO data.link_check(workspace_id,epoch,actor,domain,day,state,created_at,finished_at)
     VALUES($1,$2,$3,'referrer.example','2025-11-01','complete',1,2)`,
    [a, t.epoch, owner.subject],
  )
  await t.admin.query('UPDATE app.workspace SET display_name=$2 WHERE id=$1', [a, 'Grün %_'])
  await startAudit(t.app, other, c, randomUUID(), standard, consent)
  for (let i = 1; i < jobsPerPage; i++)
    await startAudit(t.app, owner, i % 2 ? a : b, randomUUID(), standard, consent)
  const connected = await startAudit(t.app, owner, b, randomUUID(), standard, consent)
  await t.admin.query(
    'UPDATE jobs.operation SET grant_id=$1,grant_client=$2,grant_kind=$3 WHERE id=$4',
    [grantB.id, grantB.identity.client, grantB.identity.kind, connected.operationId],
  )
  const after = await orderSnapshots(t)
  const { view } = await dashboard(t.app, owner)
  assert.ok(view)
  const terms = [
    'site audit',
    'PRÜFUNG',
    'garten.example',
    '%_',
    '_%',
    id.toUpperCase(),
    id + ' Site',
    'referrer.example',
    'Rosen',
  ]
  const matches = []
  for (const term of terms) {
    const page = await ordersPage(t.app, owner, { view, workspaceId: a, term })
    assert.equal(page.total, page.rows.length)
    matches.push({ term, ids: page.rows.map((r) => r.operationId) })
  }
  for (const definition of previous) await t.admin.query(definition)
  assert.deepEqual(after, await orderSnapshots(t))
  assert.deepEqual(matches, await previousMatches(t, terms))
})

await test('large views match the single-site and previous SQL readers across access boundaries', async () => {
  const previous = await formerReaders('large_views.sql', [
    'app.dashboard_inputs(uuid,uuid,text,text,text[],bigint,bigint,boolean,boolean)',
    'app.report_directory(uuid,uuid,jsonb,bigint,uuid,integer)',
    'data.domain_lists(uuid,text[],text[],text)',
  ])
  await using t = await setup()
  const { a, b, c, owner, reader, other } = t.fixture
  const audit = await smallViews(t)
  await compareRetryKeys(t)
  const page = await dashboard(t.app, reader)
  assert.deepEqual(new Set(page.sites.map((s) => s.workspaceId)), new Set([a, b]))
  assert.equal(page.sites.find((s) => s.workspaceId === b)?.archived, true)
  assert.equal(page.sites.find((s) => s.workspaceId === b)?.canStart, false)
  for (const actor of [owner, reader, other]) {
    const sites = await t.app.read(actor, async (tx) => {
      const { scopes } = await sessionScope(tx)
      const directory = await tx.execute(sql`SELECT site FROM app.dashboard_sites()`)
      assert.deepEqual(new Set(directory.rows.map((r) => r.site)), new Set(scopes.map((s) => s.site)))
      const combined = await auditQueries.overviews(tx, scopes)
      const individual = []
      for (const s of scopes) {
        await bind(tx, s, 'read')
        individual.push(await auditQueries.overview(tx, s))
        await compareLists(tx, s, audit)
      }
      assert.deepEqual(combined, individual)
      return scopes.map((s) => s.site)
    })
    for (const site of sites) await compareAnswers(t, actor, site)
  }
  await assert.rejects(auditPages(t.app, reader, c, { limit: 50 }), { code: 'not_found' })
  await assert.rejects(answerMatrix(t.app, other, a, { period: { days: 30 } }), { code: 'not_found' })
  const foreign = await t.app.read(other, async (tx) =>
    (await sessionScope(tx)).scopes.find((s) => s.site === c),
  )
  assert.ok(foreign)
  for (const query of [
    sql`SELECT app.dashboard_activity(${c},${foreign.org},${foreign.actor},${foreign.stamp},true)`,
    sql`SELECT app.dashboard_inputs(${c},${foreign.org},${foreign.actor},${foreign.stamp},NULL,0,NULL,true,true)`,
  ])
    await assert.rejects(
      t.app.read(reader, (tx) => tx.execute(query)),
      { code: 'forbidden' },
    )
  const after = await stateSnapshots(t)
  // Replay only the prior readers in this disposable database, on the very same rows.
  for (const definition of previous) await t.admin.query(definition)
  assert.deepEqual(after, await stateSnapshots(t))
})
