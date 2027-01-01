import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { Timeline } from '@crawlfoundry/contracts/activity'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  ActivityPage,
  OrganizationResult,
  OrgView,
  TeamView,
  type OrganizationChange,
  type Permission,
} from '@crawlfoundry/contracts/organization'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { local, type Local } from '../../tools/local.ts'
import { login, expectProblem, readHeaders } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { googleFixture } from '../google.ts'

async function account(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1/'
  async function current() {
    const data = Dashboard.parse(await ok(await fetch(root + 'dashboard', { headers: { cookie } })))
    const headers = {
      cookie,
      origin: t.origin,
      'content-type': 'application/json',
      'X-Crawl-Session': data.identity.session,
    }
    const submit = (path: string, body: unknown, extra: Record<string, string> = {}) =>
      fetch(root + path, {
        method: 'POST',
        headers: { ...headers, ...extra },
        body: JSON.stringify(body),
      })
    function team(id = t.fixture.org) {
      const org = data.directory?.organizations.find((o) => o.organizationId === id)
      assert.ok(org)
      const prefix = 'organizations/' + id
      const access = { 'X-Crawl-Access': org.accessRevision }
      const read = (suffix = '') => fetch(root + prefix + suffix, { headers: { ...headers, ...access } })
      const command = (change: unknown) =>
        submit(prefix + '/change', { revision: org.revision, change }, access)
      return {
        read,
        command,
        org,
        view: async () => OrgView.parse(await ok(await read())),
        members: async () => TeamView.parse(await ok(await read('/team'))),
      }
    }
    return { data, team, headers, submit }
  }
  const change = async (command: OrganizationChange) =>
    OrganizationResult.parse(await ok(await (await current()).team().command(command)))
  const join = async (token: string) =>
    fetch(root + 'invitations/preview', {
      method: 'POST',
      headers: { origin: t.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    })
  return { current, change, join, team: async () => (await current()).team() }
}

const admin: Permission = { role: 'admin', scope: 'all', level: 'manage', billing: true, targets: [] }
const manage = (...targets: string[]): Permission => ({
  role: 'member',
  scope: 'site',
  level: 'manage',
  billing: false,
  targets,
})
async function inspect(t: Local) {
  const client = new Client({ connectionString: t.urls.migrate })
  await client.connect()
  return { client, [Symbol.asyncDispose]: () => client.end() }
}
await test('directory authorizes by organization, protects versioned writes and separates operation of the installation', async () => {
  await using t = await local({ worker: false })
  await using pg = await inspect(t)
  const { a, c, owner: principal, foreignOrg } = t.fixture
  await pg.client.query('UPDATE app.installation SET operator_id=$1', [principal.subject])
  const owner = await account(t, 'owner'),
    editor = await account(t, 'editor')
  const state = await owner.current()
  assert.equal(state.data.directory?.operator, true)
  const team = state.team()
  assert.equal((await team.view()).sites.length, 2)
  const other = await editor.current()
  assert.ok(!other.data.directory?.operator)
  await expectProblem(await other.submit('operator/organizations', { enabled: false }), 403)
  await ok(await state.submit('operator/organizations', { enabled: false }))
  const newOrg = { name: 'Zweite Agentur', domain: 'haus.example' }
  await expectProblem(await state.submit('organizations', newOrg), 403)
  assert.equal((await editor.current()).data.directory?.canCreate, false)
  await ok(await state.submit('operator/organizations', { enabled: true }))
  const result = OrganizationResult.parse(await ok(await other.submit('organizations', newOrg)))
  const next = await editor.current()
  const isolated = await next.team(result.organizationId).view()
  assert.equal(isolated.organization.role, 'owner')
  assert.equal(isolated.sites[0]?.domain, newOrg.domain)
  assert.equal(isolated.sites.length, 1)
  assert.equal(next.data.directory?.operator, false)
  assert.ok(
    !(await owner.current()).data.directory?.organizations.some(
      (o) => o.organizationId === result.organizationId,
    ),
  )
  const request = { action: 'rename', name: 'Neu' }
  await expectProblem(await other.team().command(request), 403)
  await expectProblem(await team.command({ action: 'assign', workspaceId: c, customerId: null }), 404)
  await expectProblem(
    await team.command({ action: 'assign', workspaceId: a, customerId: randomUUID() }),
    404,
  )
  await expectProblem(
    await team.command({ action: 'permissions', userId: principal.subject, permission: admin }),
    403,
  )
  await expectProblem(await team.command({ action: 'leave' }), 403)
  await expectProblem(await team.command({ ...request, organizationId: foreignOrg }), 400)
  for (const headers of [state.headers, { ...state.headers, ...readHeaders(t.fixture.apiKey) }]) {
    await expectProblem(await fetch(t.origin + '/api/v1/organizations/' + foreignOrg, { headers }), 403)
  }
  const races = await Promise.all([
    team.command(request),
    team.command({ action: 'rename', name: 'Anders' }),
  ])
  assert.deepEqual(races.map((r) => r.status).sort(), [200, 409])
  await expectProblem(await team.command(request), 409)
  const history = ActivityPage.parse(await ok(await (await owner.team()).read('/activity/1')))
  assert.deepEqual(
    history.events.map((e) => e.action),
    ['rename'],
  )
  assert.equal(history.events[0]?.before, 'Studio Nord')
  await expectProblem(await (await editor.team()).read('/activity/1'), 403)
  const adminUser = await featureClient(t, 'owner')
  const lower = await featureClient(t, 'editor')
  const query = { category: 'all' }
  await expectProblem(await lower.timeline(query), 403)
  await expectProblem(await adminUser.timeline(query, foreignOrg), 404)
  await expectProblem(await adminUser.timeline(query, t.fixture.org, readHeaders(t.fixture.apiKey)), 403)
  await expectProblem(await adminUser.timeline(query, t.fixture.org, { 'X-Crawl-Access': 'old' }), 403)
  for (const body of [
    { category: 'secret' },
    { ...query, term: ' '.repeat(30) },
    { ...query, term: 'a'.repeat(101) },
    { ...query, before: { kind: 'audit' } },
    { ...query, organizationId: foreignOrg },
  ])
    await expectProblem(await adminUser.timeline(body), 400)
  const feed = async (input: unknown = query) =>
    Timeline.parse(await ok(await adminUser.timeline(input)))
  const single = await feed()
  assert.equal(single.total, 1)
  assert.deepEqual(single.rows, [{ ...history.events[0], kind: 'organization', workspaceId: null }])
  await pg.client.query(
    `INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target)
    SELECT $1,1000,'addSite',$2,$3,'garten.example' FROM generate_series(1,81)`,
    [t.fixture.org, principal.subject, a],
  )
  await pg.client.query(
    `INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target)
    VALUES($1,2000,'rename',$2,$3,'cross-team-value')`,
    [foreignOrg, principal.subject, c],
  )
  const first = await feed()
  assert.equal(first.total, 82)
  assert.equal(first.rows.length, 40)
  assert.equal(first.more, true)
  const collect = [...first.rows]
  await pg.client.query(
    `INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target)
    VALUES($1,3000,'rename',$2,$3,'later MÜLVOX Straße')`,
    [t.fixture.org, principal.subject, a],
  )
  for (const more of [true, false]) {
    const last = collect.at(-1)
    assert.ok(last)
    const { at, kind, id, workspaceId } = last
    const next = await feed({ ...query, before: { at, kind, id, workspaceId } })
    assert.equal(next.more, more)
    collect.push(...next.rows)
  }
  assert.equal(collect.length, 82)
  assert.equal(new Set(collect.map((row) => row.id)).size, 82)
  assert.doesNotMatch(JSON.stringify(collect), /cross-team-value|later/)
  assert.equal((await feed({ ...query, workspaceId: a })).total, 81)
  assert.equal((await feed({ ...query, workspaceId: c })).total, 0)
  assert.equal((await feed({ ...query, term: 'GARTEN.EXAMPLE' })).total, 81)
  assert.equal((await feed({ ...query, term: '%' })).total, 0)
  assert.equal((await feed({ ...query, term: 'later' })).total, 1)
  assert.equal((await feed({ ...query, term: 'mülvox STRASSE' })).total, 1)
  const sharedId = randomUUID()
  await pg.client.query(
    `INSERT INTO data.work_package(workspace_id,id,creator,fingerprint,created_at)
    SELECT id,$1,$2,repeat('a',64),1000 FROM app.workspace WHERE id IN ($3,$4)`,
    [sharedId, principal.subject, a, t.fixture.b],
  )
  const duplicates = await feed({ category: 'work' })
  assert.equal(duplicates.total, 2)
  const record = duplicates.rows[0]
  assert.ok(record?.kind === 'task')
  const after = await feed({
    category: 'work',
    before: { at: record.at, id: sharedId, workspaceId: record.workspaceId, kind: record.kind },
  })
  assert.deepEqual(after.rows, duplicates.rows.slice(1))
})

await test('managers delegate only within scope, equivalent edits keep valid grants and a transfer is explicit', async () => {
  await using t = await local({ worker: false })
  await using pg = await inspect(t)
  const owner = await account(t, 'owner'),
    manager = await account(t, 'editor'),
    reader = await account(t, 'reader')
  const { editor, a, b, c, grantB } = t.fixture
  const update = (permission: Permission) =>
    owner.change({ action: 'permissions', userId: editor.subject, permission })
  const old = await manager.team()
  await update(manage(a, b))
  await expectProblem(await old.read(), 403)
  const team = await manager.team()
  assert.equal((await team.members()).members.length, 1)
  const invite = {
    action: 'invite' as const,
    email: 'one@agency.example',
    permission: { ...manage(a), level: 'read' as const },
  }
  for (const permission of [
    admin,
    manage(a),
    { ...invite.permission, billing: true },
    { ...invite.permission, targets: [c] },
  ])
    await expectProblem(await team.command({ ...invite, permission }), 403)
  await expectProblem(
    await team.command({
      ...invite,
      permission: { ...invite.permission, targets: [a, a.toUpperCase()] },
    }),
    400,
  )
  const ticket = (await manager.change(invite)).invitation
  assert.ok(ticket)
  const revision = (await owner.team()).org.revision
  await update(manage(b, a))
  assert.equal((await owner.team()).org.revision, revision)
  assert.equal((await manager.join(ticket.token)).status, 200)
  await update({ ...manage(a, b), billing: true })
  assert.equal((await manager.join(ticket.token)).status, 200)
  await update(manage(b))
  await expectProblem(await manager.join(ticket.token), 404)
  assert.equal((await manager.team()).org.billing, false)
  await expectProblem(await (await manager.team()).command(invite), 403)
  await expectProblem(await (await reader.team()).command(invite), 403)
  await update(admin)
  const transfer = { action: 'transferOwner' as const, userId: editor.subject, confirmed: true as const }
  const pending = (await owner.change(invite)).invitation
  assert.ok(pending)
  const ownerBefore = await owner.team()
  await expectProblem(await ownerBefore.command({ ...transfer, confirmed: false }), 400)
  await owner.change(transfer)
  assert.equal((await owner.team()).org.role, 'admin')
  assert.equal((await manager.team()).org.role, 'owner')
  await expectProblem(await ownerBefore.read(), 403)
  assert.equal((await manager.join(pending.token)).status, 200)
  const grant = await pg.client.query<{ revoked: boolean }>(
    'SELECT revoked FROM app.access_grant WHERE id=$1',
    [grantB.id],
  )
  assert.equal(grant.rows[0]?.revoked, true)
  const log = ActivityPage.parse(await ok(await (await manager.team()).read('/activity/1')))
  const changes = log.events.filter((event) => event.action === 'permissions')
  assert.equal(changes.length, 4)
  assert.ok(changes.every((event) => event.before && event.after && event.before !== event.after))
  assert.ok(
    changes.some(
      (event) => event.after?.includes('/true/') && event.after.includes(a) && event.after.includes(b),
    ),
  )
  assert.ok(!JSON.stringify(log).includes(pending.token))
  await expectProblem(await (await owner.team()).command(transfer), 403)
  await owner.change({ action: 'leave' })
  assert.equal((await owner.current()).data.sites.length, 0)
  await expectProblem(await ownerBefore.read(), 404)
  const former = await owner.current()
  assert.equal(former.data.directory?.canCreate, true)
  assert.deepEqual(former.data.directory?.tools?.sort(), ['backlinks', 'visibility'])
  assert.equal(former.data.directory?.operator, false)
  const next = { name: 'Neustart', domain: 'neu.example' }
  await pg.client.query("UPDATE app.installation SET disabled_modules=ARRAY['visibility']::text[]")
  assert.deepEqual((await owner.current()).data.directory?.tools, ['backlinks'])
  await pg.client.query('UPDATE app.installation SET allow_organizations=false')
  assert.deepEqual((await owner.current()).data.directory?.tools, [])
  assert.equal((await owner.current()).data.directory?.canCreate, false)
  await expectProblem(await former.submit('organizations', next), 403)
  await pg.client.query('UPDATE app.installation SET allow_organizations=true')
  await pg.client.query('UPDATE auth.account SET password=NULL WHERE "userId"=$1', [
    t.fixture.owner.subject,
  ])
  assert.equal((await owner.current()).data.directory?.canCreate, false)
  await expectProblem(await former.submit('organizations', next), 403)
  await pg.client.query('UPDATE auth.account SET password=$1 WHERE "userId"=$2', [
    randomUUID(),
    t.fixture.owner.subject,
  ])
  const created = OrganizationResult.parse(await ok(await former.submit('organizations', next)))
  const current = await owner.current()
  assert.equal(current.team(created.organizationId).org.role, 'owner')
  assert.deepEqual(
    current.data.sites.map((s) => s.domain),
    [next.domain],
  )
  await expectProblem(await ownerBefore.read(), 404)
})

await test('admins cannot appoint, change or remove each other, but every admin can leave', async () => {
  await using t = await local({ worker: false })
  const owner = await account(t, 'owner'),
    first = await account(t, 'editor'),
    second = await account(t, 'reader')
  const { editor, reader, a, owner: principal } = t.fixture
  for (const { subject } of [editor, reader])
    await owner.change({ action: 'permissions', userId: subject, permission: admin })
  const lower = manage(a)
  for (const command of [
    { action: 'remove', userId: reader.subject },
    { action: 'permissions', userId: reader.subject, permission: lower },
    { action: 'permissions', userId: editor.subject, permission: lower },
    { action: 'remove', userId: principal.subject },
    { action: 'transferOwner', userId: editor.subject, confirmed: true },
    { action: 'invite', email: 'admin@agency.example', permission: admin },
  ])
    await expectProblem(await (await first.team()).command(command), 403)
  // Below the admins the first admin decides alone.
  const guest = (
    await first.change({ action: 'invite', email: 'one@agency.example', permission: lower })
  ).invitation
  assert.ok(guest)
  const leader = (
    await owner.change({ action: 'invite', email: 'admin@agency.example', permission: admin })
  ).invitation
  assert.ok(leader)
  const open = (await (await first.team()).members()).invitations.find(
    (entry) => entry.email === 'admin@agency.example',
  )
  assert.ok(open)
  for (const action of ['renew', 'revoke'])
    await expectProblem(await (await first.team()).command({ action, invitationId: open.id }), 403)
  assert.equal((await first.join(leader.token)).status, 200)
  await owner.change({ action: 'permissions', userId: reader.subject, permission: lower })
  await first.change({ action: 'remove', userId: reader.subject })
  assert.equal((await second.current()).data.sites.length, 0)
  await first.change({ action: 'leave' })
  assert.equal((await first.current()).data.sites.length, 0)
  assert.equal((await (await owner.team()).members()).members.length, 1)
})
await test('a customer move re-seals a local provider login and rolls back an unreadable credential without broadening access', async () => {
  const { providers, remote } = analyticsFixture()
  await using t = await local({ providers, worker: false })
  await using pg = await inspect(t)
  const { a, org } = t.fixture
  const owner = await account(t, 'owner')
  const client = await featureClient(t, 'owner')
  const secret = 'only-inside-service'
  const connect = ConnectResult.parse(
    await ok(
      await client.call('sources/connect', {
        request: randomUUID(),
        input: {
          target: remote,
          login: {
            provider: 'umami',
            auth: {
              kind: 'server',
              address: 'https://metrics.example',
              username: 'self',
              password: secret,
            },
          },
        },
      }),
    ),
  )
  assert.ok(connect.ok && connect.state.source)
  const measurement = connect.state.source.id
  const credential = async () =>
    (
      await pg.client.query<{ sealed: string; customer_id: string }>(
        'SELECT sealed,customer_id FROM data.measurement_source WHERE id=$1',
        [measurement],
      )
    ).rows[0]
  const original = await credential()
  assert.ok(original && !original.sealed.includes(secret))
  const { customerId } = await owner.change({ action: 'addCustomer', name: 'Laden' })
  assert.ok(customerId)
  await owner.change({ action: 'assign', workspaceId: a, customerId: customerId.toUpperCase() })
  const rotated = await credential()
  assert.ok(rotated && rotated.sealed !== original.sealed && !rotated.sealed.includes(secret))
  assert.equal(rotated.customer_id, customerId)
  await expectProblem(await client.call('sources/monitoring'), 403)
  const active = await featureClient(t, 'owner')
  const outcome = await ok(await active.call('sources/monitoring'))
  assert.ok(!JSON.stringify(outcome).includes(secret))
  await pg.client.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [measurement])
  assert.equal(
    (await active.call('sources/refresh', { id: measurement, feature: 'monitoring', automatic: false }))
      .status,
    200,
  )
  const team = await owner.team()
  assert.equal((await team.view()).sites.find((site) => site.workspaceId === a)?.customerId, customerId)
  await pg.client.query("UPDATE data.measurement_source SET sealed=repeat('a',90) WHERE id=$1", [
    measurement,
  ])
  await expectProblem(await team.command({ action: 'assign', workspaceId: a, customerId: null }), 409)
  assert.equal((await credential())?.customer_id, customerId)
  assert.equal((await owner.team()).org.revision, team.org.revision)
  assert.equal(
    (
      await pg.client.query<{ customer_id: string }>(
        'SELECT customer_id FROM app.workspace WHERE id=$1 AND organization_id=$2',
        [a, org],
      )
    ).rows[0]?.customer_id,
    customerId,
  )
})

