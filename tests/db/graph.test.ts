import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import type { PackageId } from '@crawlfoundry/contracts/access'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import {
  getAuditDetails,
  getOperation,
  startAudit,
  createPackage,
  getPackage,
  decidePackage,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

await test('compact link blocks expand to the same graph with exact multiplicity, sanitized labels and a stable referring page', async () => {
  await using t = await setup()
  const { a, editor, reader } = t.fixture
  const worker = await t.worker()
  const input = { mode: 'http', pageLimit: 25 } as const
  try {
    await authorizedHttps(t, t.admin, worker)
    let moved = false
    const source = samples(undefined, ({ path }) => {
      const menu = [
        '<a href="/a" rel="' + (path === '/b' ? 'ugc' : 'nofollow') + '">Alpha <b>News</b></a>',
        '<a href="/a" rel="' + (path === '/b' ? 'nofollow' : 'ugc') + '">Beta</a>',
        '<a href="/a">access_token=private</a>',
        '<a href="/b">Browse</a>',
        '<a href="/gone">Contact</a>',
      ]
      if (path === '/a' || moved) menu.reverse()
      const html =
        '<html lang="en"><title>Home</title><meta name="description" content="Home"><h1>Home</h1><nav>' +
        menu.join('') +
        '</nav><a href="/b"><script>Undisclosed</script>Browse</a><footer><nav><a href="/">Start</a></nav></footer>'
      return Promise.resolve({
        ok: true,
        status: path === '/gone' ? 404 : 200,
        path,
        html: path === '/gone' ? '' : html,
        redirects: 0,
      })
    })
    const run = async (packageId?: PackageId) => {
      const job = await startAudit(t.app, editor, a, randomUUID(), {
        ...input,
        ...(packageId ? { packageId } : {}),
      })
      await processAudit(worker, source, job.operationId)
      const row = await getOperation(t.app, reader, a, job.operationId)
      assert.ok(row.auditId)
      return getAuditDetails(t.app, reader, { workspaceId: a, auditId: row.auditId })
    }
    const first = await run()
    const { auditId } = first.summary
    const errors = first.pages.flatMap((p) => p.findings).filter((f) => f.rule === 'http_error')
    assert.equal(errors.length, 1)
    const issue = errors[0]
    assert.equal(issue?.rule, 'http_error')
    assert.equal(issue.from, '/')
    assert.equal(issue.placement, 'navigation')
    assert.deepEqual(
      first.pages.map((p) => [p.path, p.incoming, p.outgoing]),
      [
        ['/', 3, 7],
        ['/a', 9, 7],
        ['/b', 6, 7],
        ['/gone', 3, 0],
      ],
    )
    const counts = await t.admin.query(
      `SELECT
       (SELECT count(*)::int FROM data.graph WHERE audit_id=$1) AS logical,
       (SELECT count(*)::int FROM data.audit_edge WHERE audit_id=$1) AS stored,
       (SELECT count(*)::int FROM data.edge_template WHERE audit_id=$1) AS refs`,
      [auditId],
    )
    assert.deepEqual(counts.rows, [{ logical: 15, stored: 10, refs: 3 }])
    const links = await t.admin.query(
      'SELECT src,dst,flags,amount,anchor,extra FROM data.graph WHERE audit_id=$1 AND dst=1 ORDER BY src',
      [auditId],
    )
    assert.deepEqual(
      links.rows,
      [0, 1, 2].map((src) => ({
        src,
        dst: 1,
        flags: 0,
        amount: 3,
        anchor: null,
        extra: [
          { flags: 1, anchor: src === 2 ? 'Beta' : 'Alpha News', requested: null },
          { flags: 4, anchor: src === 2 ? 'Alpha News' : 'Beta', requested: null },
        ],
      })),
    )
    assert.equal(
      (await t.admin.query("SELECT FROM data.graph WHERE audit_id=$1 AND placement='footer'", [auditId]))
        .rowCount,
      3,
    )
    const all = await t.admin.query('SELECT anchor,extra FROM data.graph WHERE audit_id=$1', [auditId])
    assert.doesNotMatch(JSON.stringify(all.rows), /private|access_token|undisclosed/i)
    for (const table of ['data.graph', 'data.edge_template', 'data.audit_edge']) {
      await assert.rejects(t.app.read(reader, (tx) => tx.execute(sql.raw('SELECT * FROM ' + table))))
    }
    const { packageId } = await createPackage(t.app, editor, a, {
      auditId,
      urlId: issue.urlId,
      rule: issue.rule,
    })
    const target = { workspaceId: a, packageId }
    await decidePackage(t.app, editor, target, { decision: 'applied' })
    moved = true
    for (let i = 0; i < 3; i++) await run(packageId)
    const result = await getPackage(t.app, reader, target)
    assert.equal(result.state, 'still_present')
    assert.equal(result.after?.state, 'retained')
    assert.equal(result.after.snapshot?.from, '/')
    assert.equal(
      (await t.admin.query('SELECT FROM data.edge_template WHERE audit_id=$1', [auditId])).rowCount,
      0,
    )
    assert.equal(
      (await t.admin.query('SELECT FROM data.graph WHERE audit_id=$1', [auditId])).rowCount,
      0,
    )
    const short = await startAudit(t.app, editor, a, randomUUID(), { ...input, pageLimit: 1 })
    await processAudit(worker, source, short.operationId)
    const partial = await getOperation(t.app, reader, a, short.operationId)
    assert.ok(partial.auditId)
    const limited = await getAuditDetails(t.app, reader, { workspaceId: a, auditId: partial.auditId })
    assert.equal(limited.summary.coverage, 'partial')
    assert.equal(limited.pages[0]?.outgoing, 7)
    assert.equal(limited.pages[0]?.incoming, 1)
  } finally {
    await worker.close()
  }
})

await test('a replacement requires the original source, position and a single matching link after compaction', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await authorizedHttps(t, t.admin, worker)
    let link = '<nav><a href="/gone">Contact office</a></nav>'
    let visible = true
    const source = samples(undefined, ({ path }) => {
      const html =
        '<html lang="en"><title>Home</title><h1>Home</h1><meta name="description" content="Home">' +
        (path === '/'
          ? visible
            ? '<a href="/source">News</a>'
            : '<a href="/other">Other</a>'
          : path === '/source' || path === '/other'
            ? link
            : '')
      return Promise.resolve({
        ok: true,
        status: path === '/gone' ? 404 : 200,
        path,
        html: path === '/gone' ? '' : html,
        redirects: 0,
      })
    })
    const run = async (packageId?: PackageId) => {
      const job = await startAudit(t.app, editor, a, randomUUID(), {
        mode: 'http',
        pageLimit: 25,
        ...(packageId ? { packageId } : {}),
      })
      await processAudit(worker, source, job.operationId)
      const row = await getOperation(t.app, editor, a, job.operationId)
      assert.ok(row.auditId)
      return getAuditDetails(t.app, editor, { workspaceId: a, auditId: row.auditId })
    }
    const first = await run()
    const errors = first.pages.flatMap((p) => p.findings).filter((f) => f.rule === 'http_error')
    assert.equal(errors.length, 1)
    const issue = errors[0]
    assert.equal(issue?.rule, 'http_error')
    const created = await createPackage(t.app, editor, a, {
      auditId: first.summary.auditId,
      urlId: issue.urlId,
      rule: issue.rule,
    })
    const target = { workspaceId: a, packageId: created.packageId }
    await decidePackage(t.app, editor, target, { decision: 'applied' })
    const check = async () => {
      await run(created.packageId)
      return getPackage(t.app, editor, target)
    }
    visible = false
    const replacement = '<nav><a href="/contact">Contact office</a></nav>'
    link = replacement
    for (let i = 0; i < 3; i++) assert.notEqual((await check()).state, 'fixed')
    // The fourth newest run keeps its pages but no single links (audit_retention_tiers.sql).
    const kept = async (table: string) =>
      (await t.admin.query(`SELECT FROM data.${table} WHERE audit_id=$1`, [first.summary.auditId]))
        .rowCount
    assert.ok(((await kept('audit_page')) ?? 0) > 0)
    assert.equal(await kept('audit_edge'), 0)
    assert.equal(await kept('edge_template'), 0)
    visible = true
    for (const example of [
      '<footer><a href="/contact">Contact office</a></footer>',
      '<nav><a href="/contact">Different label</a></nav>',
      '<nav><a href="/new">Contact office</a><a href="/contact">Contact office</a></nav>',
      '<nav><a href="/gone">Still broken</a><a href="/contact">Contact office</a></nav>',
    ]) {
      link = example
      assert.notEqual((await check()).state, 'fixed')
    }
    link = replacement
    const result = await check()
    assert.equal(result.state, 'fixed')
    assert.deepEqual(result.before, created.before)
    assert.equal(result.after?.state, 'retained')
    assert.equal(result.after.snapshot?.fromUrlId, issue.fromUrlId)
    assert.equal(result.after.snapshot?.requested, '/contact')
    assert.equal(result.after.snapshot?.status, 200)
    assert.equal(result.after.snapshot?.excerpt, 'Contact office')
  } finally {
    await worker.close()
  }
})

