import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditInsightQuery } from '@crawlfoundry/contracts/audit-insights'
import { getAuditInsights, getOperation, startAudit } from '@crawlfoundry/core'
import { fillLinkMetrics, processAudit } from '@crawlfoundry/core/worker'
import { auditCrawlLog, auditInsights, bind, listScopes } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

const LinkRelations = [
  undefined,
  'broken',
  'redirect',
  'nofollow',
  'noindex',
  'canonical',
  'empty',
  'weak',
  'sponsored',
  'ugc',
] as const

// Thirty pages share a navigation that differs per page in its language switch
// and in the missing self link, and a footer with sponsored and broken links.
function site(path: string) {
  const nav =
    '<nav><a href="/">Home</a>' +
    Array.from({ length: 10 }, (_, i) => `/p/${i + 1}`)
      .filter((target) => target !== path)
      .map((target) => `<a href="${target}">Topic ${target.slice(3)}</a>`)
      .join('') +
    `<a href="/de${path === '/' ? '' : path}">DE</a></nav>`
  const footer =
    '<footer><a href="/p/1">About</a><a href="/gone">Gone</a>' +
    '<a href="/partner" rel="sponsored">Partner</a><a href="/p/2" rel="nofollow">Legal</a></footer>'
  const n = Number(path.split('/')[2] ?? 0)
  const main =
    path === '/'
      ? '<main><a href="/p/20">Featured</a><a href="/p/21"></a></main>'
      : n >= 1 && n < 30
        ? `<main><a href="/p/${n + 1}">Next</a><a href="/p/${(n * 7) % 30 || 30}" rel="ugc">Comment</a>` +
          '<a href="/p/1">Topic 1</a></main>'
        : ''
  const head =
    path === '/p/9'
      ? '<meta name="robots" content="noindex">'
      : path === '/p/8'
        ? '<link rel="canonical" href="https://garten.auditfixture/p/1">'
        : ''
  return `<html lang="en"><head><title>T ${path}</title>${head}</head><body><h1>T</h1>${nav}${main}${footer}</body></html>`
}

