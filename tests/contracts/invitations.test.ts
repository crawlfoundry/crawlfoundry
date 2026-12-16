import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { Index } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Funds } from '@crawlfoundry/contracts/funds'
import {
  ActivityPage,
  InvitationPreview,
  OrganizationResult,
  TeamView,
  type OrganizationChange,
  type Permission,
} from '@crawlfoundry/contracts/organization'
import { local, type Local } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { expectProblem, login, readHeaders } from '../client.ts'

type Headers = Record<string, string>
const site = (t: Local, level: Permission['level'] = 'read'): Permission => ({
  role: 'member',
  scope: 'site',
  targets: [t.fixture.a],
  level,
  billing: false,
})
const finance: Permission = { role: 'member', scope: 'none', level: 'read', targets: [], billing: true }

async function post(t: Local, path: string, body: unknown, headers: Headers = {}) {
  const response = await fetch(t.origin + '/api/v1/' + path, {
    method: 'POST',
    headers: { origin: t.origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  assert.match(response.headers.get('cache-control') ?? '', /no-store/)
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  return response
}

function cookies(response: Response) {
  const value = response.headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0])
    .join('; ')
  assert.ok(value)
  return value
}

async function json(response: Response) {
  assert.equal(response.status, 200)
  return response.json() as Promise<unknown>
}

async function session(t: Local, cookie: string) {
  const dashboard = Dashboard.parse(
    await json(await fetch(t.origin + '/api/v1/dashboard', { headers: { cookie } })),
  )
  const headers = { cookie, 'X-Crawl-Session': dashboard.identity.session }
  return { dashboard, headers }
}

async function organization(t: Local, cookie: string, id = t.fixture.org) {
  const { dashboard, headers } = await session(t, cookie)
  const org = dashboard.directory?.organizations.find((item) => item.organizationId === id)
  assert.ok(org)
  const { revision } = org
  const access = { ...headers, 'X-Crawl-Access': org.accessRevision }
  const path = 'organizations/' + id + '/'
  const read = (key: string) => fetch(t.origin + '/api/v1/' + path + key, { headers: access })
  async function change(change: OrganizationChange) {
    const result = await post(t, path + 'change', { revision, change }, access)
    return OrganizationResult.parse(await json(result))
  }
  return {
    dashboard,
    org,
    read,
    change,
    team: async () => TeamView.parse(await json(await read('team'))),
  }
}

async function invite(
  t: Local,
  cookie: string,
  email: string,
  permission = site(t),
  id = t.fixture.org,
) {
  const { change } = await organization(t, cookie, id)
  const { invitation } = await change({ action: 'invite', email, permission })
  assert.ok(invitation)
  const team = await (await organization(t, cookie, id)).team()
  const item = team.invitations.find((i) => i.email === email.toLowerCase())
  assert.ok(item)
  assert.equal(item.expiresAt, invitation.expiresAt)
  assert.equal(item.expiresAt - item.createdAt, 7 * 86400000)
  assert.ok(!JSON.stringify(team).includes(invitation.token))
  return { ...invitation, id: item.id }
}

const preview = (t: Local, token: string, headers?: Headers) =>
  post(t, 'invitations/preview', { token }, headers)
const accept = (t: Local, token: string, headers?: Headers) =>
  post(t, 'invitations/accept', { token }, headers)
const register = (t: Local, token: string, password: string, headers?: Headers) =>
  post(t, 'invitations/register', { token, name: 'Mara König', password }, headers)

async function database(t: Local) {
  const client = new Client({ connectionString: t.urls.migrate })
  await client.connect()
  return { client, [Symbol.asyncDispose]: () => client.end() }
}

await test('an invitation cannot replace an existing password and only one matching session can accept the renewed link', async () => {
  await using t = await local({ worker: false })
  const owner = await login(t, 'owner')
  const active = (await session(t, owner)).headers
  const email = 'other@demo.example'
  const invitation = await invite(t, owner, email.toUpperCase())
  const { token } = invitation
  const ticket = await json(await preview(t, token))
  assert.deepEqual(ticket, {
    organization: 'Studio Nord',
    email,
    expiresAt: invitation.expiresAt,
    mode: 'login',
    permission: { role: 'member', scope: 'site', level: 'read', billing: false },
  })
  await expectProblem(await register(t, token, secret()), 403)
  await expectProblem(await accept(t, token), 403)
  await expectProblem(await preview(t, token, { cookie: owner }), 403)
  await expectProblem(await preview(t, token, readHeaders(t.fixture.apiKey)), 403)
  await expectProblem(await accept(t, token, readHeaders(t.fixture.apiKey)), 403)
  await expectProblem(await preview(t, secret().slice(0, 43)), 404)
  await expectProblem(await preview(t, token, { origin: 'https://foreign.example' }), 403)
  await expectProblem(await post(t, 'invitations/preview?extra=1', { token }), 400)
  await expectProblem(
    await post(t, 'invitations/preview', { token, organizationId: t.fixture.foreignOrg }),
    400,
  )
  await expectProblem(await preview(t, 'short'), 400)
  assert.equal(InvitationPreview.parse(await json(await preview(t, token, active))).mode, 'switch')
  await expectProblem(await accept(t, token, active), 403)
  const first = (await session(t, await login(t, 'other'))).headers
  const second = (await session(t, await login(t, 'other'))).headers
  await expectProblem(await accept(t, token, { ...first, cookie: owner }), 403)
  assert.equal(InvitationPreview.parse(await json(await preview(t, token, first))).mode, 'accept')
  const { invitation: renewed } = await (
    await organization(t, owner)
  ).change({ action: 'renew', invitationId: invitation.id })
  assert.ok(renewed && renewed.token !== token)
  await expectProblem(await preview(t, token), 404)
  await expectProblem(await accept(t, token, first), 404)
  const responses = await Promise.all(
    [first, second].map((headers) => accept(t, renewed.token, headers)),
  )
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 404])
  for (const response of responses) {
    if (response.ok) assert.deepEqual(await response.json(), { organizationId: t.fixture.org })
    else await expectProblem(response, 404)
  }
  await expectProblem(await preview(t, renewed.token), 404)
  await expectProblem(await accept(t, renewed.token, first), 404)
  const { dashboard, org } = await organization(t, second.cookie)
  assert.equal(org.billing, false)
  assert.deepEqual(dashboard.sites.map((s) => s.workspaceId).sort(), [t.fixture.a, t.fixture.c].sort())
  const after = await organization(t, owner)
  const history = ActivityPage.parse(await json(await after.read('activity/1')))
  assert.equal(history.events.filter((e) => e.action === 'join' && e.target === email).length, 1)
  assert.equal((await after.team()).invitations.length, 0)
})

