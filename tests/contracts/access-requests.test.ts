import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AccessContact,
  AccessDecisionResult,
  AccessNotices,
  AccessReceipt,
  AccessRequestList,
} from '@crawlfoundry/contracts/access-requests'
import {
  ActivityPage,
  OrganizationResult,
  type OrganizationChange,
} from '@crawlfoundry/contracts/organization'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { errorRules } from '@crawlfoundry/contracts/errors'
import { local, type Local } from '../../tools/local.ts'
import { expectProblem, login, readHeaders } from '../client.ts'
import { ok } from '../features.ts'

const stale = 'f'.repeat(64)

async function person(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1/'
  async function org(id = t.fixture.org) {
    const dashboard = Dashboard.parse(await ok(await fetch(root + 'dashboard', { headers: { cookie } })))
    const entry = dashboard.directory?.organizations.find((o) => o.organizationId === id)
    const headers = {
      cookie,
      origin: t.origin,
      'content-type': 'application/json',
      'X-Crawl-Session': dashboard.identity.session,
      'X-Crawl-Access': entry?.accessRevision ?? stale,
    }
    const base = root + 'organizations/' + id + '/access-requests'
    const send = (url: string, body: unknown, extra: Record<string, string> = {}) =>
      fetch(url, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) })
    return {
      entry,
      headers,
      list: (extra: Record<string, string> = {}) => fetch(base, { headers: { ...headers, ...extra } }),
      contact: (body: unknown) => send(base + '/contact', body),
      ask: (body: unknown, extra?: Record<string, string>) => send(base, body, extra),
      decide: (requestId: string, body: unknown) => send(base + '/' + requestId + '/decision', body),
      change: (change: OrganizationChange) =>
        send(root + 'organizations/' + id + '/change', { revision: entry?.revision ?? 0, change }),
      activity: () => fetch(root + 'organizations/' + id + '/activity/1', { headers }),
      notices: () => fetch(root + 'access-requests/notices', { headers }),
      read: (ids: string[]) => send(root + 'access-requests/notices/read', { ids }),
    }
  }
  return { cookie, org }
}
const site = (workspaceId: string) => ({ kind: 'site', workspaceId })
const limited = errorRules.rate_limited.status

await test('a member asks once, the owner approves and both are notified', async () => {
  await using t = await local({ worker: false })
  const { a, b, c } = t.fixture
  const reader = await person(t, 'reader')
  const owner = await person(t, 'owner')
  const want = { target: site(a), level: 'edit' }
  const ask = { ...want, reason: 'Ich soll das Audit starten.' }

  const contact = AccessContact.parse(await ok(await (await reader.org()).contact(want)))
  assert.deepEqual(contact, { name: 'Robin Keller', role: 'owner', pending: null })
  const receipt = AccessReceipt.parse(await ok(await (await reader.org()).ask(ask)))
  assert.equal(receipt.merged, false)
  assert.equal(receipt.approver, 'Robin Keller')
  // A repeat within a minute is refused, the open request stays one.
  await expectProblem(await (await reader.org()).ask(ask), limited, 'rate_limited')
  await expectProblem(await (await reader.org()).contact(ask), 400)
  const pending = AccessContact.parse(await ok(await (await reader.org()).contact(want)))
  assert.equal(pending.pending?.requestId, receipt.requestId)

  // Unknown, foreign and hidden targets answer alike. Existing access is no request.
  for (const target of [site(b), site(c), site(crypto.randomUUID())])
    await expectProblem(await (await reader.org()).ask({ target, level: 'edit' }), 404, 'not_found')
  await expectProblem(await (await reader.org()).ask({ target: site(a), level: 'read' }), 409)
  await expectProblem(await (await owner.org()).ask({ target: site(a), level: 'edit' }), 409)

  // Only a deciding person sees it. Readers, clients and other organizations see nothing.
  assert.deepEqual(AccessRequestList.parse(await ok(await (await reader.org()).list())).requests, [])
  const client = await (await person(t, 'editor')).org()
  assert.deepEqual(AccessRequestList.parse(await ok(await client.list())).requests, [])
  await expectProblem(await (await (await person(t, 'other')).org()).list(), 403)
  const list = AccessRequestList.parse(await ok(await (await owner.org()).list()))
  const [request] = list.requests
  assert.ok(request && list.requests.length === 1)
  assert.equal(request.label, 'garten.example')
  assert.equal(request.mine, true)
  assert.equal(request.reason, ask.reason)
  assert.deepEqual(request.current, { scope: 'site', level: 'read', targets: [a], billing: false })

  const asked = AccessNotices.parse(await ok(await (await owner.org()).notices()))
  assert.equal(asked.unread, 1)
  assert.equal(asked.items[0]?.kind, 'asked')
  assert.equal(asked.items[0]?.person, 'Eli Bach')

  const before = await reader.org()
  const approve = (memberRevision: number) => ({
    decision: 'approve',
    revision: 0,
    memberRevision,
    permission: { role: 'member', scope: 'site', level: 'edit', targets: [a], billing: false },
  })
  const decider = await owner.org()
  const current = decider.entry?.revision ?? 0
  await expectProblem(
    await decider.decide(request.id, { ...approve(request.memberRevision + 1), revision: current }),
    409,
  )
  await expectProblem(
    await decider.decide(request.id, {
      ...approve(request.memberRevision),
      revision: current,
      permission: { role: 'member', scope: 'site', level: 'customer', targets: [a], billing: true },
    }),
    400,
  )
  await expectProblem(
    await decider.decide(request.id, {
      ...approve(request.memberRevision),
      revision: current,
      permission: { role: 'admin', scope: 'all', level: 'manage', targets: [], billing: true },
    }),
    403,
  )
  const result = AccessDecisionResult.parse(
    await ok(
      await (
        await owner.org()
      ).decide(request.id, {
        ...approve(request.memberRevision),
        revision: current,
      }),
    ),
  )
  assert.equal(result.state, 'approved')
  // The old stamp of the requester stops working, the new access is live.
  await expectProblem(await before.list(), 403)
  const after = await reader.org()
  assert.equal(after.entry?.level, 'edit')
  assert.ok(
    ActivityPage.parse(await ok(await (await owner.org()).activity())).events.some(
      (e) => e.action === 'permissions' && e.actor === 'Robin Keller',
    ),
  )
  assert.deepEqual(AccessRequestList.parse(await ok(await (await owner.org()).list())).requests, [])
  await expectProblem(await (await owner.org()).decide(request.id, { decision: 'decline' }), 404)

  const result2 = AccessNotices.parse(await ok(await after.notices()))
  const notice = result2.items[0]
  assert.ok(notice?.kind === 'approved' && notice.person === 'Robin Keller' && !notice.read)
  // Foreign IDs change nothing, own ones are marked once.
  assert.deepEqual(await ok(await (await owner.org()).read([notice.id])), { marked: 0 })
  assert.deepEqual(await ok(await after.read([notice.id])), { marked: 1 })
  assert.equal(AccessNotices.parse(await ok(await after.notices())).unread, 0)
})

