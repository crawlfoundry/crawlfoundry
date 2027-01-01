import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  auditAnchors,
  auditComparedLinks,
  auditComparedPages,
  auditComparison,
  auditDevices,
  auditExceptions,
  auditFindingPages,
  auditFindingList,
  auditLinkDepth,
  auditLinks,
  auditLinkSummary,
  auditLog,
  auditOverview,
  auditPages,
  auditPerformancePages,
  auditPerformanceView,
  auditPriorities,
  auditProgress,
  auditRepeatedLinks,
  auditRuns,
  auditStatistics,
  auditStructuredData,
  auditTimeline,
  auditTreeView,
  auditTrends,
  changeAuditException,
  getAuditInsights,
  getAuditStats,
  removeAuditException,
  saveAuditExceptions,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { runHealth } from '@crawlfoundry/contracts/audit-stats'
import { listScopes } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'
import { publicRun } from './audit-public-run.ts'
import { articlePage } from './article-page.ts'
import { crawled } from './two-runs-fixture.ts'

await test('a removed menu on the same entry leaves two checked pages deeper', async () => {
  await using t = await setup()
  const worker = await t.worker()
  const { a, owner } = t.fixture
  const links = '<a href="/shop/a">A</a><a href="/shop/b">B</a>'
  const run = (menu: boolean) =>
    crawled(t, worker, ({ path }) => {
      const html =
        path === '/'
          ? '<a href="/shop">Shop</a>' + (menu ? '<nav>' + links + '</nav>' : '')
          : path === '/shop'
            ? links
            : '<p>Artikel</p>'
      return Promise.resolve({
        ok: true,
        path,
        status: 200,
        redirects: 0,
        html: '<html lang="de">' + html,
      })
    })
  try {
    const before = await run(true)
    const after = await run(false)
    const result = await auditPriorities(t.app, owner, a, after)
    assert.equal(result.before?.auditId, before)
    const item = result.items.find((row) => row.kind === 'menu')
    assert.equal(item?.source.path, '/')
    assert.deepEqual(item?.pages.map((p) => p.path).sort(), ['/shop/a', '/shop/b'])
    assert.ok(item?.pages.every((p) => p.clicks === null && p.impressions === null))
  } finally {
    await worker.close()
  }
})