await test('registration creates one credential for the invited address, limits client and finance access and never stores the link', async () => {
  await using t = await local({ worker: false })
  await using connection = await database(t)
  const { client } = connection
  const owner = await login(t, 'owner')
  const active = (await session(t, owner)).headers
  const email = 'client@agency.example'
  const { token, id } = await invite(t, owner, email, site(t, 'customer'))
  const digest = createHash('sha256').update(token).digest('hex')
  const previewed = InvitationPreview.parse(await json(await preview(t, token)))
  assert.equal(previewed.mode, 'register')
  assert.equal(previewed.permission.level, 'customer')
  assert.equal(InvitationPreview.parse(await json(await preview(t, token, active))).mode, 'switch')
  const stored = await client.query<{ token_hash: string; row: string }>(
    'SELECT i.token_hash,row_to_json(i)::text AS row FROM app.invitation i WHERE i.id=$1',
    [id],
  )
  assert.ok(stored.rows[0]?.token_hash === digest && !stored.rows[0].row.includes(token))
  const current = await organization(t, owner)
  const history = await json(await current.read('activity/1'))
  const publicData = JSON.stringify([history, await current.team(), previewed])
  assert.ok(!publicData.includes(token) && !publicData.includes(digest))
  const passwords = [secret(), secret()]
  await expectProblem(await register(t, token, 'short'), 400)
  await expectProblem(
    await post(t, 'invitations/register', {
      token,
      name: 'Mara',
      password: secret(),
      email: 'another@agency.example',
    }),
    400,
  )
  await expectProblem(await register(t, token, secret(), active), 403)
  await expectProblem(await register(t, token, secret(), readHeaders(t.fixture.apiKey)), 403)
  await expectProblem(await register(t, token, secret(), { cookie: owner }), 403)
  const attempts = await Promise.all(passwords.map((password) => register(t, token, password)))
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 404])
  for (const [index, response] of attempts.entries()) {
    const login = await post(t, 'login', { email, password: passwords[index] })
    if (!response.ok) {
      assert.equal(response.headers.getSetCookie().length, 0)
      await expectProblem(response, 404)
      await expectProblem(login, 401)
      continue
    }
    assert.deepEqual(await response.json(), { organizationId: t.fixture.org })
    assert.equal(login.status, 200)
    const joined = await organization(t, cookies(response))
    const again = await organization(t, cookies(login))
    assert.equal(again.dashboard.identity.subject, joined.dashboard.identity.subject)
    assert.equal(joined.dashboard.identity.name, 'Mara König')
    assert.equal(joined.org.level, 'customer')
    assert.equal(joined.org.billing, false)
    assert.deepEqual(joined.dashboard.sites, [])
    assert.equal(joined.dashboard.directory?.organizations.length, 1)
    for (const route of ['team', 'activity/1', 'funds'])
      await expectProblem(await joined.read(route), 403)
  }
  await expectProblem(await preview(t, token), 404)
  await expectProblem(await register(t, token, secret()), 404)
  const accounts = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM auth."user" u JOIN auth.account a ON a."userId"=u.id JOIN app.assignment s ON s.user_id=u.id WHERE u.email=$1 AND s.organization_id=$2 AND s.target=$3`,
    [email, t.fixture.org, t.fixture.a],
  )
  assert.equal(accounts.rows[0]?.n, 1)
  const billing = await invite(t, owner, 'finance@agency.example', finance)
  const registered = await register(t, billing.token, secret())
  assert.deepEqual(await json(registered), { organizationId: t.fixture.org })
  const joined = await organization(t, cookies(registered))
  assert.equal(joined.org.scope, 'none')
  assert.equal(joined.org.billing, true)
  assert.deepEqual(joined.dashboard.sites, [])
  const funds = Funds.parse(await json(await joined.read('funds')))
  assert.equal(funds.organizationId, t.fixture.org)
  const own = await joined.team()
  assert.deepEqual(
    own.members.map((m) => m.id),
    [joined.dashboard.identity.subject],
  )
  assert.deepEqual(own.invitations, [])
  await expectProblem(await joined.read('activity/1'), 403)
})

await test('expiry, revocation, recovery and a blocked or demoted issuer invalidate invitation previews and joins', async () => {
  await using t = await local({ worker: false })
  await using connection = await database(t)
  const { client } = connection
  const owner = await login(t, 'owner')
  const manager = await login(t, 'reader')
  const other = (await session(t, await login(t, 'other'))).headers
  const email = 'other@demo.example'
  async function rejected(token: string) {
    await expectProblem(await preview(t, token), 404)
    await expectProblem(await accept(t, token, other), 404)
  }
  const issued = await invite(t, owner, email)
  await client.query('UPDATE app.invitation SET created_at=1,expires_at=2 WHERE id=$1', [issued.id])
  await rejected(issued.token)
  const { invitation } = await (
    await organization(t, owner)
  ).change({ action: 'renew', invitationId: issued.id })
  assert.ok(invitation)
  assert.equal(
    InvitationPreview.parse(await json(await preview(t, invitation.token, other))).mode,
    'accept',
  )
  await (await organization(t, owner)).change({ action: 'revoke', invitationId: issued.id })
  await rejected(invitation.token)
  const grant = async (level: 'manage' | 'read') =>
    (await organization(t, owner)).change({
      action: 'permissions',
      userId: t.fixture.reader.subject,
      permission: site(t, level),
    })
  await grant('manage')
  const delegated = await invite(t, manager, email)
  await grant('read')
  await rejected(delegated.token)
  await grant('manage')
  await rejected(delegated.token)
  const disabled = await invite(t, manager, email)
  const active = (value: boolean) =>
    client.query('UPDATE app.membership SET active=$1 WHERE organization_id=$2 AND user_id=$3', [
      value,
      t.fixture.org,
      t.fixture.reader.subject,
    ])
  await active(false)
  await rejected(disabled.token)
  await active(true)
  await rejected(disabled.token)
  const restore = await invite(t, owner, 'archived@agency.example')
  await client.query('UPDATE app.invitation SET epoch=gen_random_uuid() WHERE id=$1', [restore.id])
  await expectProblem(await preview(t, restore.token), 404)
  await expectProblem(await register(t, restore.token, secret()), 404)
  assert.deepEqual(
    (await session(t, other.cookie)).dashboard.sites.map((s) => s.workspaceId),
    [t.fixture.c],
  )
  const { rowCount } = await client.query('SELECT FROM auth."user" WHERE email=$1', [
    'archived@agency.example',
  ])
  assert.equal(rowCount, 0)
})

await test('two organizations inviting the same new address cannot race to create a second account or silently merge memberships', async () => {
  await using t = await local({ worker: false })
  const owner = await login(t, 'owner')
  const other = await login(t, 'other')
  const email = 'shared@invites.example'
  const candidates = [
    { org: t.fixture.org, token: (await invite(t, owner, email)).token, password: secret() },
    {
      org: t.fixture.foreignOrg,
      token: (await invite(t, other, email, finance, t.fixture.foreignOrg)).token,
      password: secret(),
    },
  ]
  const attempts = await Promise.all(
    candidates.map(async (candidate) => ({
      ...candidate,
      response: await register(t, candidate.token, candidate.password),
    })),
  )
  const accepted = attempts.find((a) => a.response.ok)
  const declined = attempts.find((a) => !a.response.ok)
  assert.ok(accepted && declined)
  assert.deepEqual(await accepted.response.json(), { organizationId: accepted.org })
  // A losing request can see an existing account before hashing or lose the insert once hashing is complete.
  await expectProblem(declined.response, declined.response.status === 403 ? 403 : 404)
  assert.equal(declined.response.headers.getSetCookie().length, 0)
  await expectProblem(await post(t, 'login', { email, password: declined.password }), 401)
  const cookie = cookies(accepted.response)
  const { dashboard, headers } = await session(t, cookie)
  assert.deepEqual(
    dashboard.directory?.organizations.map((o) => o.organizationId),
    [accepted.org],
  )
  assert.equal(InvitationPreview.parse(await json(await preview(t, declined.token))).mode, 'login')
  assert.equal(
    InvitationPreview.parse(await json(await preview(t, declined.token, headers))).mode,
    'accept',
  )
  assert.deepEqual(await json(await accept(t, declined.token, headers)), {
    organizationId: declined.org,
  })
  const complete = await session(t, cookie)
  assert.equal(complete.dashboard.identity.subject, dashboard.identity.subject)
  assert.deepEqual(
    complete.dashboard.directory?.organizations.map((o) => o.organizationId).sort(),
    [t.fixture.org, t.fixture.foreignOrg].sort(),
  )
})

await test('leaving and accepting a fresh invitation cannot restore the old report byline', async () => {
  await using t = await local({ worker: false })
  const owner = await login(t, 'owner')
  const writer = await featureClient(t, 'editor')
  const team = await (await organization(t, owner)).team()
  const member = team.members.find((m) => m.id === writer.data.identity.subject)
  assert.ok(member)
  const manager = await featureClient(t, 'owner')
  const byline = async () =>
    Index.parse(
      await ok(await manager.call('documents/browse', { kind: 'report', reportStatus: 'all', page: 1 })),
    ).items[0]?.author
  const revision = async () =>
    (await manager.dashboard()).sites.find((s) => s.workspaceId === t.fixture.a)?.revision
  await ok(
    await writer.call('documents/save', {
      id: crypto.randomUUID(),
      title: 'Rückblick',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'report',
        period: { from: '2026-03-01', to: '2026-03-02' },
        intro: 'Team',
        sections: [{ heading: 'Audit', date: '2026-03-02', text: 'Prüfung', source: 'Report' }],
      },
    }),
  )
  const before = await revision()
  assert.equal(await byline(), member.name)
  await (await organization(t, owner)).change({ action: 'remove', userId: member.id })
  assert.notEqual(await revision(), before)
  assert.equal(await byline(), undefined)
  const { token } = await invite(t, owner, member.email, site(t, 'edit'))
  const again = await session(t, await login(t, 'editor'))
  await json(await accept(t, token, again.headers))
  assert.equal(await byline(), undefined)
  const rejoined = await featureClient(t, 'editor')
  const list = Index.parse(
    await ok(await rejoined.call('documents/browse', { kind: 'report', reportStatus: 'all', page: 1 })),
  )
  assert.equal(list.items.length, 1)
  assert.equal(list.items[0]?.author, undefined)
})
