import assert from 'node:assert/strict'
import { Timeline } from '@crawlfoundry/contracts/activity'
import { featureClient, ok } from '../features.ts'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client as PgClient } from 'pg'
import { policy } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { Accepted, Operation } from '@crawlfoundry/contracts/audit'
import { AuditDetails, WorkPackage, WorkList } from '@crawlfoundry/contracts/evidence'
import { Problem, type PackageId } from '@crawlfoundry/contracts/access'
import { local } from '../../tools/local.ts'
import { standard } from '../setup.ts'
import { legacy, modern, connect, expectProblem, login, readHeaders } from '../client.ts'

await test('four dated audits expose the same authorized after-image via REST and both read-only MCP protocols', async () => {
  await using env = await local({ worker: false })
  const { a, b, c, apiKey, grant, grantB } = env.fixture
  const { origin } = env
  const worker = await openDatabase({ url: env.urls.worker, role: 'worker', epoch: env.epoch, policy })
  const admin = new PgClient({ connectionString: env.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(async () => {
    await worker.close()
    await admin.end()
  })
  const cookie = await login(env, 'editor')
  const viewer = await login(env, 'reader')
  const headers = { origin, cookie, 'content-type': 'application/json' }
  const site = (id: string) => origin + '/api/v1/workspaces/' + id
  const path = site(a)
  const list = path + '/work-packages'
  const post = (url: string, body: unknown, actor: Record<string, string> = { cookie }) =>
    fetch(url, {
      method: 'POST',
      headers: { origin, ...actor, 'content-type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify(body),
    })
  const json = async (reply: Promise<Response>, status = 200) => {
    const response = await reply
    const raw = await response.text()
    assert.equal(response.status, status, raw.slice(0, 200))
    assert.doesNotMatch(raw, /internalTrace|internal_trace|password|stack|secret|access_revision/i)
    return JSON.parse(raw) as unknown
  }
  const get = (url: string) => json(fetch(url, { headers }))
  const base = Date.now() - 3 * 86400000 - 1000
  const audit = async (day: number, packageId?: PackageId) => {
    const accepted = Accepted.parse(await json(post(path + '/audits', { ...standard, packageId }), 202))
    await processAudit(worker, sampleSource, accepted.operationId, () => base + day * 86400000)
    const result = Operation.parse(await get(origin + accepted.statusPath))
    assert.equal(result.status, 'completed')
    assert.ok(result.auditId)
    const details = path + '/audits/' + result.auditId + '/details'
    return { auditId: result.auditId, details, report: AuditDetails.parse(await get(details)) }
  }
  const first = await audit(0)
  const issue = first.report.pages.flatMap((p) => p.findings).find((row) => row.rule === 'title_missing')
  assert.ok(issue)
  const pick = { auditId: first.auditId, urlId: issue.urlId, rule: issue.rule }
  await expectProblem(await post(list, pick, { cookie: viewer }), 403)
  await expectProblem(await post(list, pick, readHeaders(apiKey)), 403)
  await expectProblem(await post(list, { ...pick, internalTrace: 'secret' }), 400)
  const created = WorkPackage.parse(await json(post(list, pick)))
  const target = { workspaceId: a, packageId: created.packageId }
  const link = list + '/' + created.packageId
  assert.deepEqual(await get(link), created)
  await expectProblem(await fetch(site(b) + '/work-packages/' + created.packageId, { headers }), 404)
  await expectProblem(await fetch(site(c) + '/work-packages', { headers }), 404)
  await expectProblem(await post(link + '/decision', { decision: 'applied' }, readHeaders(apiKey)), 403)
  await expectProblem(
    await post(path + '/sample', { field: 'title', value: 'Title' }, { cookie: viewer }),
    403,
  )
  const waiting = WorkPackage.parse(await json(post(link + '/decision', { decision: 'applied' })))
  assert.equal(waiting.state, 'waiting')
  await audit(1, created.packageId)
  assert.equal(WorkPackage.parse(await get(link)).state, 'still_present')
  await json(post(path + '/sample', { field: 'title', value: 'Vorschau /seite?token=kurz' }))
  await audit(2, created.packageId)
  const redacted = WorkPackage.parse(await get(link))
  assert.equal(redacted.after?.state, 'retained')
  assert.equal(redacted.after.snapshot?.excerpt, null)
  assert.equal(redacted.after.snapshot?.count, 1)
  await json(post(path + '/sample', { field: 'title', value: 'Gartenpflege im Juni' }))
  const fourth = await audit(3, created.packageId)
  const current = WorkPackage.parse(await get(link))
  const tasks = WorkList.parse(await get(list))
  assert.deepEqual(tasks.packages, [current])
  assert.equal(current.state, 'fixed')
  assert.deepEqual(current.before, created.before)
  const owner = await featureClient(env, 'owner')
  const workLog = Timeline.parse(await ok(await owner.timeline({ category: 'work', workspaceId: a })))
  assert.deepEqual(
    workLog.rows.map((row) => [row.kind, row.id, row.workspaceId]),
    [
      ['decision', created.packageId, a],
      ['task', created.packageId, a],
    ],
  )
  assert.ok(workLog.rows[0]?.kind === 'decision' && workLog.rows[0].decision === 'applied')
  const auditLog = Timeline.parse(await ok(await owner.timeline({ category: 'audit', workspaceId: a })))
  assert.equal(auditLog.total, 4)
  assert.equal(
    auditLog.rows.filter((row) => row.kind === 'audit' && row.state === 'completed' && row.recheck)
      .length,
    3,
  )
  assert.doesNotMatch(
    JSON.stringify([workLog, auditLog]),
    /fingerprint|title_missing|proof|observations|internalTrace|resultId|pageLimit/,
  )
  assert.equal(current.after?.state, 'retained')
  assert.equal(current.after.auditId, fourth.auditId)
  assert.equal(current.after.snapshot?.excerpt, 'Gartenpflege im Juni')
  assert.equal(current.after.checkedAt, base + 3 * 86400000)
  assert.deepEqual(await json(fetch(link, { headers: readHeaders(apiKey) })), current)
  // The fourth newest run keeps its pages and findings (audit_retention_tiers.sql).
  assert.equal((await fetch(first.details, { headers })).status, 200)
  for (const version of [legacy, modern] as const) {
    const reader = await connect(env, version)
    const foreign = await connect(env, version, grantB)
    try {
      for (const [name, args, expected] of [
        ['audit_details', { workspaceId: a, auditId: fourth.auditId }, fourth.report],
        ['work_package', target, current],
        ['work_packages', { workspaceId: a }, tasks],
      ] as const) {
        const tool = { name, arguments: args }
        const result = await reader.callTool(tool)
        assert.deepEqual(result.structuredContent, expected)
        assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(expected) }])
        assert.doesNotMatch(
          JSON.stringify(result),
          /internalTrace|internal_trace|token=|password|stack|secret/,
        )
        for (const denied of [
          await foreign.callTool(tool),
          await reader.callTool({ ...tool, arguments: { ...args, workspaceId: b } }),
        ]) {
          assert.equal(denied.isError, true)
          // ADR 0013: the problem body without internals.
          assert.ok(Problem.safeParse(denied.structuredContent).success)
          assert.ok(!JSON.stringify(denied).includes('/garten/'))
        }
        await assert.rejects(
          reader.callTool({ ...tool, arguments: { ...args, internalTrace: 'secret' } }),
        )
      }
      // The fourth newest run is reduced: its page details stay readable.
      const reduced = await reader.callTool({
        name: 'audit_details',
        arguments: { workspaceId: a, auditId: first.auditId },
      })
      assert.notEqual(reduced.isError, true)
    } finally {
      await reader.close()
      await foreign.close()
    }
  }
  // With no further run, time alone must hide expired pages and frozen excerpts.
  await admin.query('UPDATE data.audit SET checked_at=1 WHERE id=$1', [fourth.auditId])
  await admin.query('UPDATE data.evidence SET expires_at=1 WHERE workspace_id=$1', [a])
  await expectProblem(await fetch(fourth.details, { headers }), 410)
  const expired = WorkPackage.parse(await get(link))
  assert.equal(expired.state, 'expired')
  assert.doesNotMatch(JSON.stringify(expired), /garten|Juni/i)
  const readers = await Promise.all([connect(env, legacy), connect(env, modern)])
  try {
    for (const reader of readers) {
      const latest = await reader.callTool({
        name: 'audit_details',
        arguments: { workspaceId: a, auditId: fourth.auditId },
      })
      assert.equal(latest.isError, true)
      assert.deepEqual(
        (await reader.callTool({ name: 'work_package', arguments: target })).structuredContent,
        expired,
      )
    }
    await admin.query('UPDATE app.access_grant SET revoked=true WHERE id=$1', [grant.id])
    for (const reader of readers)
      await assert.rejects(reader.callTool({ name: 'work_package', arguments: target }))
  } finally {
    await Promise.all(readers.map((r) => r.close()))
  }
})