await test('a manager losing a site cannot reuse an old private Google binding or a pending refresh', async () => {
  const { providers, property } = googleFixture()
  await using t = await local({ providers, worker: false })
  await using pg = await inspect(t)
  const owner = await account(t, 'owner')
  const { editor, a, b } = t.fixture
  const allow = (...ids: string[]) =>
    owner.change({ action: 'permissions', userId: editor.subject, permission: manage(...ids) })
  await allow(a, b)
  const manager = await featureClient(t, 'editor')
  const start = OAuthStart.parse(
    await ok(await manager.call('google/begin', { provider: 'gsc', label: 'Private', shared: false })),
  )
  const response = await manager.callback(
    new URLSearchParams({
      state: new URL(start.url).searchParams.get('state') ?? '',
      code: 'fixture-gsc',
    }),
  )
  const key = new URLSearchParams(response.headers.get('location')?.split('?')[1]).get('google')
  assert.ok(key)
  const connect = ConnectResult.parse(
    await ok(
      await manager.call('sources/connect', {
        request: randomUUID(),
        input: { target: property, login: { provider: 'gsc', account: key } },
      }),
    ),
  )
  assert.ok(connect.ok && connect.state.source)
  const id = connect.state.source.id
  await pg.client.query(
    'UPDATE data.measurement_source SET lease=gen_random_uuid(),attempted_at=$1 WHERE id=$2',
    [Date.now(), id],
  )
  await allow(b)
  const bindings = await pg.client.query('SELECT FROM data.google_binding WHERE source=$1', [id])
  assert.equal(bindings.rowCount, 0)
  assert.equal(
    (
      await pg.client.query<{ lease: string | null }>(
        'SELECT lease FROM data.measurement_source WHERE id=$1',
        [id],
      )
    ).rows[0]?.lease,
    null,
  )
  await allow(a, b)
  await expectProblem(await manager.call('sources/googleSearch'), 403)
  const current = await featureClient(t, 'editor')
  const refresh = async () =>
    expectProblem(
      await current.call('sources/refresh', { feature: 'googleSearch', id, automatic: false }),
      403,
    )
  await refresh()
  await pg.client.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [id])
  await refresh()
})
