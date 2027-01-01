import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { listScopes, work } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import {
  auditOverview,
  createPackage,
  decidePackage,
  getAuditDetails,
  getAuditInsights,
  getAuditStats,
  startSiteCrawl,
  getOperation,
  getPackage,
  startAudit,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import type { StartInput } from '@crawlfoundry/contracts/audit'
import { AuditInsightQuery } from '@crawlfoundry/contracts/audit-insights'
import type { Rule } from '@crawlfoundry/contracts/evidence'
import { setup } from '../setup.ts'

type Reply = { html: string; path?: string; redirects?: number }
const page = (title: string, body = '') =>
  '<html lang="de"><title>' +
  title +
  '</title><meta name="description" content="' +
  title +
  ' Beschreibung"><h1>' +
  title +
  ' Überschrift</h1>' +
  body

await test('a relational finding is fixed only when its compared page or requested address was measured again', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await authorizedHttps(t, t.admin, worker)
    let site: Record<string, Reply> = {}
    const source = samples(undefined, ({ path }) => {
      const reply = site[path]
      return Promise.resolve(
        reply
          ? {
              ok: true,
              status: 200,
              path: reply.path ?? path,
              redirects: reply.redirects ?? 0,
              html: reply.html,
            }
          : { ok: true, status: 404, path, redirects: 0, html: '' },
      )
    })
    const input = { mode: 'http', pageLimit: 10 } as const
    const run = async (packageId?: StartInput['packageId']) => {
      const { operationId } = await startAudit(t.app, editor, a, randomUUID(), {
        ...input,
        ...(packageId ? { packageId } : {}),
      })
      await processAudit(worker, source, operationId)
      const job = await getOperation(t.app, editor, a, operationId)
      assert.equal(job.status, 'completed')
      assert.ok(job.auditId)
      return job.auditId
    }
    const open = async (auditId: Awaited<ReturnType<typeof run>>, path: string, rule: Rule) => {
      const details = await getAuditDetails(t.app, editor, { workspaceId: a, auditId })
      const finding = details.pages.find((p) => p.path === path)?.findings.find((f) => f.rule === rule)
      assert.ok(finding, path + ' ' + rule)
      const task = await createPackage(t.app, editor, a, { auditId, urlId: finding.urlId, rule })
      const target = { workspaceId: a, packageId: task.packageId }
      await decidePackage(t.app, editor, target, { decision: 'applied' })
      return { finding, task, target }
    }

    site = {
      '/': { html: page('Start', '<a href="/a">A</a><a href="/b">B</a><a href="/old">Alt</a>') },
      '/a': { html: page('Gleich') },
      '/b': { html: page('Gleich') },
      '/old': { path: '/new', redirects: 2, html: page('Neu') },
    }
    const first = await run()
    const duplicate = await open(first, '/a', 'title_duplicate')
    assert.equal(duplicate.finding.from, '/b')
    assert.ok(duplicate.finding.fromUrlId)
    assert.equal(duplicate.finding.count, 1)
    assert.equal(duplicate.finding.excerpt, 'Gleich')
    assert.ok(duplicate.task.before.state === 'retained')
    assert.equal(duplicate.task.before.snapshot?.from, '/b')
    const chain = await open(first, '/new', 'redirect_chain')
    assert.equal(chain.finding.requested, '/old')
    assert.equal(chain.finding.count, 2)

    // The compared page and the redirecting address are no longer requested.
    site['/'] = { html: page('Start', '<a href="/a">A</a><a href="/new">Neu</a>') }
    site['/new'] = { html: page('Neu') }
    await run(duplicate.task.packageId)
    assert.equal((await getPackage(t.app, editor, duplicate.target)).state, 'not_checked')
    await run(chain.task.packageId)
    assert.equal((await getPackage(t.app, editor, chain.target)).state, 'not_checked')

    // Both were measured again and no longer meet the rule.
    site['/'] = { html: page('Start', '<a href="/a">A</a><a href="/b">B</a><a href="/old">Alt</a>') }
    site['/b'] = { html: page('Anders') }
    site['/old'] = { path: '/new', redirects: 1, html: page('Neu') }
    await run(duplicate.task.packageId)
    const fixed = await getPackage(t.app, editor, duplicate.target)
    assert.equal(fixed.state, 'fixed')
    assert.equal(fixed.after?.state, 'retained')
    await run(chain.task.packageId)
    const shortened = await getPackage(t.app, editor, chain.target)
    assert.equal(shortened.state, 'fixed')
    assert.ok(shortened.after?.state === 'retained')
    assert.equal(shortened.after.snapshot?.requested, '/old')
    assert.equal(shortened.after.snapshot?.count, 1)
  } finally {
    await worker.close()
  }
})

