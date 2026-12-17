import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditId } from '@crawlfoundry/contracts/access'
import { AuditInsightQuery } from '@crawlfoundry/contracts/audit-insights'
import { AuditStatsQuery, RunStats, runHealth } from '@crawlfoundry/contracts/audit-stats'
import type { Fetched } from '@crawlfoundry/contracts/fetch'
import {
  getAuditCrawlLog,
  getAuditInsights,
  getAuditStats,
  getOperation,
  organizationAudits,
  startAudit,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { listScopes, type Database } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import { setup, type TestSystem } from '../setup.ts'

// Synthetic pages only. The fetch adapter never opens a connection.
const json = (value: unknown) =>
  '<script type="application/ld+json">' + JSON.stringify(value) + '</script>'
const html = (title: string, body: string) =>
  '<html lang="de"><title>' +
  title +
  '</title><meta name="description" content="Pflegetipps für Rasen, Beete und Hecken im ganzen Gartenjahr.">' +
  '<h1>' +
  title +
  '</h1><main><p>' +
  'Rasen, Beete und Hecken brauchen unterschiedliche Pflege. '.repeat(25) +
  '</p>' +
  body +
  '</main></html>'
const site: Record<string, Fetched> = {
  '/': {
    ok: true,
    path: '/',
    status: 200,
    redirects: 0,
    elapsed: 30,
    headers: 1,
    response: {
      ttfb: 12,
      transferred: 4321,
      type: 'text/html; charset=utf-8',
      cache: 'max-age=60',
      hsts: 'max-age=31536000',
    },
    html: html(
      'Gartenpflege im Jahreslauf',
      json({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'Product', name: 'Schere' },
          { '@type': 'Product', name: 'Hacke' },
        ],
      }) +
        json({ '@context': 'https://schema.org', '@type': 'Organization', name: 'Garten' }) +
        '<a href="/b" rel="nofollow">Beete pflegen</a><a href="/old">Hecken schneiden</a>' +
        '<a href="/d">Rasen mähen</a>',
    ),
  },
  '/b': {
    ok: true,
    path: '/b',
    status: 200,
    redirects: 0,
    html: html(
      'Beete im Frühjahr anlegen',
      json({ '@context': 'https://schema.org', '@type': 'Product', name: 'Spaten' }) +
        '<a href="/c">Hecken schneiden</a>',
    ),
  },
  '/c': {
    ok: true,
    path: '/c',
    status: 200,
    redirects: 0,
    html: html('Hecken richtig schneiden', '<a href="/b">Beete pflegen</a>'),
  },
  '/d': { ok: true, path: '/d', status: 404, redirects: 0, html: '' },
}
const fetchSite = samples(undefined, ({ path }) => {
  const reply = path === '/old' ? { ...site['/c']!, redirects: 1 } : site[path]
  return Promise.resolve(reply ?? { ok: true, path, status: 404, redirects: 0, html: '' })
})
// A larger site: every page links to the next ten, so a small page limit stops partial.
const chain = samples(undefined, ({ path }) => {
  const n = path === '/' ? 0 : Number(path.slice(3))
  const links = Array.from(
    { length: 10 },
    (_, i) => '<a href="/p-' + (n + i + 1) + '">Teil ' + (n + i + 1) + '</a>',
  )
  return Promise.resolve({
    ok: true,
    path,
    status: 200,
    redirects: 0,
    html: html('Gartenpflege Teil ' + n, links.join('')),
  })
})

async function run(t: TestSystem, worker: Database, source: typeof chain, pageLimit: number) {
  const { a, owner } = t.fixture
  const job = await startAudit(t.app, owner, a, randomUUID(), { mode: 'http', pageLimit })
  await processAudit(worker, source, job.operationId)
  const { auditId, status } = await getOperation(t.app, owner, a, job.operationId)
  assert.equal(status, 'completed')
  return AuditId.parse(auditId)
}

await test('partial runs keep all details for the last three runs and pages for older ones', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    await authorizedHttps(t, t.admin, worker)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    const series = async () => {
      const result = await getAuditStats(t.app, actor, { workspaceId: a }, { part: 'series' })
      assert.ok(result.part === 'series')
      return result.runs.map((r) => [r.auditId, r.coverage, r.details, r.retention])
    }
    // Each run stops at its page limit, like a large crawl that ends at its limit or run time.
    const runs: AuditId[] = []
    for (let i = 0; i < 3; i++) runs.push(await run(t, worker, chain, 5))
    const [first, second, third] = runs
    assert.deepEqual(await series(), [
      [third, 'partial', true, 'full'],
      [second, 'partial', true, 'full'],
      [first, 'partial', true, 'full'],
    ])
    const fourth = await run(t, worker, chain, 5)
    // The fourth newest keeps pages, findings and link metrics without single links.
    assert.deepEqual(await series(), [
      [fourth, 'partial', true, 'full'],
      [third, 'partial', true, 'full'],
      [second, 'partial', true, 'full'],
      [first, 'partial', true, 'reduced'],
    ])
    // Page level comparison works across the retained partial runs.
    const compare = await getAuditStats(
      t.app,
      actor,
      { workspaceId: a },
      { part: 'compare', before: second!, after: fourth },
    )
    assert.ok(compare.part === 'compare')
    assert.ok(compare.pages)
  } finally {
    await worker.close()
  }
})