await test('a direct success cannot hide the broken original redirect, even when its source is a template reference', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  const input = { mode: 'http', pageLimit: 25 } as const
  try {
    await authorizedHttps(t, t.admin, worker)
    let stage = 0
    const source = samples(undefined, ({ path }) => {
      const html =
        '<html lang="en"><title>Home</title><h1>Home</h1><meta name="description" content="Home">' +
        (path === '/'
          ? '<a href="/z">Z</a><a href="/a">A</a>'
          : '<nav><a href="/old">Old</a>' + (stage ? '<a href="/target">New</a>' : '') + '</nav>')
      const final = path === '/old' ? (stage === 1 ? '/different' : '/target') : path
      const status = (final === '/target' && stage === 0) || final === '/different' ? 404 : 200
      return Promise.resolve({
        ok: true,
        status,
        path: final,
        html: status === 404 ? '' : html,
        redirects: path === final ? 0 : 1,
      })
    })
    const run = async (packageId?: PackageId) => {
      const job = await startAudit(t.app, editor, a, randomUUID(), {
        ...input,
        ...(packageId ? { packageId } : {}),
      })
      await processAudit(worker, source, job.operationId)
      const row = await getOperation(t.app, editor, a, job.operationId)
      assert.ok(row.auditId)
      return getAuditDetails(t.app, editor, { workspaceId: a, auditId: row.auditId })
    }
    const first = await run()
    const errors = first.pages.flatMap((p) => p.findings).filter((f) => f.rule === 'http_error')
    assert.equal(errors.length, 1)
    const issue = errors[0]
    assert.equal(issue?.rule, 'http_error')
    assert.equal(issue.from, '/a')
    assert.equal(issue.requested, '/old')
    assert.equal(issue.path, '/target')
    assert.deepEqual((await t.admin.query('SELECT src,exemplar FROM data.edge_template')).rows, [
      { src: 2, exemplar: 1 },
    ])
    const { packageId } = await createPackage(t.app, editor, a, {
      auditId: first.summary.auditId,
      urlId: issue.urlId,
      rule: issue.rule,
    })
    const target = { workspaceId: a, packageId }
    await decidePackage(t.app, editor, target, { decision: 'applied' })
    stage = 1
    await run(packageId)
    assert.equal((await getPackage(t.app, editor, target)).state, 'not_comparable')
    stage = 2
    await run(packageId)
    const result = await getPackage(t.app, editor, target)
    assert.equal(result.state, 'fixed')
    assert.equal(result.after?.state, 'retained')
    assert.equal(result.after.snapshot?.requested, '/old')
    assert.equal(result.after.snapshot?.from, '/a')
  } finally {
    await worker.close()
  }
})
