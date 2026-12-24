import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AccessDecision, AccessRequestInput } from '@crawlfoundry/contracts/access-requests'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { TeamView } from '@crawlfoundry/contracts/organization'
import type { Database, Principal } from '@crawlfoundry/database'
import { accessRequestService } from '../../packages/core/src/access-requests.ts'
import { Fault } from '../../packages/core/src/fault.ts'
import { approvalPlan, extendsOnly } from '../../apps/web/src/team-access.ts'

const k1 = randomUUID()
const k2 = randomUUID()
const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()]
const view = TeamView.parse({
  organization: {
    organizationId: randomUUID(),
    name: 'Studio',
    accessRevision: 'a'.repeat(64),
    revision: 1,
    role: 'owner',
    scope: 'all',
    level: 'manage',
    billing: true,
    solo: false,
  },
  sites: [
    { workspaceId: a, domain: 'garden.example', customerId: k1 },
    { workspaceId: b, domain: 'beach.example', customerId: k1 },
    { workspaceId: c, domain: 'city.example', customerId: k2 },
  ],
  customers: [
    { id: k1, name: 'Küste' },
    { id: k2, name: 'Stadt' },
  ],
  members: [],
  invitations: [],
  mail: false,
})
const site = (workspaceId: string) => ({ kind: 'site' as const, workspaceId: workspaceId as never })
const current = (
  scope: 'all' | 'customer' | 'site' | 'none',
  targets: string[],
  level: 'customer' | 'read' | 'edit' | 'manage' = 'read',
) => ({
  scope,
  targets,
  level,
  billing: scope === 'none',
})

await test('an approval keeps existing access and adds the requested target', () => {
  // Raising the level where the member already has access keeps the scope.
  assert.deepEqual(
    approvalPlan(view, { target: site(a), level: 'edit', current: current('customer', [k1]) }),
    {
      role: 'member',
      scope: 'customer',
      targets: [k1],
      level: 'edit',
      billing: false,
    },
  )
  assert.deepEqual(
    approvalPlan(view, { target: site(c), level: 'read', current: current('site', [a], 'read') })
      .targets,
    [a, c],
  )
  // A member by client gains the client of the new website, never loses the old one.
  const byClient = approvalPlan(view, {
    target: site(c),
    level: 'edit',
    current: current('customer', [k1]),
  })
  assert.deepEqual([byClient.scope, byClient.targets, byClient.level], ['customer', [k1, k2], 'edit'])
  // Never lowers: asking for less keeps the higher level.
  assert.equal(
    approvalPlan(view, { target: site(c), level: 'read', current: current('site', [a], 'edit') }).level,
    'edit',
  )
  // Billing only plus a website keeps finance and never pairs it with client view.
  const finance = approvalPlan(view, {
    target: site(a),
    level: 'customer',
    current: current('none', []),
  })
  assert.deepEqual(
    [finance.scope, finance.targets, finance.level, finance.billing],
    ['site', [a], 'customer', false],
  )
  assert.equal(
    approvalPlan(view, { target: { kind: 'all' }, level: 'read', current: current('site', [a]) }).scope,
    'all',
  )
})

await test('manage may only extend through a request', () => {
  const now = current('site', [a])
  const grant = {
    role: 'member' as const,
    scope: 'site' as const,
    targets: [a, b],
    level: 'edit' as const,
    billing: false,
  }
  assert.ok(extendsOnly(now, grant))
  assert.ok(!extendsOnly(now, { ...grant, targets: [b] }))
  assert.ok(!extendsOnly(now, { ...grant, scope: 'customer', targets: [k1] }))
  assert.ok(!extendsOnly(now, { ...grant, level: 'customer' }))
  assert.ok(!extendsOnly(now, { ...grant, billing: true }))
  assert.ok(!extendsOnly(now, { ...grant, role: 'admin' }))
})

