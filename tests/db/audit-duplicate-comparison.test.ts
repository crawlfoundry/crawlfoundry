import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditStatsQuery } from '@crawlfoundry/contracts/audit-stats'
import { getAuditStats, getOperation, importSite, registerSite } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

async function titleChanges(partner?: string) {
  await using t = await setup()
  const { owner, org, a } = t.fixture
  const { workspaceId } = await registerSite(t.app, owner, a, {
    domain: 'garten.test',
    organizationId: org,
    confirmed: true,
  })
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const title = 'Gartenratgeber'
  const noFetch = () => assert.fail('Ein Import braucht keinen Abruf')
  async function run(second?: string) {
    const files = [{ path: '/', html: `<html lang="de"><title>${title}</title>` }]
    if (second) files.push({ path: '/b/', html: `<html lang="de"><title>${second}</title>` })
    const { operationId } = await importSite(t.app, owner, workspaceId, randomUUID(), {
      mode: 'export',
      pageLimit: 2,
      files,
      ...(!second && { subset: true as const }),
    })
    await processAudit(worker, { run: noFetch, lookup: noFetch }, operationId)
    const job = await getOperation(t.app, owner, workspaceId, operationId)
    assert.equal(job.status, 'completed')
    assert.ok(job.auditId)
    return job.auditId
  }
  const before = await run(title)
  const middle = await run(partner)
  const after = await run(title)
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, workspaceId))
  assert.ok(scope)
  const actor = { ...owner, expectedAccess: scope.stamp }
  async function compare(first: string, last: string) {
    const result = await getAuditStats(
      t.app,
      actor,
      { workspaceId },
      AuditStatsQuery.parse({ part: 'compare', before: first, after: last }),
    )
    assert.ok(result.part === 'compare' && result.pages)
    return result
  }
  const left = await compare(before, middle)
  const right = await compare(middle, after)
  assert.equal(left.before.stats?.rules.title_duplicate, 2)
  assert.equal(left.after.pagesChecked, partner ? 2 : 1)
  assert.equal(right.after.stats?.rules.title_duplicate, 2)
  return [left.pages?.title_duplicate?.fixed ?? 0, right.pages?.title_duplicate?.new ?? 0]
}

await test('Duplikatpartner fehlt im mittleren Import', async () => {
  assert.deepEqual(
    await titleChanges(),
    [0, 0],
    'Ohne /b/ lässt sich auf / weder eine Behebung noch ein neuer Doppeltitel belegen',
  )
})

await test('Beide gemessenen Partner zählen bei einer Titeländerung', async () => {
  assert.deepEqual(
    await titleChanges('Rosenpflege'),
    [2, 2],
    'Ein geänderter und wiederhergestellter Titel auf /b/ betrifft beide gemessenen Seiten',
  )
})
