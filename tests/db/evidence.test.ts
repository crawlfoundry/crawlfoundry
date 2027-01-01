import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { bind, listScopes, work } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import {
  createPackage,
  getPackage,
  workList,
  decidePackage,
  editSample,
  getAuditDetails,
  getAuditSummary,
  startAudit,
  getOperation,
} from '@crawlfoundry/core'
import { processAudit, type AuditSource } from '@crawlfoundry/core/worker'
import { sampleSource, samples } from '@crawlfoundry/worker/sample'
import type { StartInput } from '@crawlfoundry/contracts/audit'
import { Rule, ruleSeverity } from '@crawlfoundry/contracts/evidence'
import { setup, standard } from '../setup.ts'

const day = 86400000
await test('four daily audits keep the frozen observation after raw details expire and distinguish a manual decision from a fix', async () => {
  await using t = await setup()
  const { a, b, c, owner, reader, editor, other, grant } = t.fixture
  const worker = await t.worker()
  const base = Date.now() - 3 * day - 5000
  const audit = async (
    offset: number,
    input: StartInput = standard,
    source: AuditSource = sampleSource,
  ) => {
    const clock = () => base + day * offset
    const { operationId } = await startAudit(t.app, editor, a, randomUUID(), input, undefined, clock)
    await processAudit(worker, source, operationId, clock)
    const job = await getOperation(t.app, editor, a, operationId)
    assert.equal(job.status, 'completed')
    assert.ok(job.auditId)
    return { workspaceId: a, auditId: job.auditId }
  }
  try {
    const first = await audit(0)
    const initial = await getAuditDetails(t.app, reader, first)
    assert.equal(initial.pages.length, 3)
    assert.equal(initial.pages[0]?.outgoing, 2)
    assert.equal(initial.pages[1]?.incoming, 1)
    const issue = initial.pages.flatMap((p) => p.findings).find((row) => row.rule === 'title_missing')
    assert.ok(issue)
    assert.equal(issue.path, '/garten/')
    assert.equal(issue.count, 0)
    // Exercise every rule against a fully measured page, including rules with no finding here.
    const { rows } = await t.admin.query<{
      rule: Rule
      proof: { rule: Rule; severity: string; count: number }
      foreign_proof: unknown
    }>(
      `SELECT k AS rule,data.page_observation($1,$2,$3,k) AS proof,
         data.page_observation($4,$2,$3,k) AS foreign_proof FROM unnest($5::text[]) k`,
      [a, first.auditId, issue.urlId, b, Rule.options],
    )
    assert.equal(rows.length, Rule.options.length)
    for (const { rule, proof, foreign_proof } of rows) {
      assert.equal(foreign_proof, null)
      assert.equal(proof.rule, rule)
      assert.equal(proof.severity, ruleSeverity(rule), rule)
      assert.ok(Number.isInteger(proof.count), rule)
    }
    const pick = { auditId: first.auditId, urlId: issue.urlId, rule: issue.rule }
    await assert.rejects(createPackage(t.app, reader, a, pick), { code: 'forbidden' })
    await assert.rejects(createPackage(t.app, editor, b, pick), { code: 'not_found' })
    await assert.rejects(createPackage(t.app, other, c, pick), { code: 'not_found' })
    await assert.rejects(createPackage(t.app, editor, a, { ...pick, rule: 'noindex' }), {
      code: 'not_found',
    })
    const [created, ...duplicates] = await Promise.all(
      Array.from({ length: 6 }, () => createPackage(t.app, editor, a, pick)),
    )
    assert.ok(created)
    assert.ok(duplicates.every((row) => row.packageId === created.packageId))
    assert.equal(created.before.state, 'retained')
    assert.equal(created.before.snapshot?.path, issue.path)
    assert.equal(created.before.snapshot?.count, 0)
    assert.equal(created.before.checkedAt, base)
    assert.equal(created.state, 'open')
    const target = { workspaceId: a, packageId: created.packageId }
    const recheck = { ...standard, packageId: created.packageId }
    await assert.rejects(startAudit(t.app, editor, a, randomUUID(), recheck), { code: 'conflict' })
    await assert.rejects(startAudit(t.app, owner, b, randomUUID(), recheck), { code: 'not_found' })
    await assert.rejects(decidePackage(t.app, reader, target, { decision: 'applied' }), {
      code: 'forbidden',
    })
    await assert.rejects(editSample(t.app, reader, a, { field: 'title', value: 'Title' }), {
      code: 'forbidden',
    })
    assert.equal((await decidePackage(t.app, editor, target, { decision: 'applied' })).state, 'waiting')
    await assert.rejects(decidePackage(t.app, editor, target, { decision: 'declined' }), {
      code: 'conflict',
    })
    await audit(1, recheck)
    assert.equal((await getPackage(t.app, editor, target)).state, 'still_present')
    const edit = { field: 'title', value: 'Gartenpflege im Juni' } as const
    const revision = await editSample(t.app, editor, a, edit)
    assert.deepEqual(await editSample(t.app, editor, a, edit), revision)
    const partial = await audit(1.5, { ...recheck, pageLimit: 1 })
    assert.equal((await getAuditSummary(t.app, reader, partial)).coverage, 'partial')
    assert.equal((await getPackage(t.app, editor, target)).state, 'not_comparable')
    await audit(2, recheck)
    assert.equal((await getAuditDetails(t.app, reader, first)).pages.length, 3)
    const fourth = await audit(3, recheck)
    const current = await getPackage(t.app, editor, target)
    assert.equal(current.state, 'fixed')
    assert.deepEqual(current.before, created.before)
    assert.equal(current.after?.state, 'retained')
    assert.equal(current.after.checkedAt, base + 3 * day)
    assert.equal(current.after.auditId, fourth.auditId)
    assert.equal(current.after.snapshot?.count, 1)
    assert.equal(current.after.snapshot?.excerpt, edit.value)
    assert.equal(current.after.snapshot?.urlId, issue.urlId)
    // Rule set 9 on the sample: the missing title is the only finding that the edit removes.
    // Each of the three pages adds viewport_missing and content_short to rule set 6.
    // Rule set 10 adds links_navigation_only: /garten/ is linked only from the
    // navigation and /kontakt/ only from the footer.
    assert.equal((await getAuditSummary(t.app, reader, first)).findingCount, 21)
    assert.equal((await getAuditSummary(t.app, reader, fourth)).findingCount, 20)
    // The fourth newest run keeps pages and findings without single links (audit_retention_tiers.sql).
    assert.equal((await getAuditDetails(t.app, reader, first)).pages.length, 3)
    assert.equal(
      (await t.admin.query('SELECT FROM data.audit_edge WHERE audit_id=$1', [first.auditId])).rowCount,
      0,
    )
    await assert.rejects(getAuditDetails(t.app, other, first), { code: 'not_found' })
    assert.deepEqual(await getPackage(t.app, grant.identity, target), current)
    assert.deepEqual((await workList(t.app, reader, a)).packages, [current])
    await assert.rejects(getPackage(t.app, owner, { ...target, workspaceId: b }), { code: 'not_found' })
    await assert.rejects(getPackage(t.app, other, target), { code: 'not_found' })
    await assert.rejects(getPackage(t.app, grant.identity, { ...target, workspaceId: b }), {
      code: 'not_found',
    })
    await assert.rejects(createPackage(t.app, grant.identity, a, pick), { code: 'forbidden' })
    assert.equal(
      (
        await t.admin.query(
          "SELECT DISTINCT p.audit_id FROM data.audit_page p JOIN data.audit r ON r.id=p.audit_id WHERE r.coverage='complete'",
        )
      ).rowCount,
      4,
    )
    assert.equal((await t.admin.query('SELECT FROM data.evidence WHERE baseline')).rowCount, 1)
    assert.equal((await t.admin.query('SELECT FROM data.evidence WHERE NOT baseline')).rowCount, 4)
    assert.equal((await t.admin.query('SELECT FROM data.url_ref')).rowCount, 3)
    assert.equal(
      (await t.admin.query('SELECT FROM data.audit_edge WHERE audit_id=$1', [first.auditId])).rowCount,
      0,
    )
    await t.app.read(owner, async (tx) => {
      const [scope] = await listScopes(tx, b)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      for (const table of ['data.work_package', 'data.audit_page', 'data.url_ref']) {
        assert.equal((await tx.execute(sql.raw('SELECT workspace_id FROM ' + table))).rowCount, 0)
      }
    })
    await assert.rejects(
      t.app.write(editor, async (tx) => {
        const [scope] = await listScopes(tx, a)
        assert.ok(scope)
        await bind(tx, scope, 'start')
        await tx.execute(sql`UPDATE data.evidence SET snapshot=NULL WHERE workspace_id=${a}`)
      }),
      { code: 'forbidden' },
    )
    await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [editor.subject])
    await assert.rejects(getPackage(t.app, editor, target), { code: 'not_found' })
    await assert.rejects(getPackage(t.app, grant.identity, target), { code: 'unauthorized' })
    await t.admin.query('UPDATE data.evidence SET expires_at=1 WHERE id=$1', [current.after.evidenceId])
    const marker = (await getPackage(t.app, reader, target)).after
    assert.deepEqual(marker, { state: 'expired', expiresAt: 1, evidenceId: current.after.evidenceId })
    await work.cleanup(worker)
    assert.deepEqual((await getPackage(t.app, reader, target)).after, marker)
    await t.admin.query('UPDATE data.evidence SET expires_at=1 WHERE baseline')
    const expired = await getPackage(t.app, reader, target)
    assert.equal(expired.state, 'expired')
    assert.deepEqual(expired.before, {
      state: 'expired',
      expiresAt: 1,
      evidenceId: created.before.evidenceId,
    })
    await assert.rejects(startAudit(t.app, owner, a, randomUUID(), recheck), { code: 'detail_expired' })
    await t.admin.query('UPDATE data.audit SET checked_at=1 WHERE workspace_id=$1', [a])
    await work.cleanup(worker)
    assert.equal(
      (await t.admin.query('SELECT FROM data.audit_page WHERE workspace_id=$1', [a])).rowCount,
      0,
    )
    assert.equal(
      (await t.admin.query('SELECT FROM data.evidence WHERE baseline AND snapshot IS NOT NULL'))
        .rowCount,
      0,
    )
  } finally {
    await worker.close()
  }
})

