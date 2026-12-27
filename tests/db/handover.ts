import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { HandoverCommand } from '@crawlfoundry/contracts/site-transfer'
import { dashboard, organizationService } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import type { TestSystem } from '../setup.ts'

type Party = [Principal, string]
// The real way of a website to another organization: check, code, claim, confirmation.
export function handovers(t: Pick<TestSystem, 'app'>) {
  const service = organizationService(t.app, randomBytes(32))
  async function act([person, team]: Party, change: unknown) {
    assert.equal(person.kind, 'session')
    // Every change renews the access revision.
    const { directory } = await dashboard(t.app, person)
    const org = directory?.organizations.find((row) => row.organizationId === team)
    assert.ok(org)
    const actor = { ...person, expectedAccess: org.accessRevision }
    const command = HandoverCommand.parse({ revision: org.revision, change })
    return service.handover(actor, org.organizationId, command, 'test')
  }
  async function blockers(from: Party, workspaceId: string) {
    const review = await act(from, { action: 'check', workspaceId })
    assert.ok(review.action === 'check')
    return review.blockers
  }
  async function claimed(from: Party, to: Party, workspaceId: string) {
    const review = await act(from, { action: 'check', workspaceId })
    assert.ok(review.action === 'check')
    assert.deepEqual(review.blockers, [])
    const made = await act(from, { action: 'create', scope: review.scope })
    assert.ok(made.action === 'create')
    const found = await act(to, { action: 'inspect', code: made.code })
    assert.ok(found.action === 'inspect')
    const { blockers: hindrances, ...seen } = found
    assert.deepEqual(hindrances, [])
    const reply = await act(to, { ...seen, action: 'claim', code: made.code, customerId: null })
    assert.ok(reply.action === 'claim')
    return { ...seen, action: 'confirm', confirmed: true, recipient: reply.recipient }
  }
  // Returns the website at its new organization. The former one keeps an archived original.
  async function move(from: Party, to: Party, workspaceId: string) {
    const done = await act(from, await claimed(from, to, workspaceId))
    assert.ok(done.action === 'confirm')
    return done.workspaceId
  }
  return { act, blockers, claimed, move }
}
