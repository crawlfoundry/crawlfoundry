import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  getAuditInsights,
  getAuditStats,
  getAuditSummary,
  getOperation,
  siteCrawlStatus,
  startSiteCrawl,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import type { RenderInput, Renderer } from '@crawlfoundry/contracts/render'
import { listScopes, work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'
import { withAuditStartSession } from './audit-start-session.ts'

// Synthetic pages and a fake renderer only. No adapter opens a connection.
const garden = 'garten.auditfixture'
const body = (n: number) => '<p>' + 'Rasen und Beete brauchen Pflege. '.repeat(n) + '</p>'
const html = (path: string) =>
  path === '/'
    ? '<html lang="de"><title>Garten</title><main><h1>Garten</h1>' +
      body(30) +
      '<a href="/app">App</a><a href="/tipps/1">1</a><a href="/tipps/2">2</a></main></html>'
    : path === '/app'
      ? '<html lang="de"><title>App</title><body><div id="root"></div><script src="/app.js"></script></body></html>'
      : '<html lang="de"><title>Tipp</title><main><h1>Tipp</h1>' + body(25) + '</main></html>'
const site: FetchPage = ({ path, resource }) =>
  Promise.resolve(
    resource === 'script'
      ? { ok: true, path, status: 200, redirects: 0, html: 'render()' }
      : { ok: true, path, status: 200, redirects: 0, html: html(path) },
  )
function renderer() {
  const calls: string[] = []
  const value: Renderer = {
    ready: () => Promise.resolve(true),
    render: (input: RenderInput) => {
      calls.push(input.path)
      return Promise.resolve({
        ok: true,
        settled: 'quiet',
        diagnostics: {
          responseMs: 1,
          renderMs: 2,
          console: [],
          errors: input.path === '/app' ? ['Script error'] : [],
          requests: [],
          counts: { console: 0, errors: Number(input.path === '/app'), requests: 0 },
        },
        html:
          input.path === '/app'
            ? input.html.replace(
                '<div id="root"></div>',
                '<div id="root"><h1>App</h1>' +
                  body(40) +
                  '<a href="/a1">1</a><a href="/a2">2</a><a href="/a3">3</a></div>',
              )
            : input.html,
      })
    },
  }
  return { value, calls }
}

await test('a site crawl stores raw against rendered differences and one render summary per run', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const worker = await t.worker()
  const previous = process.env.CF_RENDER_ENABLED
  process.env.CF_RENDER_ENABLED = '1'
  try {
    await t.admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [a, garden])
    await work.markSiteCrawl(worker, true)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const actor = { ...owner, expectedAccess: scope.stamp }
    assert.equal((await siteCrawlStatus(t.app, owner, a)).rendering, true)

    const run = async (rendering: 'auto' | 'all' | 'off') => {
      const { operationId } = await startSiteCrawl(t.app, owner, a, randomUUID(), {
        pageLimit: 10,
        rendering,
      })
      const r = renderer()
      await processAudit(worker, samples(undefined, site, r.value), operationId)
      const operation = await getOperation(t.app, actor, a, operationId)
      const summary = operation.auditId
        ? await getAuditSummary(t.app, actor, { workspaceId: a, auditId: operation.auditId })
        : undefined
      return { operationId, operation, result: summary, calls: r.calls }
    }
    const all = await run('all')
    assert.equal(all.operation.status, 'completed')
    const summary = all.result?.render
    assert.ok(summary, JSON.stringify(all.operation))
    assert.equal(summary.mode, 'all')
    assert.equal(summary.state, 'complete')
    assert.equal(summary.rendered, summary.pages)
    assert.equal(all.calls.length, summary.pages)
    const auditId = all.result?.auditId
    assert.ok(auditId)
    const rows = (
      await t.admin.query<{ path: string; render: Record<string, unknown> | null; rules: string[] }>(
        `SELECT u.path,p.facts->'render' AS render,
         p.issues AS rules
         FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id
         WHERE p.audit_id=$1 ORDER BY p.ordinal`,
        [auditId],
      )
    ).rows
    const app = rows.find((row) => row.path === '/app')
    assert.ok(app?.render)
    assert.ok(app.rules.includes('rendered_content_delta'), app.rules.join(','))
    assert.ok(app.rules.includes('rendered_links_delta'))
    assert.ok(app.rules.includes('render_script_error'))
    // An equal page stores why it was rendered, its time and its element counts, nothing more.
    const tip = rows.find((row) => row.path === '/tipps/1')
    assert.deepEqual(Object.keys(tip?.render ?? {}).toSorted(), ['elements', 'ms', 'rawElements', 'why'])
    // The page detail carries the differences, lists stay without them.
    const appUrl = (
      await t.admin.query<{ id: string }>(
        'SELECT id FROM data.url_ref WHERE workspace_id=$1 AND path=$2',
        [a, '/app'],
      )
    ).rows[0]?.id
    assert.ok(appUrl)
    const detail = await getAuditInsights(
      t.app,
      actor,
      { workspaceId: a, auditId },
      { part: 'page', focus: appUrl as never },
    )
    assert.ok(detail.part === 'page')
    assert.ok(detail.page.facts?.render?.words)
    const window = await getAuditInsights(
      t.app,
      actor,
      { workspaceId: a, auditId },
      { part: 'inventory' },
    )
    assert.ok(window.part === 'inventory')
    assert.ok(window.rows.every((row) => row.facts?.render === undefined))
    // A forged or second summary is refused.
    await assert.rejects(
      t.admin.query(`SET ROLE cf_worker; SELECT data.store_render($1,'{}'::jsonb)`, [all.operationId]),
    )
    await t.admin.query('RESET ROLE')

    const auto = await run('auto')
    assert.equal(auto.result?.render?.mode, 'auto')
    // The template that needs JavaScript names one of its pages.
    assert.equal(auto.result.render.list.find((g) => g.decision === 'render')?.example, '/app')
    // The app shell renders at once, the equal tips after their samples keep HTML.
    assert.ok(auto.calls.includes('/app'))

    const off = await run('off')
    assert.equal(off.operation.status, 'completed')
    assert.equal(off.result?.render, undefined)
    assert.deepEqual(off.calls, [])
    assert.ok(off.result)
    const pair = { before: auditId, after: off.result.auditId }
    const compare = await getAuditStats(t.app, actor, { workspaceId: a }, { part: 'compare', ...pair })
    assert.ok(compare.part === 'compare')
    assert.equal(compare.before.coverage, 'complete')
    assert.equal(compare.after.coverage, 'complete')
    assert.equal(compare.before.stats?.rules.render_script_error, 1)
    assert.equal(compare.pages?.render_script_error?.fixed, 0)
    assert.equal(compare.pages?.render_script_error?.sampledOut, 1)
    const fixed = await getAuditStats(
      t.app,
      actor,
      { workspaceId: a },
      {
        part: 'changes',
        ...pair,
        rule: 'render_script_error',
        state: 'fixed',
      },
    )
    assert.ok(fixed.part === 'changes')
    assert.equal(fixed.total, 0)
    assert.deepEqual(fixed.rows, [])
    const input = (
      await t.admin.query<{ input: Record<string, unknown> }>(
        'SELECT input FROM jobs.operation WHERE id=$1',
        [off.operationId],
      )
    ).rows[0]?.input
    assert.equal(input?.rendering, 'off')
  } finally {
    if (previous === undefined) delete process.env.CF_RENDER_ENABLED
    else process.env.CF_RENDER_ENABLED = previous
    await worker.close()
  }
})

