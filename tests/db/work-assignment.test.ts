import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  actionPackage,
  createPackage,
  decidePackage,
  getAuditDetails,
  getOperation,
  getPackage,
  startAudit,
  workTeam,
} from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { setup, standard } from '../setup.ts'

await test('delegated audit work loses its approval on reassignment and keeps personal details out of reader grants', async () => {
  await using t = await setup()
  const { a, owner, editor, reader, grant } = t.fixture
  const worker = await t.worker()
  try {
    const { operationId } = await startAudit(t.app, owner, a, randomUUID(), standard)
    await processAudit(worker, sampleSource, operationId)
    const { auditId } = await getOperation(t.app, owner, a, operationId)
    assert.ok(auditId)
    const details = await getAuditDetails(t.app, owner, { workspaceId: a, auditId })
    const issue = details.pages.flatMap((page) => page.findings)[0]
    assert.ok(issue)
    const { packageId, revision } = await createPackage(t.app, owner, a, {
      auditId,
      urlId: issue.urlId,
      rule: issue.rule,
    })
    const target = { workspaceId: a, packageId }
    const { members } = await workTeam(t.app, owner, a)
    const assignedTo = members.find((entry) => entry.name === editor.name)
    const manager = members.find((entry) => entry.name === owner.name)
    assert.ok(assignedTo && manager)
    assert.equal(
      members.some((entry) => entry.name === reader.name),
      false,
    )
    const assigned = await decidePackage(t.app, owner, target, {
      action: 'assign',
      member: assignedTo.id,
      revision,
    })
    assert.equal(assigned.assignment?.name, editor.name)
    assert.ok((await actionPackage(t.app, editor, target)).assignment?.mine)
    await assert.rejects(decidePackage(t.app, editor, target, { decision: 'applied' }), {
      code: 'conflict',
    })
    const approved = await decidePackage(t.app, owner, target, {
      action: 'approve',
      revision: assigned.revision,
    })
    assert.equal(approved.assignment?.approvedBy, owner.name)
    const changed = await decidePackage(t.app, owner, target, {
      action: 'assign',
      member: manager.id,
      revision: approved.revision,
    })
    assert.equal(changed.assignment?.approvedAt, null)
    await assert.rejects(
      decidePackage(t.app, editor, target, { decision: 'applied', revision: approved.revision }),
      { code: 'conflict' },
    )
    await assert.rejects(
      decidePackage(t.app, owner, target, { decision: 'applied', revision: changed.revision }),
      { code: 'conflict' },
    )
    const confirmed = await decidePackage(t.app, owner, target, {
      action: 'approve',
      revision: changed.revision,
    })
    const waiting = await decidePackage(t.app, owner, target, {
      decision: 'applied',
      revision: confirmed.revision,
    })
    assert.equal(waiting.state, 'waiting')
    const external = await getPackage(t.app, grant.identity, target)
    assert.deepEqual(external.before, waiting.before)
    assert.ok(!('assignment' in external))
  } finally {
    await worker.close()
  }
})
