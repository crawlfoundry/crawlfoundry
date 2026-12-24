import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Member, TeamView, type Organization } from '@crawlfoundry/contracts/organization'
import {
  accessKind,
  administrator,
  assignable,
  assignmentPreview,
  editable,
  forKind,
  forLevel,
  forScope,
  grantableKinds,
  memberPermission,
  samePermission,
  scopes,
  transferable,
  websiteCount,
} from '../../apps/web/src/team-access.ts'

const client = randomUUID()
const site = randomUUID()
const extra = randomUUID()
const fixture = TeamView.parse({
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
    { workspaceId: site, domain: 'garden.example', customerId: client },
    { workspaceId: extra, domain: 'beach.example', customerId: client },
  ],
  customers: [{ id: client, name: 'Küste' }],
  members: [],
  invitations: [],
  mail: false,
})
await test('assignment previews distinguish website roles, future report recipients and uncertain legacy access', () => {
  const org = fixture.organization
  const current = fixture.sites[0]!
  const next = randomUUID()
  const member = (id: string, access: ReturnType<typeof forScope>, owner = false) =>
    Member.parse({
      ...access,
      ...(owner ? { role: 'owner' } : {}),
      id,
      name: id,
      email: id + '@team.example',
      lastActiveAt: null,
      spending: { mode: 'none' },
      spentCents: 0,
      canSetSpending: false,
    })
  const access = (...targets: string[]) => ({ ...forScope('customer'), targets })
  const owner = member('owner', administrator, true)
  const admin = member('admin', administrator)
  const editor = member('editor', forLevel(access(next), 'edit'))
  const reader = member('reader', access(client))
  const both = member('both', access(next, client))
  const siteAccess = { ...forScope('site'), targets: [site] }
  const direct = member('direct', siteAccess)
  const portal = member('portal', forLevel(access(next), 'customer'))
  const previous = member('oldreport', forLevel(access(client), 'customer'))
  const bothReports = member('bothreports', forLevel(access(next, client), 'customer'))
  const directReports = member('directreports', forLevel(siteAccess, 'customer'))
  const legacy = member('unnamed', access(randomUUID()))
  const team: TeamView = {
    ...fixture,
    customers: [...fixture.customers, { id: next, name: 'Other' }],
    members: [
      owner,
      admin,
      editor,
      reader,
      both,
      direct,
      portal,
      legacy,
      previous,
      bothReports,
      directReports,
      member('billing', forScope('none')),
      member('other', { ...forScope('site'), targets: [extra] }),
    ],
  }
  const preview = (view: TeamView) => assignmentPreview(view, org, current, next, owner.id)
  assert.deepEqual(preview(team), {
    gained: [editor],
    lost: [reader],
    retained: [owner, admin, both, direct],
    recipients: [portal, bothReports, directReports],
    formerRecipients: [previous],
    uncertain: [],
  })
  const detached = assignmentPreview(team, org, current, null, owner.id)
  assert.deepEqual(detached?.lost, [reader, both])
  assert.deepEqual(detached?.recipients, [directReports])
  assert.deepEqual(detached?.formerRecipients, [previous, bothReports])
  const unnamed = { ...current, customerId: null }
  const attach = assignmentPreview({ ...team, sites: [unnamed] }, org, unnamed, next, owner.id)
  assert.deepEqual(attach?.uncertain, [legacy])
  assert.deepEqual(attach?.gained, [editor, both])
  assert.deepEqual(attach?.formerRecipients, [])
  for (const delta of [
    { revision: 2 },
    { organizationId: randomUUID() },
    { accessRevision: 'b'.repeat(64) },
    { role: 'member' as const },
  ])
    assert.equal(preview(TeamView.parse({ ...team, organization: { ...org, ...delta } })), null)
  assert.equal(preview({ ...team, sites: [unnamed] }), null)
  assert.equal(preview({ ...team, members: [admin] }), null)
  assert.equal(preview({ ...team, customers: fixture.customers }), null)
  assert.equal(assignmentPreview(team, org, current, next, editor.id), null)
})

function asMember(scope: Organization['scope'], level: Organization['level'] = 'manage'): TeamView {
  return {
    ...fixture,
    organization: { ...fixture.organization, role: 'member', scope, level, billing: false },
  }
}

await test('delegated access only grants lower levels on current targets in the assigned area', () => {
  const manager = asMember('site')
  assert.deepEqual(scopes(manager), ['site'])
  assert.deepEqual(scopes(asMember('customer')), ['site', 'customer'])
  assert.deepEqual(scopes(asMember('all')), ['site', 'customer', 'all'])
  assert.deepEqual(scopes(asMember('none', 'read')), [])
  for (const level of ['customer', 'read', 'edit'] as const)
    assert.deepEqual(scopes(asMember('site', level)), [])
  const selected = { ...forScope('site'), targets: [site] }
  for (const level of ['customer', 'read', 'edit'] as const)
    assert.ok(assignable(manager, forLevel(selected, level)))
  for (const permission of [
    administrator,
    forScope('none'),
    forScope('all'),
    forLevel(selected, 'manage'),
    { ...selected, billing: true },
    { ...selected, targets: [] },
    { ...selected, targets: [site, site] },
    { ...selected, targets: [randomUUID()] },
    { ...forScope('customer'), targets: [client] },
  ])
    assert.equal(assignable(manager, permission), false)
  assert.equal(assignable({ ...manager, sites: [] }, selected), false)
  assert.ok(assignable(asMember('customer'), { ...forScope('customer'), targets: [client] }))
})