await test('stored figures carry chart buckets, link totals, levels, structured types and the page answer', async () => {
  await using t = await setup()
  const { a, org, owner, other } = t.fixture
  const worker = await t.worker()
  try {
    await authorizedHttps(t, t.admin, worker)
    const auditId = await run(t, worker, fetchSite, 25)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    const detail = await getAuditStats(
      t.app,
      actor,
      { workspaceId: a },
      AuditStatsQuery.parse({ part: 'run', auditId }),
    )
    assert.ok(detail.part === 'run')
    const stats = RunStats.parse(detail.run.stats)
    assert.equal(stats.checked, 4)

    // Levels partition the affected pages. The 404 page is the error page.
    assert.ok(stats.levels)
    assert.equal(stats.levels.error, stats.errors)
    assert.equal(stats.levels.error + stats.levels.warning + stats.levels.notice, stats.affected)
    assert.ok(stats.levels.error >= 1)

    // Buckets count every measured page once and keep their bounds.
    assert.ok(stats.charts)
    const sum = (counts: number[] | undefined) => (counts ?? []).reduce((n, c) => n + c, 0)
    assert.deepEqual(stats.charts.title?.bounds, [0, 9, 29, 44, 60, 75])
    assert.equal(sum(stats.charts.title?.counts), 3)
    assert.equal(stats.charts.title?.counts[2], 3)
    assert.equal(sum(stats.charts.description?.counts), 3)
    assert.equal(sum(stats.charts.words?.counts), 3)
    assert.equal(sum(stats.charts.outgoing?.counts), 3)
    assert.equal(sum(stats.charts.bytes?.counts), 3)
    // Measured pages carry their response time. This lab run keeps no request
    // log, so the 404 page has none.
    assert.equal(sum(stats.charts.elapsed?.counts), 3)
    assert.equal(stats.charts.elapsed?.counts[0], 3)

    // Link totals stay with the run summary.
    assert.ok(stats.linkTotals)
    const links = stats.linkTotals
    assert.equal(links.all, links.content + links.navigation + links.footer)
    assert.equal(links.nofollow, 1)
    assert.equal(links.redirect, 1)
    assert.equal(links.broken, 1)

    // Structured data per type: pages and typed entities.
    assert.deepEqual(stats.structuredTypes, {
      Product: { pages: 2, occurrences: 3 },
      Organization: { pages: 1, occurrences: 1 },
    })

    // The inventory filters by structured type. Unknown labels are refused.
    const target = { workspaceId: a, auditId }
    const listed = async (markupType?: string) => {
      const result = await getAuditInsights(
        t.app,
        actor,
        target,
        AuditInsightQuery.parse({ part: 'inventory', ...(markupType && { markupType }) }),
      )
      assert.ok(result.part === 'inventory')
      return result.rows.map((row) => row.path).sort()
    }
    assert.deepEqual(await listed('Product'), ['/', '/b'])
    assert.deepEqual(await listed('Organization'), ['/'])
    assert.deepEqual(await listed('Recipe'), [])
    assert.equal((await listed()).length, 4)
    assert.equal(AuditInsightQuery.safeParse({ part: 'inventory', markupType: 'evil' }).success, false)
    const folders = await getAuditInsights(
      t.app,
      actor,
      target,
      AuditInsightQuery.parse({ part: 'directories', markupType: 'Product' }),
    )
    assert.ok(folders.part === 'directories')

    // The page detail returns the recorded answer and the entities per type.
    const all = await getAuditInsights(
      t.app,
      actor,
      target,
      AuditInsightQuery.parse({ part: 'inventory' }),
    )
    assert.ok(all.part === 'inventory')
    const home = all.rows.find((row) => row.path === '/')
    assert.ok(home)
    const page = await getAuditInsights(
      t.app,
      actor,
      target,
      AuditInsightQuery.parse({ part: 'page', focus: home.urlId }),
    )
    assert.ok(page.part === 'page')
    const technical = page.page.facts?.technical
    assert.deepEqual(technical?.response, site['/']?.ok && site['/'].response)
    assert.equal(technical?.headers, 1)
    assert.equal(technical?.elapsed, 30)
    assert.ok((technical?.bytes ?? 0) > 1000)
    assert.deepEqual(page.page.facts?.structured?.counts, { Organization: 1, Product: 2 })
    const plain = all.rows.find((row) => row.path === '/c')
    assert.equal(plain?.facts?.technical?.response, undefined)

    // The crawl history shows the same health as the overview and the trend.
    const history = await getAuditCrawlLog(t.app, actor, { workspaceId: a }, { part: 'history' })
    assert.ok(history.part === 'history')
    const overview = await organizationAudits(t.app, owner, org)
    const latest = overview.rows.find((row) => row.workspaceId === a)?.latest
    assert.equal(history.runs[0]?.health, latest?.health)
    assert.equal(history.runs[0]?.health, runHealth(stats))
    assert.ok(typeof latest?.health === 'number')

    // Another organization reads nothing.
    await assert.rejects(
      getAuditInsights(
        t.app,
        other,
        target,
        AuditInsightQuery.parse({ part: 'inventory', markupType: 'Product' }),
      ),
    )
  } finally {
    await worker.close()
  }
})