await test('an HTTP failure is not an HTML diagnosis, partial coverage and changed rules never prove a correction', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await authorizedHttps(t, t.admin, worker)
    await assert.rejects(startAudit(t.app, editor, a, randomUUID(), standard), {
      code: 'invalid_request',
    })
    await assert.rejects(startAudit(t.app, editor, a, randomUUID(), { mode: 'http', pageLimit: 101 }), {
      name: 'ZodError',
    })
    await assert.rejects(editSample(t.app, editor, a, { field: 'title', value: 'Example' }), {
      code: 'forbidden',
    })
    let lost = false
    const source = samples(undefined, ({ path }) =>
      Promise.resolve({
        ok: true,
        status: path === '/' ? 200 : 404,
        path,
        redirects: 0,
        html:
          path === '/'
            ? '<html lang="en"><title>Home</title><meta name="description" content="Home"><h1>Home</h1>' +
              (lost ? '' : '<a href="/news">News</a>')
            : '',
      }),
    )
    const input = { mode: 'http', pageLimit: 10 } as const
    const run = async (cmd: StartInput, provider: AuditSource = source) => {
      const { operationId } = await startAudit(t.app, editor, a, randomUUID(), cmd)
      await processAudit(worker, provider, operationId)
      return await getOperation(t.app, editor, a, operationId)
    }
    const first = await run(input)
    assert.ok(first.auditId)
    const details = await getAuditDetails(t.app, editor, { workspaceId: a, auditId: first.auditId })
    assert.equal(details.summary.source, 'http')
    // The 404 page has only the HTTP finding. The start page reports its link to it.
    assert.equal(details.summary.findingCount, 8)
    assert.deepEqual(
      details.pages[0]?.findings.map((row) => row.rule),
      [
        'canonical_missing',
        'content_short',
        'description_short',
        'link_broken',
        'title_heading_same',
        'title_short',
        'viewport_missing',
      ],
    )
    assert.equal(details.pages[1]?.findings.length, 1)
    const issue = details.pages[1]?.findings[0]
    assert.equal(issue?.rule, 'http_error')
    assert.equal(issue.status, 404)
    assert.equal(issue.from, '/')
    assert.equal(issue.placement, 'content')
    const task = await createPackage(t.app, editor, a, {
      auditId: first.auditId,
      urlId: issue.urlId,
      rule: issue.rule,
    })
    const target = { workspaceId: a, packageId: task.packageId }
    await decidePackage(t.app, editor, target, { decision: 'applied' })
    const retest = { ...input, packageId: task.packageId }
    lost = true
    await run(retest)
    assert.equal((await getPackage(t.app, editor, target)).state, 'not_checked')
    lost = false
    const newer: AuditSource = {
      ...source,
      async run(...args) {
        const value = await source.run(...args)
        if (value && 'details' in value && value.details) value.details.ruleVersion++
        return value
      },
    }
    await run(retest, newer)
    assert.equal((await getPackage(t.app, editor, target)).state, 'not_comparable')
    await t.admin.query(
      "INSERT INTO billing.budget VALUES(gen_random_uuid(),'workspace',$1,'jobs','daily',1)",
      [a],
    )
    const denied = await run(
      input,
      samples(undefined, () => Promise.resolve({ ok: false, reason: 'denied' })),
    )
    assert.equal(denied.status, 'failed')
    assert.equal(denied.reason, 'fetch_denied')
    assert.equal(denied.auditId, null)
    await assert.rejects(startAudit(t.app, editor, a, randomUUID(), input), { code: 'limit_reached' })
  } finally {
    await worker.close()
  }
})