await test('file changes follow the failing paths in both directions and require two checks', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query(
      "UPDATE app.workspace SET offline=true,domain='garten.auditfixture' WHERE id=$1",
      [a],
    )
    await work.markSiteCrawl(worker, true)
    const run = async (second: boolean, assets = true, exclude?: string[]) => {
      const job = await startSiteCrawl(t.app, owner, a, randomUUID(), {
        pageLimit: 5,
        assets,
        ...(exclude && { scope: { exclude } }),
      })
      const source = samples(undefined, ({ path, resource }) => {
        if (resource === 'asset') {
          if (path === '/other.png' || (second && path === '/unknown.png'))
            return Promise.resolve({ ok: false, reason: 'robots' })
          if (path === '/ok.png' || path === '/partial.png') {
            if (second && path === '/partial.png')
              return Promise.resolve({
                ok: true,
                path,
                status: 200,
                redirects: 0,
                asset: true,
                html: '',
              })
            const delivery = second
              ? ({ type: 'image', cache: true, ttfb: 800 } as const)
              : ({ type: 'html', cache: false, ttfb: 801 } as const)
            return Promise.resolve({
              ok: true,
              path,
              status: 200,
              redirects: 0,
              asset: true,
              html: '',
              assetBytes: second ? 1 : 0,
              delivery,
            })
          }
          const status = second ? 301 : 404
          return Promise.resolve({ ok: true, path, status, redirects: 0, asset: true, html: '' })
        }
        if (resource) return Promise.resolve({ ok: false, reason: 'unsupported' })
        const embedded =
          path === '/'
            ? '<a href="/removed">A</a><a href="/unknown">B</a><img src="/move.png">'
            : path === '/removed'
              ? second
                ? ''
                : '<img src="/gone.png">'
              : '<img src="/unknown.png">'
        return Promise.resolve({
          ok: true,
          path,
          status: 200,
          redirects: 0,
          html: page(
            path,
            embedded +
              '<img src="/other.png">' +
              (path === '/unknown' ? '<img src="/partial.png">' : '<img src="/ok.png">'),
          ),
        })
      })
      await processAudit(worker, source, job.operationId)
      const result = await getOperation(t.app, owner, a, job.operationId)
      assert.ok(result.auditId)
      return result.auditId
    }
    const off = await run(false, false)
    const before = await run(false)
    const after = await run(true)
    const { reader, other } = t.fixture
    const target = { workspaceId: a, auditId: before }
    const read = await getAuditDetails(t.app, reader, target)
    assert.ok(read.pages.some((p) => p.findings.some((f) => f.rule === 'asset_type' && f.count === 1)))
    await assert.rejects(getAuditDetails(t.app, other, target), { code: 'not_found' })
    await assert.rejects(
      startSiteCrawl(t.app, reader, a, randomUUID(), { pageLimit: 5, assets: true }),
      { code: 'forbidden' },
    )
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    const compare = await getAuditStats(
      t.app,
      actor,
      { workspaceId: a },
      { part: 'compare', before, after },
    )
    assert.ok(compare.part === 'compare')
    assert.deepEqual(compare.pages?.asset_broken, { new: 0, unchanged: 0, fixed: 2 })
    // A 200 without measurements on /unknown proves none of the four fixes.
    for (const rule of ['asset_empty', 'asset_type', 'asset_cache', 'asset_slow'])
      assert.deepEqual(compare.pages?.[rule], { new: 0, unchanged: 0, fixed: 2 }, rule)
    const changed = await getAuditStats(
      t.app,
      actor,
      { workspaceId: a },
      {
        part: 'changes',
        before,
        after,
        rule: 'asset_broken',
        state: 'fixed',
      },
    )
    assert.ok(changed.part === 'changes')
    assert.deepEqual(
      changed.rows.map((r) => r.path),
      ['/', '/removed'],
    )
    // Two fixes are proven, but the third page is still unknown.
    const overview = await auditOverview(t.app, actor, a, { audit: after, compare: before })
    assert.equal(overview.compared?.auditId, before)
    assert.ok(!overview.better.some((row) => row.rule === 'asset_broken'))
    const skipped = await getAuditStats(
      t.app,
      actor,
      { workspaceId: a },
      { part: 'compare', before: off, after: before },
    )
    assert.ok(skipped.part === 'compare')
    assert.equal(skipped.before.stats?.assets, undefined)
    assert.equal(skipped.pages?.asset_broken, undefined)
    const narrowed = await run(true, true, ['/move.png'])
    const filtered = await getAuditStats(
      t.app,
      actor,
      { workspaceId: a },
      { part: 'changes', before, after: narrowed, rule: 'asset_broken', state: 'fixed' },
    )
    assert.ok(filtered.part === 'changes')
    assert.deepEqual(
      filtered.rows.map((r) => r.path),
      ['/removed'],
    )
    const restricted = await t.admin.query("SELECT data.asset_count('asset_broken',$1::jsonb) AS n", [
      {
        relations: {
          assets: [401, 403, 429, 503, 404].map((httpStatus) => ({
            path: '/' + httpStatus,
            httpStatus,
          })),
        },
      },
    ])
    assert.deepEqual(restricted.rows, [{ n: 1 }])
  } finally {
    await worker.close()
  }
})