const refused = (code: string) => (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === code

await test('programs read the Site Audit with the figures of the app', async () => {
  await using t = await setup()
  const worker = await t.worker()
  const { a, c, other } = t.fixture
  try {
    const id = await publicRun(t, worker, 60)
    const [scope] = await t.app.read(t.fixture.owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const owner = { ...t.fixture.owner, expectedAccess: scope.stamp }
    await processAudit(
      worker,
      samples(undefined, ({ path }) => articlePage(path, 60, 'navigation')),
      id,
    )
    const { rows } = await t.admin.query<{ id: AuditId }>(
      'SELECT result_id AS id FROM jobs.operation WHERE id=$1',
      [id],
    )
    const auditId = rows[0]!.id
    const insight = async <P extends string>(query: { part: P } & Record<string, unknown>) => {
      const value = await getAuditInsights(t.app, owner, { workspaceId: a, auditId }, query as never)
      assert.equal(value.part, query.part)
      return value as Extract<typeof value, { part: P }>
    }
    const totals = (await insight({ part: 'overview' })).totals
    const priorities = await auditPriorities(t.app, owner, a, auditId)
    assert.deepEqual(priorities.traffic, { missing: 'no_right' })
    // Without a run before and without Search Console only the rules remain, by affected pages.
    assert.ok(priorities.items.length)
    assert.ok(priorities.items.every((item) => item.kind === 'rule' && item.clicks === null))
    assert.deepEqual((await insight({ part: 'priorities' })).items, priorities.items)
    await assert.rejects(auditPriorities(t.app, other, c, auditId), refused('not_found'))
    const point = await getAuditStats(t.app, owner, { workspaceId: a }, { part: 'run', auditId })
    assert.ok(point.part === 'run' && point.run.stats)
    const { stats } = point.run

    // One run by its ID, its number and as the newest one.
    const overview = await auditOverview(t.app, owner, a, {})
    assert.equal(overview.run.auditId, auditId)
    assert.ok(overview.run.number && overview.run.view?.endsWith('/audit/runs/' + overview.run.number))
    for (const audit of [auditId, String(overview.run.number)])
      assert.deepEqual(await auditOverview(t.app, owner, a, { audit }), overview)
    assert.equal(overview.health.score, runHealth(stats))
    assert.deepEqual(stats.rules, totals.rules)
    assert.equal(overview.pages.withFindings, totals.affected)
    assert.deepEqual(overview.exceptions, { rules: 0, findings: 0 })

    // Lists continue where they stopped and name the total.
    const first = await auditPages(t.app, owner, a, { limit: 25, fields: ['title', 'depth', 'rules'] })
    assert.equal(first.total, 60)
    assert.equal(first.items.length, 25)
    assert.equal(first.next, 25)
    const all = [...first.items]
    for (const offset of [25, 50]) {
      const next = await auditPages(t.app, owner, a, { limit: 25, offset, fields: ['title'] })
      assert.equal(next.next, offset === 25 ? 50 : null)
      all.push(...next.items)
    }
    assert.equal(new Set(all.map((page) => page.urlId)).size, 60)
    const reverse = await auditPages(t.app, owner, a, {
      sort: 'path',
      direction: 'desc',
      limit: 25,
      offset: 25,
    })
    assert.equal(reverse.total, 60)
    assert.deepEqual(
      reverse.items.map((row) => row.urlId),
      all
        .toReversed()
        .slice(25, 50)
        .map((row) => row.urlId),
    )
    const shown = await insight({ part: 'inventory', graph: 'yes' })
    for (const [index, page] of shown.rows.entries())
      assert.deepEqual(first.items[index], {
        urlId: page.urlId,
        path: page.path,
        title: page.facts?.title ?? null,
        depth: page.graph?.depth ?? null,
        rules: page.issues,
      })
    await assert.rejects(
      auditPages(t.app, owner, a, { limit: 25, offset: 10 }),
      refused('invalid_request'),
    )

    const findings = await auditFindingList(t.app, owner, a, { locale: 'de' })
    assert.deepEqual(
      Object.fromEntries(findings.items.map((row) => [row.rule, row.pages])),
      totals.rules,
    )
    const top = findings.items[0]!
    assert.equal(top.since?.auditId, auditId)
    const pages = await auditFindingPages(t.app, owner, a, { rule: top.rule, limit: 500, locale: 'de' })
    assert.equal(pages.total, top.pages)
    assert.equal(pages.items.length, top.pages)
    assert.equal(pages.rule.fix, top.fix)

    // Links, every anchor text and the network.
    const links = await auditLinks(t.app, owner, a, { limit: 500 })
    const window = await insight({ part: 'links' })
    assert.equal(links.total, window.total)
    assert.deepEqual(links.items.slice(0, 20), window.rows)
    const home = await auditLinks(t.app, owner, a, { url: '/', direction: 'out' })
    assert.equal(home.page?.path, '/')
    assert.ok(home.items.every((link) => link.source.path === '/'))
    const anchors = await auditAnchors(t.app, owner, a, { limit: 500 })
    assert.equal(anchors.total, window.anchors?.distinct)
    for (const [index, anchor] of (window.anchors?.top ?? []).entries()) {
      const { examples, ...figures } = anchors.items[index]!
      assert.deepEqual(figures, anchor)
      assert.ok(examples.length >= 1)
    }
    const summary = await auditLinkSummary(t.app, owner, a, {})
    assert.deepEqual(summary.kinds, window.distribution)
    assert.ok(summary.strongest.length)
    const depth = await auditLinkDepth(t.app, owner, a, { limit: 500 })
    const reach = await insight({ part: 'depth' })
    assert.equal(depth.items.length, 60)
    assert.equal(depth.distribution?.median, reach.distribution?.median)
    assert.deepEqual(
      depth.items.slice(0, 20).map((row) => row.path),
      reach.distribution?.rows.map((row) => row.path),
    )
    await auditRepeatedLinks(t.app, owner, a, {})
    assert.equal((await auditTreeView(t.app, owner, a, {})).pages, 60)
    assert.equal((await auditStructuredData(t.app, owner, a, { state: 'all' })).total, 60)
    assert.equal((await auditPerformanceView(t.app, owner, a, {})).performance.pages, 60)
    assert.equal((await auditPerformancePages(t.app, owner, a, { limit: 10 })).items.length, 10)
    assert.equal((await auditLog(t.app, owner, a, { order: 'desc' })).total, 60)
    assert.equal((await auditTimeline(t.app, owner, a, {})).logged, 60)
    assert.equal((await auditProgress(t.app, owner, a, id)).progress, null)
    const devices = await auditDevices(t.app, owner, a, { limit: 1 })
    assert.equal(devices.items.length, Math.min(1, devices.total))
    const statistics = await auditStatistics(t.app, owner, a, { sections: ['http', 'links'] })
    assert.deepEqual(statistics.sections, {
      http: { http: stats.http },
      links: { links: stats.links, linkTotals: stats.linkTotals },
    })

    // Exceptions keep the finding and the score and are reported separately.
    const target = pages.items[0]!
    const { ids } = await saveAuditExceptions(t.app, owner, a, {
      exceptions: [{ rule: top.rule, scope: 'page', path: target.path, reason: 'Bewusst so' }],
    })
    const changed = await auditOverview(t.app, owner, a, {})
    assert.deepEqual(changed.exceptions, { rules: 1, findings: 1 })
    assert.deepEqual(changed.health, overview.health)
    assert.deepEqual(changed.findings, overview.findings)
    const marked = await auditFindingPages(t.app, owner, a, { rule: top.rule, limit: 500 })
    assert.deepEqual(
      marked.items.filter((row) => row.excepted).map((row) => row.path),
      [target.path],
    )
    const [entry] = (await auditExceptions(t.app, owner, a)).exceptions
    assert.ok(entry?.createdBy)
    assert.deepEqual(entry.exceptionId, ids[0])
    await changeAuditException(t.app, owner, a, ids[0]!, { expiresAt: Date.now() + 60_000 })
    // The same place again updates the entry instead of adding a second one.
    await saveAuditExceptions(t.app, owner, a, {
      exceptions: [{ rule: top.rule, scope: 'page', path: target.path, reason: 'Neuer Grund' }],
    })
    assert.deepEqual(
      (await auditExceptions(t.app, owner, a)).exceptions.map((row) => [row.reason, row.expiresAt]),
      [['Neuer Grund', null]],
    )
    await assert.rejects(auditExceptions(t.app, other, a), refused('not_found'))
    await assert.rejects(removeAuditException(t.app, other, c, ids[0]!), refused('not_found'))
    await removeAuditException(t.app, owner, a, ids[0]!)
    // Deleting twice leaves the same entry in the trash.
    await removeAuditException(t.app, owner, a, ids[0]!)

    // A foreign organization sees neither the run nor its lists.
    await assert.rejects(auditOverview(t.app, other, a, {}), refused('not_found'))
    await assert.rejects(auditOverview(t.app, other, c, { audit: auditId }), refused('not_found'))
    await assert.rejects(auditPages(t.app, other, c, { audit: auditId }), refused('not_found'))
    assert.equal((await auditRuns(t.app, owner, a, { limit: 1 })).items[0]?.auditId, auditId)
    assert.equal((await auditTrends(t.app, owner, a, {})).points.at(-1)?.auditId, auditId)
    for (const read of [auditComparison, auditComparedPages, auditComparedLinks])
      await assert.rejects(read(t.app, owner, a, { before: auditId }), refused('invalid_request'))
  } finally {
    await worker.close()
  }
})
