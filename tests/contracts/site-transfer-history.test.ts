import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ActionList, AuditDetails, WorkPackage, WorkTeam } from '@crawlfoundry/contracts/evidence'
import { OrganizationResult } from '@crawlfoundry/contracts/organization'
import { Comparison, WebsiteContext } from '@crawlfoundry/contracts/reader'
import { Issued } from '@crawlfoundry/contracts/settings'
import { policy } from '@crawlfoundry/core'
import { bind, listScopes, openDatabase } from '@crawlfoundry/database'
import { sql } from 'drizzle-orm'
import { local } from '../../tools/local.ts'
import { connect, expectProblem, modern } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { account, confirmed, inspect, add, submit, finish } from '../site-transfer.ts'
await test('received HTML findings retain their identity and provenance without exposing old jobs, credentials or purchases', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const source = await account(t, 'owner'),
    target = await account(t, 'other')
  const site = await add(source, 'transfer.example')
  const author = await featureClient(t, 'owner')
  const ticket = await target.issue()
  const previousJob = await submit(author, site)
  const pending = await source.preview(ticket.code, site)
  assert.ok(pending.blockers.includes('jobs'))
  assert.ok(pending.blockers.includes('audits'))
  const before = await finish(worker, author, site, previousJob)
  const recentJob = await submit(author, site, '<title>Garten</title>')
  const after = await finish(worker, author, site, recentJob)
  const report = AuditDetails.parse(
    await ok(await author.call('audits/' + before + '/details', undefined, site)),
  )
  const sourceHistory = WebsiteContext.parse(await ok(await author.call('context', undefined, site)))
  const run = /^\/o\/studio-nord\/w\/[a-z0-9-]+\/audit\/runs\/(\d+)$/.exec(
    sourceHistory.recent[0]?.view ?? '',
  )
  assert.ok(run, sourceHistory.recent[0]?.view)
  const preview = await source.preview(ticket.code, site)
  assert.deepEqual(preview.blockers, [])
  assert.equal(preview.inventory.audits, 2)
  assert.equal(preview.inventory.pages, 4)
  const proposed = confirmed(preview, ticket.code)
  await expectProblem(await source.request({ ...proposed, approved: [] }), 409)
  await source.act(proposed)
  const incoming = (await target.list()).transfers[0]
  assert.ok(incoming)
  const acceptance = confirmed(incoming)
  await expectProblem(await target.request({ ...acceptance, approved: [] }), 409)
  await target.act(acceptance)

  const receiver = await featureClient(t, 'other')
  const current = receiver.data.sites.find((s) => s.workspaceId === site)
  assert.ok(current)
  assert.equal(current.latest?.auditId, after)
  assert.deepEqual(current.receivedAudits, [after, before])
  assert.deepEqual(current.operations, [])
  const direct = (path: string) => receiver.call(path, undefined, site)
  const read = async (path: string) => ok(await direct(path))
  const context = WebsiteContext.parse(await read('context'))
  assert.equal(context.recent.length, 2)
  // The run keeps its number and now lives under the receiving organization.
  assert.match(
    context.recent[0]?.view ?? '',
    new RegExp('^/o/atelier-west/w/[a-z0-9-]+/audit/runs/' + run[1] + '$'),
  )
  const history = 'audits/' + before
  const outcome = AuditDetails.parse(await read(history + '/details'))
  assert.deepEqual(outcome, report)
  const overview = await read(history + '/insights?part=overview')
  const links = await read(history + '/insights?part=links')
  const findings = await read(history + '/findings')
  const urls = await read(history + '/urls')
  // One page holds every change. The order follows random url ids, so a default page
  // of ten may end before a given finding.
  const compared = Comparison.parse(await read(history + '/compare/' + after + '?limit=20'))
  assert.equal(compared.changes.length, compared.total)
  assert.ok(compared.changes.some((c) => c.before?.rule === 'title_missing' && c.state === 'fixed'))
  const examined = JSON.stringify([current, context, outcome, overview, links, findings, urls, compared])
  for (const secret of [
    previousJob,
    recentJob,
    t.fixture.owner.subject,
    t.fixture.org,
    'do_not_copy',
    'internalTrace',
  ])
    assert.ok(!examined.includes(secret))
  await expectProblem(await direct('operations/' + previousJob), 404)
  await expectProblem(await direct(history + '/insights?part=runs&ids=' + before), 404)
  await expectProblem(await author.call(history + '/details', undefined, site), 404)
  const issue = async (kind: 'api' | 'mcp') =>
    Issued.parse(
      await ok(
        await receiver.call(
          'settings/readers',
          {
            kind,
            requestId: crypto.randomUUID(),
            client: 'archive-reader',
            domain: current.domain,
            scope: 'audit:read',
            confirmed: true,
          },
          site,
        ),
      ),
    )
  const key = await issue('api')
  const headers = { authorization: 'Bearer ' + key.token, 'X-Crawl-Client': key.client }
  const base = t.origin + '/api/v1/workspaces/' + site + '/'
  await expectProblem(await fetch(base + history, { headers }), 404)
  const delegated = WebsiteContext.parse(await ok(await fetch(base + 'context', { headers })))
  assert.deepEqual(delegated.recent, [])
  const receipt = await probe.pg.query<{ n: string }>(
    'SELECT count(*) n FROM data.transferred_audit WHERE workspace_id=$1 AND organization_id=$2',
    [site, t.fixture.foreignOrg],
  )
  assert.equal(receipt.rows[0]?.n, '2')
  const jobs = await probe.pg.query<{ n: string }>(
    'SELECT count(*) n FROM jobs.operation WHERE workspace_id=$1 AND organization_id=$2',
    [site, t.fixture.org],
  )
  assert.equal(jobs.rows[0]?.n, '2')
  const permissions = await probe.pg.query<{ hidden: boolean }>(
    "SELECT NOT has_column_privilege('cf_app','data.audit','operation_id','SELECT') AND NOT has_column_privilege('cf_app','data.audit','internal_trace','SELECT') AS hidden",
  )
  assert.equal(permissions.rows[0]?.hidden, true)
  const reversal = await source.issue()
  assert.ok((await target.preview(reversal.code, site)).blockers.includes('audits'))
  const finding = report.pages[0]?.findings.find((f) => f.rule === 'title_missing')
  assert.ok(finding)
  const request = { auditId: before, urlId: finding.urlId, rule: finding.rule }
  const task = WorkPackage.parse(await ok(await receiver.call('work-packages', request, site)))
  assert.ok(task.packageId)
  const path = 'work-packages/' + task.packageId
  assert.deepEqual(WorkPackage.parse(await read(path)).before, task.before)
  const member = WorkTeam.parse(await read('work-team')).members[0]?.id
  assert.ok(member)
  await ok(
    await receiver.call(path + '/decision', { action: 'assign', member, revision: task.revision }, site),
  )
  await expectProblem(await fetch(base + path, { headers }), 404)
  assert.deepEqual(
    ActionList.parse(await ok(await fetch(base + 'work-packages', { headers }))).packages,
    [],
  )
  const grant = await issue('mcp')
  const mcp = await connect(t, modern, { token: grant.token, identity: { client: grant.client } })
  try {
    for (const [name, args] of [
      ['work_package', { workspaceId: site, packageId: task.packageId }],
      ['audit_findings', { workspaceId: site, auditId: before }],
    ] as const) {
      const result = await mcp.callTool({ name, arguments: args })
      assert.equal(result.isError, true)
      assert.doesNotMatch(JSON.stringify(result), /title_missing|transfer\.example|internalTrace/)
    }
  } finally {
    await mcp.close()
  }

  const client = OrganizationResult.parse(
    await ok(
      await (
        await target.current()
      ).request({ action: 'addCustomer', name: 'Andere Gruppe' }, '/change'),
    ),
  )
  await ok(
    await (
      await target.current()
    ).request({ action: 'assign', workspaceId: site, customerId: client.customerId }, '/change'),
  )
  const reassigned = await featureClient(t, 'other')
  assert.equal(reassigned.data.sites.find((s) => s.workspaceId === site)?.latest, null)
  assert.equal(reassigned.data.sites.find((s) => s.workspaceId === site)?.receivedAudits, undefined)
  await expectProblem(await reassigned.call(history + '/details', undefined, site), 404)
  await expectProblem(await reassigned.call(history + '/insights?part=overview', undefined, site), 404)
  await expectProblem(await reassigned.call('work-packages', request, site), 404)
  await expectProblem(await reassigned.call(path, undefined, site), 404)
  assert.deepEqual(
    ActionList.parse(await ok(await reassigned.call('work-packages', undefined, site))).packages,
    [],
  )
  await expectProblem(await reassigned.call(path + '/decision', { decision: 'applied' }, site), 404)
  await t.db.read(t.fixture.other, async (tx) => {
    const [scope] = await listScopes(tx, site)
    assert.ok(scope)
    await bind(tx, scope, 'read')
    const result = await tx.execute(sql`
      SELECT cardinality(data.received_audits(${site})) AS ids,
        EXISTS(SELECT FROM data.read_proofs(${site},${task.packageId})) AS proofs,
        EXISTS(SELECT FROM data.work_context(${site},${task.packageId})) AS assigned,
        EXISTS(SELECT FROM data.findings(${site},${before})) AS findings,
        has_function_privilege('data.project_proofs(uuid,uuid)','EXECUTE') AS private
    `)
    assert.deepEqual(result.rows, [
      { ids: 0, proofs: false, assigned: false, findings: false, private: false },
    ])
  })
  await probe.pg.query('UPDATE data.evidence SET expires_at=1 WHERE workspace_id=$1', [site])
  await probe.pg.query('SELECT data.compact($1)', [site])
  const expired = await probe.pg.query(
    `SELECT p.received_audit_id, e.audit_id, e.snapshot
      FROM data.work_package p JOIN data.evidence e ON e.workspace_id=p.workspace_id AND e.package_id=p.id
      WHERE p.workspace_id=$1 AND p.id=$2 AND e.baseline`,
    [site, task.packageId],
  )
  assert.deepEqual(expired.rows, [{ received_audit_id: before, audit_id: null, snapshot: null }])
  await expectProblem(await reassigned.call(path, undefined, site), 404)
})