await test('the contract refuses client view with finance, control characters and long reasons', () => {
  const permission = { role: 'member', scope: 'site', targets: [a], level: 'customer', billing: true }
  const approve = { decision: 'approve', revision: 1, memberRevision: 1, permission }
  assert.ok(!AccessDecision.safeParse(approve).success)
  assert.ok(
    AccessDecision.safeParse({ ...approve, permission: { ...permission, billing: false } }).success,
  )
  assert.ok(!AccessDecision.safeParse({ decision: 'decline', reason: 'x'.repeat(281) }).success)
  assert.ok(
    !AccessRequestInput.safeParse({ target: site(a), level: 'edit', reason: 'a\u0007b' }).success,
  )
  assert.ok(!AccessRequestInput.safeParse({ target: { kind: 'site' }, level: 'edit' }).success)
  assert.ok(
    !AccessRequestInput.safeParse({ target: { kind: 'all', workspaceId: a }, level: 'edit' }).success,
  )
})

const team = OrganizationId.parse(randomUUID())
const browser: Principal = {
  kind: 'session',
  sessionId: randomUUID(),
  subject: randomUUID(),
  name: 'Eli',
  expectedAccess: 'b'.repeat(64),
}
// The database is never reached when the guard refuses. Otherwise it answers
// with a fixed value, as the SQL functions would.
function fake(answer: unknown) {
  const calls: string[] = []
  const reply = <T>(): Promise<T> => {
    calls.push('db')
    return Promise.resolve(answer as T)
  }
  const db: Pick<Database, 'read' | 'write'> = { read: reply, write: reply }
  return { db: db as Database, calls }
}
async function refused(run: Promise<unknown>, code: string) {
  await assert.rejects(run, (error: unknown) => error instanceof Fault && error.code === code)
}

await test('the service binds requests to a browser session with an organization stamp', async () => {
  const { db, calls } = fake({ requests: [] })
  const service = accessRequestService(db)
  const ask = { target: site(a), level: 'edit' as const }
  await refused(
    service.ask({ kind: 'api', digest: 'd', client: 'c', resource: 'r' }, team, ask),
    'forbidden',
  )
  const unbound: Principal = {
    kind: 'session',
    sessionId: randomUUID(),
    subject: randomUUID(),
    name: 'Eli',
  }
  await refused(service.contact(unbound, team, ask), 'forbidden')
  await refused(
    service.list({ kind: 'mcp', digest: 'd', client: 'c', resource: 'r' }, team),
    'forbidden',
  )
  await refused(service.notices({ kind: 'mcp', digest: 'd', client: 'c', resource: 'r' }), 'forbidden')
  const admin = {
    decision: 'approve' as const,
    revision: 1,
    memberRevision: 1,
    permission: {
      role: 'admin' as const,
      scope: 'all' as const,
      targets: [],
      level: 'manage' as const,
      billing: true,
    },
  }
  await refused(service.decide(browser, team, randomUUID(), admin), 'forbidden')
  assert.deepEqual(calls, [])
})

await test('refusals from SQL keep their meaning and a fast repeat may retry after a minute', async () => {
  const ask = { target: site(a), level: 'edit' as const }
  const pace = accessRequestService(fake({ error: 'rate_limited' }).db)
  await assert.rejects(
    pace.ask(browser, team, ask),
    (error: unknown) =>
      error instanceof Fault && error.code === 'rate_limited' && error.details.retryAfter === 60,
  )
  for (const code of ['not_found', 'conflict', 'forbidden', 'limit_reached'])
    await refused(accessRequestService(fake({ error: code }).db).ask(browser, team, ask), code)
  // A result for another organization or request is never passed on.
  const request = randomUUID()
  const other = accessRequestService(
    fake({ organizationId: randomUUID(), requestId: request, state: 'declined' }).db,
  )
  await refused(other.decide(browser, team, request, { decision: 'decline' }), 'internal_error')
  const same = accessRequestService(
    fake({ organizationId: team, requestId: request, state: 'declined' }).db,
  )
  assert.deepEqual(await same.decide(browser, team, request, { decision: 'decline' }), {
    organizationId: team,
    requestId: request,
    state: 'declined',
  })
})