await test('switching scope resets targets and client view excludes organization-wide billing', () => {
  const selected = { ...forScope('site'), targets: [site, extra], billing: true }
  const customer = forLevel(selected, 'customer')
  assert.ok(assignable(fixture, customer))
  assert.equal(customer.billing, false)
  assert.equal(assignable(fixture, { ...customer, billing: true }), false)
  assert.deepEqual(forScope('customer', customer).targets, [])
  assert.equal(assignable(fixture, forScope('site')), false)
  const finance = forScope('none', selected)
  assert.deepEqual(finance, { role: 'member', scope: 'none', level: 'read', targets: [], billing: true })
  assert.ok(assignable(fixture, finance))
  assert.equal(forScope('all', finance).billing, false)
  assert.equal(assignable(fixture, { ...finance, billing: false }), false)
  assert.equal(samePermission(selected, { ...selected, targets: [extra, site] }), true)
  assert.equal(samePermission(selected, customer), false)
})

await test('website totals count assigned websites, including clients with several websites', () => {
  const selected = { ...forScope('customer'), targets: [client] }
  assert.equal(websiteCount(fixture, selected), 2)
  assert.equal(websiteCount(fixture, administrator), 2)
  assert.equal(websiteCount(fixture, forScope('none')), 0)
  assert.equal(websiteCount(fixture, { ...forScope('site'), targets: [extra] }), 1)
  assert.equal(websiteCount({ ...fixture, sites: [] }, selected), 0)
  assert.equal(websiteCount({ ...fixture, customers: [] }, selected), null)
  const restricted = { ...asMember('customer'), customers: [], sites: fixture.sites.slice(0, 1) }
  assert.equal(websiteCount(restricted, selected), 1)
})

await test('only an owner may transfer to a different admin, and neither self nor owner can be edited', () => {
  const admin = Member.parse({
    ...administrator,
    id: 'other',
    email: 'admin@team.example',
    name: 'Jack',
    lastActiveAt: null,
    spending: { mode: 'none' },
    spentCents: 0,
    canSetSpending: false,
  })
  const member = Member.parse({ ...admin, ...forScope('all') })
  const owner = Member.parse({ ...admin, role: 'owner' })
  assert.deepEqual(memberPermission(admin), administrator)
  assert.ok(editable(fixture, 'self', admin))
  assert.ok(transferable(fixture, 'self', admin))
  assert.equal(transferable(fixture, 'self', member), false)
  assert.equal(
    transferable(
      { ...fixture, organization: { ...fixture.organization, role: 'admin' } },
      'self',
      admin,
    ),
    false,
  )
  assert.equal(editable(fixture, admin.id, admin), false)
  assert.equal(editable(fixture, 'self', owner), false)
  assert.equal(editable(asMember('all'), 'self', member), false)
})

await test('only the owner appoints, changes and removes admins', () => {
  const as = (role: Organization['role']): TeamView => ({
    ...fixture,
    organization: { ...fixture.organization, role },
  })
  const person = (role: Member['role']) =>
    Member.parse({
      ...administrator,
      role,
      id: role,
      name: role,
      email: role + '@team.example',
      lastActiveAt: null,
      spending: { mode: 'none' },
      spentCents: 0,
      canSetSpending: false,
    })
  assert.ok(editable(as('owner'), 'self', person('admin')))
  assert.ok(!editable(as('admin'), 'self', person('admin')))
  assert.ok(!editable(as('admin'), 'self', person('owner')))
  assert.ok(!editable(as('owner'), 'owner', person('owner')))
  assert.ok(editable(as('admin'), 'self', person('member')))
  assert.ok(assignable(as('owner'), administrator))
  assert.ok(!assignable(as('admin'), administrator))
  assert.ok(!grantableKinds(as('admin')).includes('admin'))
  assert.ok(!grantableKinds(as('owner'), true).includes('admin'))
  assert.deepEqual(grantableKinds(asMember('site')), ['read', 'edit', 'customer'])
})

await test('the access choice keeps selected websites and never combines the client view with billing', () => {
  const chosen = { ...forScope('site'), targets: [site], billing: true }
  const client = forKind(fixture, chosen, 'customer')
  assert.deepEqual([client.targets, client.billing, client.level], [[site], false, 'customer'])
  assert.deepEqual(forKind(fixture, chosen, 'admin'), administrator)
  assert.deepEqual(forKind(fixture, administrator, 'edit'), forLevel(forScope('site'), 'edit'))
  for (const kind of ['read', 'edit', 'manage', 'customer', 'none', 'admin'] as const)
    assert.equal(accessKind(forKind(fixture, chosen, kind)), kind)
})