await test('one comparison at a time, no success without evidence, original edge checked across discovery order', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  const input = { mode: 'http', pageLimit: 4 } as const
  try {
    await authorizedHttps(t, t.admin, worker)
    let start = '<a href="/a">A</a><a href="/b">B</a>'
    let second = '<a href="/target">Target</a>'
    let status = 404
    const source = samples(undefined, ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        redirects: 0,
        status: path === '/target' ? status : 200,
        html:
          '<html lang="de"><title>Page</title><meta name="description" content="Home"><h1>Page</h1>' +
          (path === '/' ? start : path === '/target' ? '' : second),
      }),
    )
    const initial = await startAudit(t.app, editor, a, randomUUID(), input)
    await processAudit(worker, source, initial.operationId)
    const { auditId } = await getOperation(t.app, editor, a, initial.operationId)
    assert.ok(auditId)
    const issue = (await getAuditDetails(t.app, editor, { workspaceId: a, auditId })).pages[3]
      ?.findings[0]
    assert.equal(issue?.from, '/a')
    const { packageId } = await createPackage(t.app, editor, a, {
      auditId,
      urlId: issue.urlId,
      rule: issue.rule,
    })
    const target = { workspaceId: a, packageId }
    await decidePackage(t.app, editor, target, { decision: 'applied' })
    const queue = () => startAudit(t.app, editor, a, randomUUID(), { ...input, packageId })
    const attempts = await Promise.allSettled([queue(), queue()])
    const next = attempts.find((row) => row.status === 'fulfilled')
    assert.ok(next)
    const denied = attempts.find((row) => row.status === 'rejected')
    assert.ok(denied)
    assert.match(String(denied.reason), /conflict/)
    start = '<a href="/b">B</a><a href="/a">A</a>'
    status = 200
    await processAudit(worker, source, next.value.operationId)
    const checked = await getPackage(t.app, editor, target)
    assert.equal(checked.state, 'fixed')
    assert.equal(checked.after?.state, 'retained')
    assert.equal(checked.after.snapshot?.from, '/a')
    start += '<a href="/more">More</a>'
    await processAudit(worker, source, (await queue()).operationId)
    assert.equal((await getPackage(t.app, editor, target)).state, 'not_comparable')
    start = '<a href="/a">A</a><a href="/b">B</a>'
    second = '<nav><a href="/target">Target</a></nav>'
    await processAudit(worker, source, (await queue()).operationId)
    assert.equal((await getPackage(t.app, editor, target)).state, 'not_comparable')
    const stale = await queue()
    await t.admin.query('UPDATE data.evidence SET expires_at=1 WHERE baseline')
    let staleAttempt = false
    await processAudit(
      worker,
      samples(undefined, () => {
        staleAttempt = true
        return Promise.resolve({ ok: false, reason: 'denied' })
      }),
      stale.operationId,
    )
    assert.equal(staleAttempt, false)
    assert.equal(
      (await t.admin.query('SELECT FROM jobs.intent WHERE operation_id=$1', [stale.operationId]))
        .rowCount,
      0,
    )
    assert.equal(
      (
        await t.admin.query('SELECT FROM billing.hold WHERE operation_id=$1 AND NOT settled', [
          stale.operationId,
        ])
      ).rowCount,
      0,
    )
    assert.equal((await getOperation(t.app, editor, a, stale.operationId)).status, 'failed')
    assert.equal((await getPackage(t.app, editor, target)).state, 'expired')
  } finally {
    await worker.close()
  }
})