await test('the database refuses a rendering choice outside a confirmed site crawl', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  await withAuditStartSession(t, async (app, stamp) => {
    const insert = (input: unknown) =>
      app.query(
        `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
           result_id,price,price_version,access_revision)
         SELECT gen_random_uuid(),w.organization_id,w.id,w.customer_id,$2,$4::jsonb,0,'queued',
           gen_random_uuid(),0,1,$3 FROM app.workspace w WHERE w.id=$1`,
        [a, owner.subject, stamp, JSON.stringify(input)],
      )
    await app.query('SAVEPOINT plain')
    assert.equal((await insert({ mode: 'sample', pageLimit: 5 })).rowCount, 1)
    await app.query('ROLLBACK TO SAVEPOINT plain')
    // A session without a confirmed public crawl cannot choose rendering.
    for (const input of [
      { mode: 'http', pageLimit: 5, rendering: 'all' },
      { mode: 'http', pageLimit: 5, rendering: 'off' },
      { mode: 'http', pageLimit: 5, rendering: 'auto' },
    ]) {
      await app.query('SAVEPOINT forged')
      await assert.rejects(insert(input), /insufficient_privilege|permission|violat/)
      await app.query('ROLLBACK TO SAVEPOINT forged')
    }
  })
  // Without a renderer the choice 'all' is refused before any job exists.
  delete process.env.CF_RENDER_ENABLED
  await assert.rejects(startSiteCrawl(t.app, owner, b, randomUUID(), { pageLimit: 5, rendering: 'all' }))
})
