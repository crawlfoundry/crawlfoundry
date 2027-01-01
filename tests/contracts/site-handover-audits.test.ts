import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AuditDetails, WorkPackage } from '@crawlfoundry/contracts/evidence'
import { WebsiteContext } from '@crawlfoundry/contracts/reader'
import { Issued } from '@crawlfoundry/contracts/settings'
import { policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { account, add, finish, inspect, move, submit } from '../site-transfer.ts'

await test('audits of uploaded pages move without their jobs and only once', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const source = await account(t, 'owner')
  const target = await account(t, 'other')
  const old = await add(source, 'handover.example')
  const author = await featureClient(t, 'owner')
  const earlier = await submit(author, old)
  const first = await finish(worker, author, old, earlier)
  const later = await submit(author, old, '<title>Garten</title>')
  await finish(worker, author, old, later)
  const report = AuditDetails.parse(
    await ok(await author.call('audits/' + first + '/details', undefined, old)),
  )

  const { site, scope } = await move(source, target, old)
  assert.partialDeepStrictEqual(scope, {
    inventory: { audits: 2, pages: 4 },
    stays: ['documents', 'tasks', 'purchased'],
  })
  assert.equal(scope.stays.length, 3)
  for (const table of [
    'data.answer_lab',
    'data.answer_lab_text',
    'data.answer_lab_check',
    'jobs.answer_lab',
    'jobs.answer_lab_part',
  ]) {
    const found = await probe.pg.query(`SELECT FROM ${table} WHERE workspace_id=$1`, [site])
    assert.equal(found.rowCount, 0, table)
  }
  const receiver = await featureClient(t, 'other')
  const current = receiver.data.sites.find((s) => s.workspaceId === site)
  assert.ok(current?.receivedAudits)
  assert.equal(current.receivedAudits.length, 2)
  assert.equal(current.latest?.auditId, current.receivedAudits[0])
  assert.deepEqual(current.operations, [])
  const [, before] = current.receivedAudits
  assert.ok(before && before !== first)
  const read = async (path: string) => ok(await receiver.call(path, undefined, site))
  const details = AuditDetails.parse(await read('audits/' + before + '/details'))
  assert.deepEqual(
    details.pages.map((page) => page.findings.map((finding) => finding.rule)),
    report.pages.map((page) => page.findings.map((finding) => finding.rule)),
  )
  const parts = await Promise.all(
    ['insights?part=overview', 'insights?part=links', 'findings', 'urls'].map((part) =>
      read('audits/' + before + '/' + part),
    ),
  )
  const examined = JSON.stringify([current, details, parts])
  for (const secret of [
    earlier,
    later,
    first,
    old,
    t.fixture.owner.subject,
    t.fixture.org,
    'do_not_copy',
  ])
    assert.ok(!examined.includes(secret))
  const finding = details.pages[0]?.findings.find((f) => f.rule === 'title_missing')
  assert.ok(finding)
  const request = { auditId: before, urlId: finding.urlId, rule: finding.rule }
  WorkPackage.parse(await ok(await receiver.call('work-packages', request, site)))

  // A key of the new organization reads nothing the organization did not measure itself.
  const key = Issued.parse(
    await ok(
      await receiver.call(
        'settings/readers',
        {
          ...{ kind: 'api', requestId: crypto.randomUUID(), client: 'archive-reader' },
          ...{ domain: current.domain, scope: 'audit:read', confirmed: true },
        },
        site,
      ),
    ),
  )
  const headers = { authorization: 'Bearer ' + key.token, 'X-Crawl-Client': key.client }
  const base = t.origin + '/api/v1/workspaces/' + site + '/'
  await expectProblem(await fetch(base + 'audits/' + before, { headers }), 404)
  assert.deepEqual(WebsiteContext.parse(await ok(await fetch(base + 'context', { headers }))).recent, [])

  // The archive keeps the originals. The copies carry no job, trace or device.
  const { rows } = await probe.pg.query(
    `SELECT a.workspace_id=$1 AS here,count(*)::integer AS n,count(a.operation_id)::integer AS jobs,
       array_agg(a.number ORDER BY a.number) AS numbers
     FROM data.audit a WHERE a.workspace_id IN ($1,$2) GROUP BY 1 ORDER BY 1`,
    [site, old],
  )
  assert.deepEqual(rows, [
    { here: false, n: 2, jobs: 2, numbers: [1, 2] },
    { here: true, n: 2, jobs: 0, numbers: [1, 2] },
  ])

  // The next own audit continues the count. Received audits never move a second time.
  await finish(worker, receiver, site, await submit(receiver, site))
  const own = await probe.pg.query(
    'SELECT number,operation_id IS NOT NULL AS job FROM data.audit WHERE workspace_id=$1 ORDER BY number DESC LIMIT 1',
    [site],
  )
  assert.deepEqual(own.rows, [{ number: 3, job: true }])
  const again = await target.check(site)
  assert.equal(again.scope.inventory.audits, 0)
  assert.ok(again.scope.stays.includes('audits'))
})
