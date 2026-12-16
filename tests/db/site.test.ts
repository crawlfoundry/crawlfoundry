import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { installation, work } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  startAudit,
  getOperation,
  getAuditDetails,
  createPackage,
  decidePackage,
  getPackage,
  workList,
} from '@crawlfoundry/core'
import { processAudit, prepare } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

await test('only an active owner can connect a local export and erase an entire work package', async () => {
  await using t = await setup()
  const {
    admin,
    urls,
    epoch,
    fixture: { owner, org, foreignOrg, editor, grant, a },
  } = t
  const action = {
    action: 'site',
    email: 'owner@demo.example',
    organization: org,
    origin: 'http://studio.example',
    activate: true,
  } as const
  const call = (cmd: Parameters<typeof maintain>[2]) => maintain(urls.migrate, epoch, cmd)
  await assert.rejects(call(action))
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  for (const change of [
    { email: 'editor@demo.example' },
    { organization: foreignOrg },
    { origin: 'http://garten.example' },
    { origin: 'http://127.0.0.1' },
    { origin: 'https://site.test' },
    { origin: 'http://www.example.org' },
    { origin: 'http://studio.example:3000' },
    { origin: 'http://studio.example/site' },
  ]) {
    await assert.rejects(call({ ...action, ...change }))
  }
  assert.deepEqual(await call({ ...action, activate: false }), { ready: true })
  const [one, two] = await Promise.all([call(action), call(action)])
  assert.deepEqual(one, two)
  assert.ok('workspace' in one)
  const site = WorkspaceId.parse(one.workspace)
  await assert.rejects(call({ ...action, origin: 'http://other.example' }))
  const input = { mode: 'http', pageLimit: 25 } as const
  for (const actor of [editor, grant.identity])
    await assert.rejects(startAudit(t.app, actor, site, randomUUID(), input))
  await assert.rejects(startAudit(t.app, owner, site, randomUUID(), input), { code: 'unavailable' })
  const worker = await t.worker()
  await installation.heartbeat(worker, true, true)
  const { operationId } = await startAudit(t.app, owner, site, randomUUID(), input)
  await assert.rejects(startAudit(t.app, owner, site, randomUUID(), input), { code: 'limit_reached' })
  const source = samples(undefined, ({ path }) =>
    Promise.resolve({
      ok: true,
      status: 200,
      path,
      html: '<html lang="en"><h1>Home</h1>',
      redirects: 0,
    }),
  )
  try {
    await processAudit(worker, source, operationId)
    const { auditId } = await getOperation(t.app, owner, site, operationId)
    assert.ok(auditId)
    const report = await getAuditDetails(t.app, owner, { workspaceId: site, auditId })
    const first = report.pages[0]
    assert.ok(first)
    const { packageId } = await createPackage(t.app, owner, site, {
      auditId,
      urlId: first.urlId,
      rule: 'title_missing',
    })
    const target = { workspaceId: site, packageId }
    const erase = {
      action: 'erase',
      email: action.email,
      organization: org,
      workspace: site,
      package: packageId,
      confirmed: true,
    } as const
    await assert.rejects(call({ ...erase, workspace: a }))
    await assert.rejects(call({ ...erase, organization: foreignOrg }))
    await assert.rejects(call({ ...erase, email: 'editor@demo.example' }))
    await decidePackage(t.app, owner, target, { decision: 'applied' })
    const next = await startAudit(t.app, owner, site, randomUUID(), { ...input, packageId })
    await assert.rejects(call(erase), /pending/)
    const upper = { ...erase, package: packageId.toUpperCase() }
    await assert.rejects(call(upper), /pending/)
    await processAudit(worker, source, next.operationId)
    assert.equal((await getPackage(t.app, owner, target)).state, 'still_present')
    const erased = await call(upper)
    assert.ok('receipt' in erased)
    assert.match(erased.receipt, /^[0-9a-f]{64}$/)
    await assert.rejects(getPackage(t.app, owner, target), { code: 'not_found' })
    assert.equal((await workList(t.app, owner, site)).packages.length, 0)
    assert.equal(
      (await admin.query('SELECT FROM data.evidence WHERE workspace_id=$1', [site])).rowCount,
      0,
    )
    assert.equal(
      (await admin.query("SELECT FROM jobs.operation WHERE input->>'packageId'=$1", [packageId]))
        .rowCount,
      0,
    )
    assert.equal(
      (
        await admin.query("SELECT FROM app.system_event WHERE event='package_erased' AND target=$1", [
          site,
        ])
      ).rowCount,
      1,
    )
    const aborted = await startAudit(t.app, owner, site, randomUUID(), input)
    const lease = await work.claim(worker, aborted.operationId, Date.now())
    assert.ok(lease)
    assert.equal((await prepare(worker, lease, Date.now()))?.action, 'run')
    await admin.query('UPDATE jobs.operation SET lease_until=1 WHERE id=$1', [lease.id])
    assert.ok((await work.due(worker, Date.now())).includes(lease.id))
    let retried = false
    await processAudit(
      worker,
      {
        run: () => {
          retried = true
          return Promise.resolve(null)
        },
        lookup: () => {
          retried = true
          return Promise.resolve(null)
        },
      },
      lease.id,
    )
    assert.equal(retried, false)
    assert.equal((await getOperation(t.app, owner, site, lease.id)).reason, 'interrupted')
    const { rows } = await admin.query(
      "SELECT consumed,reserved FROM billing.counter c JOIN billing.budget b ON b.id=c.budget WHERE b.period='daily' AND b.kind='host'",
    )
    assert.deepEqual(rows, [{ consumed: 3, reserved: 0 }])
    const final = await startAudit(t.app, owner, site, randomUUID(), input)
    await processAudit(worker, source, final.operationId)
    await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [owner.subject])
    await assert.rejects(call(action))
  } finally {
    await worker.close()
  }
})
