import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditInsightQuery } from '@crawlfoundry/contracts/audit-insights'
import { getAuditInsights, getOperation, startAudit } from '@crawlfoundry/core'
import { fillLinkMetrics, processAudit } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

await test('one bounded reach read analyzes dense template graphs, sources and sitemap orphans', async () => {
  await using t = await setup()
  const { a, b, editor, reader } = t.fixture
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  await authorizedHttps(t, t.admin, worker)
  const nav = '<nav><a href="/a">A</a><a href="/b">B</a></nav>'
  const html = new Map([
    ['/', nav + '<main><a href="/a">Read</a></main>'],
    ['/a', nav + '<main><a href="/c">More</a></main>'],
    ['/b', nav],
    ['/c', ''],
  ])
  const source = samples(undefined, ({ path }) =>
    Promise.resolve({
      ok: true,
      path,
      redirects: 0,
      status: 200,
      html: '<html lang="en"><title>T</title><h1>T</h1>' + (html.get(path) ?? ''),
    }),
  )
  const job = await startAudit(t.app, editor, a, randomUUID(), { mode: 'http', pageLimit: 25 })
  await processAudit(worker, source, job.operationId)
  const { auditId } = await getOperation(t.app, reader, a, job.operationId)
  assert.ok(auditId)
  const [scope] = await t.app.read(reader, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const actor = { ...reader, expectedAccess: scope.stamp }
  const target = { workspaceId: a, auditId }
  const ask = async (query: Record<string, string>) =>
    getAuditInsights(t.app, actor, target, AuditInsightQuery.parse(query))
  const depth = async (query: Record<string, string> = {}) => {
    const result = await ask({ part: 'depth', ...query })
    assert.ok(result.part === 'depth')
    return result.distribution
  }
  // The fixture edits published rows. Store the link metrics again as the
  // worker backfill does, so readers see the edited network.
  const refresh = async () => {
    await t.admin.query('DELETE FROM data.audit_link_run WHERE audit_id=$1', [auditId])
    await t.admin.query('DELETE FROM data.audit_link_page WHERE audit_id=$1', [auditId])
    assert.equal(await fillLinkMetrics(worker), 1)
  }

  // Small crawl: self links do not count, content sources are separate.
  const small = await depth()
  assert.ok(small)
  assert.equal(small.orphanCandidates, null)
  const byPath = new Map(small.rows.map((row) => [row.path, row]))
  assert.deepEqual(
    ['/', '/a', '/b', '/c'].map((path) => {
      const row = byPath.get(path)
      return row && [row.depth, row.sources, row.contentSources, row.destinations]
    }),
    [
      [0, 0, 0, 2],
      [1, 2, 1, 2],
      [1, 2, 0, 1],
      [2, 1, 1, 0],
    ],
  )
  assert.deepEqual(
    (await depth({ filter: 'noContent' }))?.rows.map((r) => r.path),
    ['/b'],
  )
  assert.deepEqual(
    (await depth({ filter: 'oneSource' }))?.rows.map((r) => r.path),
    ['/c'],
  )
  assert.equal((await depth({ filter: 'orphans' }))?.total, 0)

  const ordinals = await t.admin.query<{ path: string; ordinal: number }>(
    `SELECT u.path,p.ordinal FROM data.audit_page p JOIN data.url_ref u ON u.id=p.url_id WHERE p.audit_id=$1`,
    [auditId],
  )
  const at = new Map(ordinals.rows.map((r) => [r.path, r.ordinal]))
  const c = at.get('/c')
  const pageB = at.get('/b')
  assert.ok(c !== undefined && pageB !== undefined && at.size === 4)
  const ordinalOf = (path: string) => at.get(path) ?? Number(path.split('/')[2])
  // Rated values are 0 to 100 with one decimal. Equal values keep the ordinal order.
  type Rated = (typeof small.rows)[number]
  const ranked = (rows: Rated[], descending: boolean) =>
    rows.every((row, i) => {
      const value = row.authority ?? NaN
      if (!(value >= 0 && value <= 100 && Math.round(value * 10) / 10 === value)) return false
      const prev = rows[i - 1]
      if (!prev) return true
      const before = prev.authority ?? NaN
      if (before === value) return ordinalOf(prev.path) < ordinalOf(row.path)
      return descending ? before > value : before < value
    })
  const sameView = async (row: Rated) => {
    const { path, urlId, ...graph } = row
    const detail = await ask({ part: 'page', focus: urlId })
    assert.ok(detail.part === 'page')
    assert.deepEqual(detail.page.graph, graph)
    const listing = await ask({ part: 'inventory', graph: 'yes', term: path })
    assert.ok(listing.part === 'inventory')
    assert.deepEqual(listing.rows.find((r) => r.urlId === urlId)?.graph, graph)
  }

  // Internal authority over the same graph: the entry page has no rated source.
  const high = await depth({ filter: 'authorityHigh' })
  const low = await depth({ filter: 'authorityLow' })
  assert.ok(high && low)
  assert.deepEqual([high.authorityPages, high.total, low.total], [4, 4, 4])
  assert.ok(ranked(high.rows, true) && ranked(low.rows, false))
  assert.equal(low.rows[0]?.path, '/')
  assert.equal(high.rows.at(-1)?.path, '/')
  assert.deepEqual(
    new Map(high.rows.map((r) => [r.path, r.authority])),
    new Map(low.rows.map((r) => [r.path, r.authority])),
  )
  for (const row of high.rows) assert.deepEqual(row, byPath.get(row.path))
  const pageA = byPath.get('/a')
  assert.ok(pageA)
  await sameView(pageA)

  // noindex and 404 pages leave the rating but keep depth and sources.
  await t.admin.query(
    `UPDATE data.audit_page SET facts=facts||'{"noindex":true}' WHERE audit_id=$1 AND ordinal=$2`,
    [auditId, pageB],
  )
  await t.admin.query('UPDATE data.audit_page SET status=404 WHERE audit_id=$1 AND ordinal=$2', [
    auditId,
    c,
  ])
  await refresh()
  const narrowed = await depth()
  assert.ok(narrowed)
  assert.equal(narrowed.authorityPages, 2)
  const narrowedBy = new Map(narrowed.rows.map((row) => [row.path, row]))
  assert.deepEqual(
    ['/', '/a', '/b', '/c'].map((path) => {
      const row = narrowedBy.get(path)
      return (
        row && [row.depth, row.sources, row.contentSources, row.destinations, row.authority === null]
      )
    }),
    [
      [0, 0, 0, 2, false],
      [1, 2, 1, 2, false],
      [1, 2, 0, 1, true],
      [2, 1, 1, 0, true],
    ],
  )
  // Only the entry link to /a remains between rated pages.
  const rise = await depth({ filter: 'authorityHigh' })
  const fall = await depth({ filter: 'authorityLow' })
  assert.deepEqual(
    rise?.rows.map((r) => r.path),
    ['/a', '/'],
  )
  assert.deepEqual(
    fall?.rows.map((r) => r.path),
    ['/', '/a'],
  )
  const [lead = NaN, entry = NaN] = rise?.rows.map((r) => r.authority ?? NaN) ?? []
  assert.ok(lead > entry)
  const pageC = narrowedBy.get('/c')
  assert.ok(pageC)
  await sameView(pageC)
  await t.admin.query(
    // Restore the measured observation. Rating requires an explicit noindex=false.
    `UPDATE data.audit_page SET status=200,facts=facts||'{"noindex":false}' WHERE audit_id=$1 AND ordinal=ANY($2::int[])`,
    [auditId, [pageB, c]],
  )
  await refresh()
  assert.deepEqual(await depth(), small)

  // Dense inventory beyond the former 10001 pair limit: 3000 pages share one
  // navigation template of 10 links. Three more pages have no source at all.
  await t.admin.query(
    `WITH inserted AS (
       INSERT INTO data.url_ref(workspace_id,normalization,path)
       SELECT $1,1,'/n/'||lpad(i::text,5,'0')||'/' FROM generate_series(4,3006) i
       RETURNING workspace_id,id,path
     ) INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
     SELECT workspace_id,$2,id,split_part(path,'/',3)::int,200,
       (SELECT facts-'sitemap' FROM data.audit_page WHERE audit_id=$2 AND ordinal=0)
         || CASE WHEN split_part(path,'/',3)::int IN (3004,3005) THEN '{"fromSitemap":true}'::jsonb ELSE '{}'::jsonb END,
       '{}'::text[],0,0 FROM inserted`,
    [a, auditId],
  )
  await t.admin.query(
    `INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount)
     SELECT $1::uuid,$2::uuid,$3::int,i,'content',1 FROM generate_series(4,3003) i
     UNION ALL SELECT $1,$2,4,i,'navigation',1 FROM generate_series(4,13) i`,
    [a, auditId, c],
  )
  await t.admin.query(
    `INSERT INTO data.edge_template(workspace_id,audit_id,src,exemplar,placement)
     SELECT $1,$2,i,4,'navigation' FROM generate_series(5,3003) i`,
    [a, auditId],
  )
  await t.admin.query('UPDATE data.audit SET pages_checked=3007 WHERE id=$1', [auditId])
  await refresh()
  const logical = await t.admin.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM data.graph WHERE audit_id=$1',
    [auditId],
  )
  assert.ok((logical.rows[0]?.n ?? 0) > 30000)

  const dense = await depth({ bucket: 'three', filter: 'oneSource', page: '150' })
  assert.ok(dense)
  const { rows, ...totals } = dense
  assert.deepEqual(totals, {
    checked: 3007,
    noSources: 4,
    orphanCandidates: null,
    buckets: { zero: 1, one: 2, two: 1, three: 3000, fourFive: 0, sixPlus: 0, unreachable: 3 },
    median: 3,
    p90: 3,
    max: 3,
    total: 2990,
    authorityPages: 3007,
  })
  assert.equal(rows.length, 10)
  assert.ok(rows.every((r) => r.sources === 1 && r.contentSources === 1 && r.destinations === 10))
  assert.equal((await depth({ filter: 'oneSource' }))?.total, 2991)
  assert.deepEqual(
    (await depth({ filter: 'noContent' }))?.rows.map((r) => r.path),
    ['/b', '/n/03004/', '/n/03005/', '/n/03006/'],
  )
  const hub = (await depth({ bucket: 'three' }))?.rows.find((r) => r.path === '/n/00004/')
  assert.deepEqual(hub && [hub.sources, hub.contentSources, hub.destinations], [3000, 1, 9])

  // The ten template targets link to each other symmetrically and lead the rating.
  const top = await depth({ filter: 'authorityHigh' })
  assert.ok(top)
  assert.equal(top.total, 3007)
  assert.ok(ranked(top.rows, true))
  const hubs = Array.from({ length: 10 }, (_, i) => '/n/' + String(i + 4).padStart(5, '0') + '/')
  assert.deepEqual(
    top.rows.slice(0, 10).map((r) => r.path),
    hubs,
  )
  const peak = top.rows[0]?.authority ?? NaN
  assert.ok(top.rows.slice(0, 10).every((r) => r.authority === peak))
  assert.ok((top.rows[10]?.authority ?? NaN) < peak)
  const bottom = await depth({ filter: 'authorityLow', page: '151' })
  assert.ok(bottom)
  assert.equal(bottom.rows.length, 7)
  assert.ok(ranked(bottom.rows, false))
  assert.equal(bottom.rows.at(-1)?.authority, peak)
  // Three isolated pages are symmetric. Pages linked by /c never rate lower.
  const floor = await depth({ bucket: 'unreachable' })
  assert.ok(floor)
  assert.deepEqual(
    floor.rows.map((r) => r.path),
    ['/n/03004/', '/n/03005/', '/n/03006/'],
  )
  const [isolated] = floor.rows
  assert.ok(isolated && floor.rows.every((r) => r.authority === isolated.authority))
  const reader20 = (await depth({ bucket: 'three' }))?.rows.find((r) => r.path === '/n/00020/')
  assert.ok(reader20)
  assert.ok((isolated.authority ?? NaN) <= (reader20.authority ?? NaN))
  assert.ok((reader20.authority ?? NaN) < peak)
  await sameView(reader20)

  // Orphans require a complete, unrestricted run that evaluated a sitemap.
  await t.admin.query(
    `UPDATE data.audit_page SET facts=facts||'{"sitemap":"added"}' WHERE audit_id=$1 AND ordinal=0`,
    [auditId],
  )
  await refresh()
  const listed = await depth({ filter: 'orphans' })
  assert.ok(listed)
  assert.equal(listed.orphanCandidates, 2)
  assert.equal(listed.noSources, 4)
  assert.deepEqual(
    listed.rows.map((r) => [r.path, r.depth, r.fromSitemap]),
    [
      ['/n/03004/', null, true],
      ['/n/03005/', null, true],
    ],
  )
  const page = await ask({ part: 'inventory', graph: 'yes', term: '/n/03004/' })
  assert.ok(page.part === 'inventory')
  assert.deepEqual(page.rows[0]?.graph, {
    depth: null,
    sources: 0,
    destinations: 0,
    contentSources: 0,
    fromSitemap: true,
    authority: isolated.authority,
  })
  // The orphan listing reports the same rated value as the inventory.
  assert.ok(listed.rows.every((r) => r.authority === isolated.authority))
  const plain = await ask({ part: 'inventory', graph: 'yes', term: '/n/00020/' })
  assert.ok(plain.part === 'inventory')
  assert.deepEqual(plain.rows[0]?.graph, {
    depth: 3,
    sources: 1,
    destinations: 10,
    contentSources: 1,
    authority: reader20.authority,
  })

  // Another workspace cannot read this run.
  for (const query of [{ part: 'depth' }, { part: 'depth', filter: 'authorityHigh' }])
    await assert.rejects(
      getAuditInsights(t.app, actor, { workspaceId: b, auditId }, AuditInsightQuery.parse(query)),
    )

  // The navigation template repeats 187 targets on 2999 pages, about 560000
  // links. The worker analyzes up to 2,000,000 links once per run.
  await t.admin.query(
    `INSERT INTO data.audit_edge(workspace_id,audit_id,src,dst,placement,amount)
     SELECT $1,$2,4,i,'navigation',1 FROM generate_series(14,190) i`,
    [a, auditId],
  )
  await refresh()
  assert.equal((await depth())?.buckets.unreachable, 3)
  // Without stored metrics a request analyzes at most 500000 links. Beyond that
  // the analysis stays unknown, never truncated.
  await t.admin.query('DELETE FROM data.audit_link_run WHERE audit_id=$1', [auditId])
  await t.admin.query('DELETE FROM data.audit_link_page WHERE audit_id=$1', [auditId])
  assert.equal(await depth(), null)
  assert.equal(await depth({ filter: 'authorityLow' }), null)
  const unknown = await ask({ part: 'inventory', graph: 'yes', term: '/n/00020/' })
  assert.ok(unknown.part === 'inventory')
  assert.equal(unknown.rows[0]?.graph, null)
})