await test('a decline carries its reason and the routes refuse foreign credentials', async () => {
  await using t = await local({ worker: false })
  const reader = await person(t, 'reader')
  const owner = await person(t, 'owner')
  const ask = { target: site(t.fixture.a), level: 'manage' }
  const own = await reader.org()
  await expectProblem(await own.ask(ask, { authorization: 'Bearer x' }), 403)
  await expectProblem(await own.ask(ask, { 'X-Crawl-Access': '' }), 403)
  await expectProblem(await own.ask(ask, readHeaders(t.fixture.apiKey)), 403)
  await expectProblem(await own.list({ 'X-Crawl-Access': stale }), 403)
  await expectProblem(await fetch(t.origin + '/api/v1/access-requests/notices'), 403)
  const { requestId } = AccessReceipt.parse(await ok(await own.ask(ask)))
  // A reader of the organization may not decide.
  await expectProblem(await (await reader.org()).decide(requestId, { decision: 'decline' }), 403)
  await expectProblem(
    await (await (await person(t, 'other')).org()).decide(requestId, { decision: 'decline' }),
    403,
  )
  // An organization never resolves another one's request.
  const foreign = await (await person(t, 'other')).org(t.fixture.foreignOrg)
  await expectProblem(await foreign.decide(requestId, { decision: 'decline' }), 404)
  const declined = AccessDecisionResult.parse(
    await ok(
      await (await owner.org()).decide(requestId, { decision: 'decline', reason: 'Bitte über Jana.' }),
    ),
  )
  assert.equal(declined.state, 'declined')
  const notices = AccessNotices.parse(await ok(await (await reader.org()).notices()))
  assert.equal(notices.items[0]?.kind, 'declined')
  assert.equal(notices.items[0]?.reason, 'Bitte über Jana.')
})

await test('manage decides only inside its own clients and only up to edit', async () => {
  await using t = await local({ worker: false })
  const { a, b } = t.fixture
  const owner = await person(t, 'owner')
  const reader = await person(t, 'reader')
  const editor = await person(t, 'editor')
  const created = OrganizationResult.parse(
    await ok(await (await owner.org()).change({ action: 'addCustomer', name: 'Garten GmbH' })),
  )
  assert.ok(created.customerId)
  await ok(
    await (
      await owner.org()
    ).change({ action: 'assign', workspaceId: a, customerId: created.customerId }),
  )
  await ok(
    await (
      await owner.org()
    ).change({
      action: 'permissions',
      userId: t.fixture.editor.subject,
      permission: {
        role: 'member',
        scope: 'customer',
        level: 'manage',
        targets: [created.customerId],
        billing: false,
      },
    }),
  )
  const ask = { target: site(a), level: 'edit' }
  const contact = AccessContact.parse(await ok(await (await reader.org()).contact(ask)))
  assert.equal(contact.role, 'manager')
  assert.equal(contact.name, 'Jana Wolf')
  const { requestId } = AccessReceipt.parse(await ok(await (await reader.org()).ask(ask)))
  const [request] = AccessRequestList.parse(await ok(await (await editor.org()).list())).requests
  assert.ok(request?.id === requestId)
  const manager = await editor.org()
  const body = (permission: object) => ({
    decision: 'approve',
    revision: manager.entry?.revision ?? 0,
    memberRevision: request.memberRevision,
    permission: {
      role: 'member',
      scope: 'site',
      targets: [a],
      billing: false,
      level: 'edit',
      ...permission,
    },
  })
  for (const refused of [
    { level: 'manage' },
    { billing: true },
    { targets: [a, b] },
    { scope: 'all', targets: [] },
    { level: 'customer' },
  ])
    await expectProblem(await manager.decide(requestId, body(refused)), 403)
  assert.equal(
    AccessDecisionResult.parse(await ok(await manager.decide(requestId, body({})))).state,
    'approved',
  )
})