await test('the URL inventory keeps explicit unknown image sizes and pages with only asset proofs', async () => {
  await using t = await setup()
  const { a, editor, reader } = t.fixture
  const worker = await t.worker()
  try {
    await authorizedHttps(t, t.admin, worker)
    const site: Record<string, string> = {
      '/': page(
        'Start',
        '<img src="/logo.png" alt="Logo"><img src="/hero.png" width="640" loading="lazy">' +
          '<script src="/app.js"></script><a href="/script">Skript</a>',
      ),
      '/script': page('Skript', '<script src="/app.js"></script>'),
    }
    const source = samples(undefined, ({ path }) => {
      const html = site[path]
      return Promise.resolve(
        html
          ? { ok: true, status: 200, path, redirects: 0, html }
          : { ok: true, status: 404, path, redirects: 0, html: '' },
      )
    })
    const { operationId } = await startAudit(t.app, editor, a, randomUUID(), {
      mode: 'http',
      pageLimit: 10,
    })
    await processAudit(worker, source, operationId)
    const { auditId } = await getOperation(t.app, editor, a, operationId)
    assert.ok(auditId)
    const [scope] = await t.app.read(reader, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...reader, expectedAccess: scope.stamp }
    const target = { workspaceId: a, auditId }
    const inventory = await getAuditInsights(
      t.app,
      actor,
      target,
      AuditInsightQuery.parse({ part: 'inventory', order: 'path' }),
    )
    assert.ok(inventory.part === 'inventory')
    const home = inventory.rows.find((row) => row.path === '/')
    const script = inventory.rows.find((row) => row.path === '/script')
    assert.ok(home && script)
    const app = { kind: 'script', path: '/app.js' }
    assert.deepEqual(home.facts?.relations, {
      assets: [
        { kind: 'image', path: '/logo.png', alt: 'present', width: null, height: null, lazy: false },
        { kind: 'image', path: '/hero.png', alt: 'missing', width: 640, height: null, lazy: true },
        app,
      ],
    })
    assert.deepEqual(script.facts?.relations, { assets: [app] })
    const single = await getAuditInsights(
      t.app,
      actor,
      target,
      AuditInsightQuery.parse({ part: 'page', focus: script.urlId }),
    )
    assert.ok(single.part === 'page')
    assert.deepEqual(single.page.facts?.relations, { assets: [app] })

    // Earlier rows have no status, null stays unknown and only plain integers 200..599 are kept.
    const image = {
      kind: 'image',
      path: '/logo.png',
      alt: 'present',
      width: null,
      height: null,
      lazy: false,
    }
    const delivery = { type: 'script', cache: false, ttfb: 801 }
    const stored = [
      [app, { kind: 'style', path: '/site.css', httpStatus: null }, { ...image, httpStatus: 404 }],
      [
        {
          kind: 'script',
          path: '/ok.js',
          httpStatus: 200,
          bytes: 1000001,
          private: 'hidden',
          delivery: { ...delivery, private: 'hidden' },
        },
        { kind: 'style', path: '/last.css', httpStatus: 599, bytes: 1000001, delivery },
        { kind: 'script', path: '/low.js', httpStatus: 199 },
        { kind: 'script', path: '/high.js', httpStatus: 600 },
      ],
      [
        { kind: 'style', path: '/text.css', httpStatus: '404' },
        { kind: 'script', path: '/part.js', httpStatus: 404.5 },
        { kind: 'script', path: '/flag.js', httpStatus: true },
      ],
    ].map((assets) => JSON.stringify({ assets }))
    const { rows } = await t.admin.query(
      'SELECT data.relation_proofs($1::jsonb) AS a, data.relation_proofs($2::jsonb) AS b, ' +
        'data.relation_proofs($3::jsonb) AS c',
      stored,
    )
    assert.deepEqual(rows, [
      {
        a: {
          assets: [
            app,
            { kind: 'style', path: '/site.css', httpStatus: null },
            { ...image, httpStatus: 404 },
          ],
        },
        b: {
          assets: [
            { kind: 'script', path: '/ok.js', httpStatus: 200, bytes: 1000001, delivery },
            { kind: 'style', path: '/last.css', httpStatus: 599 },
            { kind: 'script', path: '/low.js' },
            { kind: 'script', path: '/high.js' },
          ],
        },
        c: {
          assets: [
            { kind: 'style', path: '/text.css' },
            { kind: 'script', path: '/part.js' },
            { kind: 'script', path: '/flag.js' },
          ],
        },
      },
    ])
  } finally {
    await worker.close()
  }
})