await test('stored link metrics and tolerant templates give the readers identical answers', async () => {
  await using t = await setup()
  const { a, b, editor, reader } = t.fixture
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  await authorizedHttps(t, t.admin, worker)
  const source = samples(undefined, ({ path }) =>
    Promise.resolve(
      path === '/gone' || path === '/partner'
        ? { ok: true, path, redirects: 0, status: 404, html: '' }
        : path.startsWith('/de')
          ? {
              ok: true,
              path,
              redirects: 0,
              status: 200,
              html: '<html lang="de"><title>DE</title><h1>DE</h1>',
            }
          : { ok: true, path, redirects: 0, status: 200, html: site(path) },
    ),
  )
  const crawl = async () => {
    const job = await startAudit(t.app, editor, a, randomUUID(), { mode: 'http', pageLimit: 100 })
    await processAudit(worker, source, job.operationId)
    const { auditId } = await getOperation(t.app, reader, a, job.operationId)
    assert.ok(auditId)
    return auditId
  }
  const auditId = await crawl()
  const [scope] = await t.app.read(reader, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const actor = { ...reader, expectedAccess: scope.stamp }
  const ask = (query: Record<string, string>, run = auditId) =>
    getAuditInsights(t.app, actor, { workspaceId: a, auditId: run }, AuditInsightQuery.parse(query))
  const count = async (sql: string) =>
    Number((await t.admin.query<{ n: number }>(sql, [auditId])).rows[0]?.n)

  // The navigation is stored once with per page exceptions.
  assert.equal(await count('SELECT count(*)::int AS n FROM data.audit_link_run WHERE audit_id=$1'), 1)
  assert.ok((await count('SELECT count(*)::int AS n FROM data.edge_template WHERE audit_id=$1')) >= 25)
  assert.ok((await count('SELECT count(*)::int AS n FROM data.edge_omission WHERE audit_id=$1')) >= 30)

  const paths = await t.admin.query<{ id: string; path: string }>(
    `SELECT u.id,u.path FROM data.audit_page p JOIN data.url_ref u ON u.id=p.url_id WHERE p.audit_id=$1 ORDER BY u.path`,
    [auditId],
  )
  const urls = new Map(paths.rows.map((row) => [row.path, row.id]))
  const pick = ['/', '/p/1', '/p/5', '/p/9', '/p/21', '/de/p/3'].map((path) => {
    const id = urls.get(path)
    assert.ok(id, path)
    return id
  })
  const queries: Record<string, string>[] = []
  for (const area of [undefined, 'content', 'navigation', 'footer'])
    for (const rel of LinkRelations)
      for (const page of ['1', '2'])
        queries.push({ part: 'links', page, ...(area ? { area } : {}), ...(rel ? { rel } : {}) })
  for (const focus of pick)
    for (const side of ['in', 'out']) queries.push({ part: 'links', focus, side })
  queries.push({ part: 'links', term: 'topic' }, { part: 'links', term: 'p/2', rel: 'nofollow' })
  for (const filter of [undefined, 'orphans', 'noContent', 'oneSource', 'authorityHigh', 'authorityLow'])
    for (const bucket of [undefined, 'one', 'two', 'unreachable'])
      queries.push({ part: 'depth', ...(filter ? { filter } : {}), ...(bucket ? { bucket } : {}) })
  for (const focus of pick) queries.push({ part: 'page', focus })
  queries.push({ part: 'inventory', graph: 'yes' }, { part: 'inventory', graph: 'yes', page: '2' })
  // Refusals belong to the answer: both storages must refuse the same queries.
  const answers = async () =>
    Promise.all(
      queries.map((query) =>
        ask(query).catch((error: unknown) => ({ refused: (error as { code?: string }).code })),
      ),
    )
  const stored = await answers()
  const crawlLog = (newest: boolean) =>
    t.app.read(reader, async (tx) => {
      await bind(tx, scope, 'read')
      return auditCrawlLog.pages(tx, scope, auditId, { newest })
    })
  const logs = async () => [await crawlLog(false), await crawlLog(true)]
  const storedLogs = await logs()
  assert.ok(storedLogs[0]?.rows.some((row) => row.depth === 1))
  for (const index of [
    queries.findIndex((q) => q.part === 'links' && q.side === 'out' && q.focus === pick[0]),
    queries.findIndex((q) => q.term === 'topic'),
  ]) {
    const listing = stored[index]
    assert.ok(listing && 'part' in listing && listing.part === 'links' && listing.total > 0)
  }
  const links = stored.find((row) => 'part' in row && row.part === 'links')
  assert.ok(links && 'part' in links && links.part === 'links' && links.total > 300)
  const depth = stored.find((row) => 'part' in row && row.part === 'depth')
  assert.ok(
    depth &&
      'part' in depth &&
      depth.part === 'depth' &&
      depth.distribution &&
      depth.distribution.rows.length >= 20,
  )

  const graph = async () =>
    (
      await t.admin.query<Record<string, unknown>>(
        `SELECT src,dst,placement,amount,flags,anchor,requested,extra,empty_anchor
         FROM data.graph WHERE audit_id=$1 ORDER BY src,dst,placement`,
        [auditId],
      )
    ).rows
  const logical = await graph()
  const forget = () =>
    t.admin
      .query('DELETE FROM data.audit_link_run WHERE audit_id=$1', [auditId])
      .then(() => t.admin.query('DELETE FROM data.audit_link_page WHERE audit_id=$1', [auditId]))

  // Without stored metrics the readers analyze the network per request as before.
  await forget()
  assert.deepEqual(await answers(), stored)
  assert.deepEqual(await logs(), storedLogs)

  // The former storage: every link as its own row, no template.
  await t.admin.query(
    `WITH rows AS MATERIALIZED (SELECT * FROM data.graph WHERE audit_id=$1),
     cleared AS (DELETE FROM data.edge_template WHERE audit_id=$1),
     removed AS (DELETE FROM data.audit_edge WHERE audit_id=$1)
     SELECT count(*) FROM rows`,
    [auditId],
  )
  assert.equal(await count('SELECT count(*)::int AS n FROM data.graph WHERE audit_id=$1'), 0)
  await t.admin.query(
    `INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount,flags,anchor,requested,extra,empty_anchor)
     SELECT $2,$1,(r->>'src')::int,(r->>'dst')::int,r->>'placement',(r->>'amount')::int,(r->>'flags')::smallint,
       r->>'anchor',r->>'requested',nullif(r->'extra','null'::jsonb),(r->>'empty_anchor')::boolean
     FROM jsonb_array_elements($3::jsonb) r`,
    [auditId, a, JSON.stringify(logical)],
  )
  assert.deepEqual(await graph(), logical)
  assert.deepEqual(await answers(), stored)
  assert.deepEqual(await logs(), storedLogs)

  // The worker backfill stores the metrics of the former run again, once.
  assert.equal(await fillLinkMetrics(worker), 1)
  assert.equal(await fillLinkMetrics(worker), 0)
  assert.deepEqual(await answers(), stored)
  assert.deepEqual(await logs(), storedLogs)

  // Another workspace reads neither metrics nor links of this run.
  // Like workspaceQuery, bind the authorized scope, then ask for the other site.
  const outside = await t.app.read(reader, async (tx) => {
    await bind(tx, scope, 'read')
    return auditInsights.linkMetrics(tx, { ...scope, site: b }, auditId, null, null)
  })
  assert.equal(outside, undefined)
  await assert.rejects(
    getAuditInsights(
      t.app,
      actor,
      { workspaceId: b, auditId },
      AuditInsightQuery.parse({ part: 'links' }),
    ),
  )
  // Neither the app nor the worker call the internal functions directly.
  for (const role of ['cf_app', 'cf_worker', 'cf_auth'])
    for (const routine of [
      'data.save_link_metrics(uuid,uuid,jsonb)',
      'data.audit_link_rows(uuid,uuid,uuid,text,text,text,int,text,boolean)',
      'data.insight_links_scan(uuid,uuid,uuid,text,text,text,int,text)',
      'data.link_listing(uuid,uuid,uuid,text,text,text,int,text)',
      'data.audit_link_depths(uuid,uuid,integer)',
    ]) {
      const rights = await t.admin.query<{ allowed: boolean }>(
        "SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed",
        [role, routine],
      )
      assert.equal(rights.rows[0]?.allowed, false, role + ' ' + routine)
    }

  // Three newer runs reduce this one: pages, findings and metrics stay, single links go.
  for (let i = 0; i < 3; i++) await crawl()
  assert.equal(await count('SELECT count(*)::int AS n FROM data.graph WHERE audit_id=$1'), 0)
  assert.ok((await count('SELECT count(*)::int AS n FROM data.audit_page WHERE audit_id=$1')) > 30)
  const runs = await ask({ part: 'runs', ids: auditId })
  assert.ok(runs.part === 'runs')
  assert.equal(runs.runs[0]?.retention, 'reduced')
  const depthAfter = await ask({ part: 'depth' })
  assert.deepEqual(depthAfter, depth)
  const pageAfter = await ask({ part: 'page', focus: pick[2] ?? '' })
  assert.deepEqual(pageAfter, stored[queries.findIndex((q) => q.part === 'page' && q.focus === pick[2])])
  await assert.rejects(ask({ part: 'links' }), { code: 'detail_expired' })
  await assert.rejects(ask({ part: 'inventory', criterion: 'no_sources' }), { code: 'detail_expired' })
})