await test('another author, an earlier customer or unavailable pages prevent static history approval', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const source = await account(t, 'owner'),
    target = await account(t, 'other')
  const site = await add(source, 'previous-customer.example')
  const teamSite = await add(source, 'team-member.example')
  const unavailable = await add(source, 'unavailable.example')
  const owner = await featureClient(t, 'owner')
  const change = async (command: unknown) =>
    OrganizationResult.parse(await ok(await (await source.current()).request(command, '/change')))
  await change({
    action: 'permissions',
    userId: t.fixture.editor.subject,
    permission: { role: 'member', scope: 'site', level: 'edit', targets: [teamSite], billing: false },
  })
  const member = await featureClient(t, 'editor')
  const ticket = await target.issue()
  await finish(worker, member, teamSite, await submit(member, teamSite))
  assert.deepEqual((await source.preview(ticket.code, teamSite)).blockers, ['audits'])
  const group = await change({ action: 'addCustomer', name: 'Andere Firma' })
  await finish(worker, owner, site, await submit(owner, site))
  const before = await source.preview(ticket.code, site)
  assert.deepEqual(before.blockers, [])
  await change({ action: 'assign', workspaceId: site, customerId: group.customerId })
  assert.deepEqual((await source.preview(ticket.code, site)).blockers, ['audits'])
  await expectProblem(await source.request(confirmed(before, ticket.code)), 409)
  const report = await finish(worker, owner, unavailable, await submit(owner, unavailable))
  const eligible = await source.preview(ticket.code, unavailable)
  assert.deepEqual(eligible.blockers, [])
  await probe.pg.query(
    'UPDATE data.audit_page SET facts=facts||\'{"statusChanged":true}\'::jsonb WHERE workspace_id=$1 AND audit_id=$2 AND ordinal=0',
    [unavailable, report],
  )
  const changed = await source.preview(ticket.code, unavailable)
  assert.deepEqual(changed.blockers, [])
  assert.notEqual(changed.inventory.fingerprint, eligible.inventory.fingerprint)
  await expectProblem(await source.request(confirmed(eligible, ticket.code)), 409)
  await probe.pg.query('UPDATE data.audit SET checked_at=1 WHERE workspace_id=$1 AND id=$2', [
    unavailable,
    report,
  ])
  assert.deepEqual((await source.preview(ticket.code, unavailable)).blockers, ['audits'])
  assert.deepEqual((await target.list()).transfers, [])
  assert.equal((await probe.pg.query('SELECT FROM data.transferred_audit')).rowCount, 0)
})