await test('revocation after the first page prevents another HTTP request', async () => {
  await using t = await setup()
  const { a, editor, owner } = t.fixture
  const worker = await t.worker()
  try {
    await authorizedHttps(t, t.admin, worker)
    const calls: string[] = []
    const source = samples(undefined, async ({ path }) => {
      calls.push(path)
      await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [editor.subject])
      return { ok: true, status: 200, path, html: '<a href="/more">Next page</a>', redirects: 0 }
    })
    const { operationId } = await startAudit(t.app, editor, a, randomUUID(), {
      mode: 'http',
      pageLimit: 2,
    })
    await processAudit(worker, source, operationId)
    const job = await getOperation(t.app, owner, a, operationId)
    assert.deepEqual(calls, ['/'])
    assert.equal(job.reason, 'access_changed')
    assert.equal(job.auditId, null)
  } finally {
    await worker.close()
  }
})

await test('JSON-LD evidence counts failed blocks, retains no payload and cannot pass on skipped input', async () => {
  await using t = await setup()
  const { a, editor, reader } = t.fixture
  const worker = await t.worker()
  try {
    await authorizedHttps(t, t.admin, worker)
    const script = (json: string) => '<script type="application/ld+json">' + json + '</script>'
    const broken = script('{"@type": "Product", "name": "private-value",}')
    const unknown = script('"' + 'a'.repeat(140000) + '"')
    const run = async (markup: string, packageId?: StartInput['packageId']) => {
      const adapter = samples(undefined, ({ path }) =>
        Promise.resolve({
          ok: true,
          status: 200,
          path,
          redirects: 0,
          html:
            '<html lang="de"><title>Blumen</title><meta name="description" content="Blumen"><h1>Blumen</h1>' +
            markup,
        }),
      )
      const { operationId } = await startAudit(t.app, editor, a, randomUUID(), {
        mode: 'http',
        pageLimit: 10,
        ...(packageId ? { packageId } : {}),
      })
      await processAudit(worker, adapter, operationId)
      const op = await getOperation(t.app, editor, a, operationId)
      assert.ok(op.auditId)
      return op.auditId
    }
    const auditId = await run(broken + broken + unknown)
    const details = await getAuditDetails(t.app, reader, { workspaceId: a, auditId })
    // Besides the malformed blocks the short sample page has four metadata notices.
    // Rule set 9 adds viewport_missing, links_dead_end and content_short. Notices count as warnings here.
    assert.equal(details.summary.findingCount, 8)
    assert.equal(details.summary.warningCount, 8)
    const issue = details.pages[0]?.findings.find((row) => row.rule === 'jsonld_malformed')
    assert.equal(issue?.rule, 'jsonld_malformed')
    assert.equal(issue.count, 2)
    assert.equal(issue.excerpt, null)
    const pick = { auditId, urlId: issue.urlId, rule: issue.rule }
    await assert.rejects(createPackage(t.app, reader, a, pick), { code: 'forbidden' })
    const { packageId, before } = await createPackage(t.app, editor, a, pick)
    const target = { workspaceId: a, packageId }
    assert.equal(before.state, 'retained')
    assert.equal(before.snapshot?.count, 2)
    assert.doesNotMatch(JSON.stringify(before), /private-value|Product/)
    await decidePackage(t.app, editor, target, { decision: 'applied' })
    await run(unknown, packageId)
    const skipped = await getPackage(t.app, reader, target)
    assert.equal(skipped.state, 'not_checked')
    assert.equal(skipped.after?.state, 'retained')
    assert.equal(skipped.after.snapshot, null)
    await run(broken, packageId)
    const still = await getPackage(t.app, reader, target)
    assert.equal(still.state, 'still_present')
    assert.equal(still.after?.state, 'retained')
    assert.equal(still.after.snapshot?.count, 1)
    await run(script('{"@type":"Product","name":"private-value"}'), packageId)
    const verified = await getPackage(t.app, reader, target)
    assert.equal(verified.state, 'fixed')
    assert.deepEqual(verified.before, before)
    assert.equal(verified.after?.state, 'retained')
    assert.equal(verified.after.snapshot?.count, 0)
    assert.doesNotMatch(JSON.stringify(verified), /private-value|Product/)
  } finally {
    await worker.close()
  }
})
