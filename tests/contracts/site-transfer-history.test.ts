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
import { account, add, finish, inspect, move, submit } from '../site-transfer.ts'
await test('received HTML findings retain their identity and provenance without exposing old jobs, credentials or purchases', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const source = await account(t, 'owner'),
    target = await account(t, 'other')
  const old = await add(source, 'transfer.example')
  const author = await featureClient(t, 'owner')
  const previousJob = await submit(author, old)
  // An audit in progress stays behind, it never holds the website back.
  const early = await source.check(old)
  assert.deepEqual(early.blockers, [])
  assert.ok(early.scope.stays.includes('audits'))
  const first = await finish(worker, author, old, previousJob)
  const recentJob = await submit(author, old, '<title>Garten</title>')
  await finish(worker, author, old, recentJob)
  const report = AuditDetails.parse(
    await ok(await author.call('audits/' + first + '/details', undefined, old)),
  )
  const sourceHistory = WebsiteContext.parse(await ok(await author.call('context', undefined, old)))
  const run = /^\/o\/studio-nord\/w\/[a-z0-9-]+\/audit\/runs\/(\d+)$/.exec(
    sourceHistory.recent[0]?.view ?? '',
  )
  assert.ok(run, sourceHistory.recent[0]?.view)
  await expectProblem(await source.request({ action: 'create', scope: early.scope }), 409)
  const { site, scope } = await move(source, target, old)
  assert.equal(scope.inventory.audits, 2)
  assert.equal(scope.inventory.pages, 4)

  const receiver = await featureClient(t, 'other')
  const current = receiver.data.sites.find((s) => s.workspaceId === site)
  assert.ok(current)
  const [after, before] = current.receivedAudits ?? []
  assert.ok(after && before)
  assert.equal(current.latest?.auditId, after)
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
  assert.deepEqual(outcome.pages, report.pages)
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
    first,
    old,
    t.fixture.owner.subject,
    t.fixture.org,
    'do_not_copy',
    'internalTrace',
  ])
    assert.ok(!examined.includes(secret))
  await expectProblem(await direct('operations/' + previousJob), 404)
  await expectProblem(await direct(history + '/insights?part=runs&ids=' + before), 404)
  await expectProblem(await author.call(history + '/details', undefined, site), 404)
  // The former owner keeps the originals.
  await ok(await author.call('audits/' + first + '/details', undefined, old))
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
    [old, t.fixture.org],
  )
  assert.equal(jobs.rows[0]?.n, '2')
  const permissions = await probe.pg.query<{ hidden: boolean }>(
    "SELECT NOT has_column_privilege('cf_app','data.audit','operation_id','SELECT') AND NOT has_column_privilege('cf_app','data.audit','internal_trace','SELECT') AS hidden",
  )
  assert.equal(permissions.rows[0]?.hidden, true)
  assert.ok((await target.check(site)).scope.stays.includes('audits'))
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
  const left = async (id: string) => {
    const { scope, blockers } = await source.check(id)
    assert.deepEqual(blockers, [])
    assert.equal(scope.stays.includes('audits'), scope.inventory.audits === 0)
    return scope
  }
  await finish(worker, member, teamSite, await submit(member, teamSite))
  assert.equal((await left(teamSite)).inventory.audits, 0)
  const group = await change({ action: 'addCustomer', name: 'Andere Firma' })
  await finish(worker, owner, site, await submit(owner, site))
  const before = await left(site)
  assert.equal(before.inventory.audits, 1)
  await change({ action: 'assign', workspaceId: site, customerId: group.customerId })
  assert.equal((await left(site)).inventory.audits, 0)
  await expectProblem(await source.request({ action: 'create', scope: before }), 409)
  const report = await finish(worker, owner, unavailable, await submit(owner, unavailable))
  const eligible = await left(unavailable)
  assert.equal(eligible.inventory.audits, 1)
  await probe.pg.query(
    'UPDATE data.audit_page SET facts=facts||\'{"statusChanged":true}\'::jsonb WHERE workspace_id=$1 AND audit_id=$2 AND ordinal=0',
    [unavailable, report],
  )
  const changed = await left(unavailable)
  assert.notEqual(changed.inventory.fingerprint, eligible.inventory.fingerprint)
  await expectProblem(await source.request({ action: 'create', scope: eligible }), 409)
  await probe.pg.query('UPDATE data.audit SET checked_at=1 WHERE workspace_id=$1 AND id=$2', [
    unavailable,
    report,
  ])
  assert.equal((await left(unavailable)).inventory.audits, 0)
  // A website without them still moves, and nothing pretends to be a received audit.
  await move(source, target, unavailable)
  assert.equal((await probe.pg.query('SELECT FROM data.transferred_audit')).rowCount, 0)
})
