// Archive, trash and deletion as a page uses them: over HTTP, with the session of the person.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import {
  AccountClosureResult,
  ClosureResult,
  Closures,
  OwnClosures,
} from '@crawlfoundry/contracts/closure'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { OrganizationResult, OrgView } from '@crawlfoundry/contracts/organization'
import { createApp } from '@crawlfoundry/server/app'
import { hashPassword } from '@crawlfoundry/server/auth'
import { setup, type TestSystem } from '../setup.ts'
import { switchOn } from './closure-fixture.ts'
import { cookies, sessionHeader, signIn, type Session } from './route-access-fixture.ts'

const origin = 'http://127.0.0.1:3100'
const password = randomBytes(12).toString('hex')

async function site(t: TestSystem) {
  const sessions = await signIn(t)
  await t.admin.query(`UPDATE auth.account SET password=$1 WHERE "providerId"='credential'`, [
    await hashPassword(password),
  ])
  const server = await createApp({ db: t.app, origin, auth: cookies(sessions) })
  const { org } = t.fixture
  const team = '/api/v1/organizations/' + org
  async function send(who: Session, method: string, path: string, body?: unknown, access?: string) {
    const answer = await server.app.request(
      new Request(origin + path, {
        method,
        headers: {
          host: '127.0.0.1:3100',
          origin,
          cookie: 'probe=' + who.sessionId,
          'x-crawl-session': sessionHeader(who),
          ...(access && { 'x-crawl-access': access }),
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    )
    return { status: answer.status, body: (await answer.json()) as unknown }
  }
  const dashboard = async (who: Session) =>
    Dashboard.parse((await send(who, 'GET', '/api/v1/dashboard')).body)
  const own = async (who: Session) =>
    (await dashboard(who)).directory?.organizations.find((o) => o.organizationId === org)
  async function change(who: Session, command: object) {
    const current = await own(who)
    assert.ok(current)
    const { status, body } = await send(
      who,
      'POST',
      team + '/closures',
      { revision: current.revision, change: command },
      current.accessRevision,
    )
    return status === 200 ? ClosureResult.parse(body) : status
  }
  const list = async (who: Session) =>
    Closures.parse(
      (await send(who, 'GET', team + '/closures', undefined, (await own(who))?.accessRevision)).body,
    ).items
  return {
    ...sessions,
    team,
    send,
    change,
    list,
    dashboard,
    own,
    [Symbol.asyncDispose]: () => server.close(),
  }
}

await test('a website is marked in the archive, leaves with the trash and its domain says so', async () => {
  await using t = await setup()
  await using s = await site(t)
  const { a } = t.fixture
  const target = { kind: 'site', target: a }
  const open = await s.dashboard(s.owner)
  const domain = open.sites.find((x) => x.workspaceId === a)?.domain
  assert.ok(domain)
  assert.ok(open.sites.every((x) => !x.archived))
  assert.deepEqual(await s.change(s.manager, { ...target, action: 'archive' }), {
    ok: true,
    action: 'archive',
    dueAt: null,
  })
  const marked = (await s.dashboard(s.reader)).sites.find((x) => x.workspaceId === a)
  assert.equal(marked?.archived, true)
  assert.equal(marked.canStart, false)
  assert.deepEqual(
    (await s.list(s.reader)).map((x) => [x.name, x.state, x.canRestore, x.canErase]),
    [[domain, 'archived', false, false]],
  )
  assert.equal(await s.change(s.manager, { ...target, action: 'delete', confirm: domain }), 403)
  assert.deepEqual(await s.change(s.admin, { ...target, action: 'delete', confirm: 'x' + domain }), {
    ok: false,
    issue: 'confirm',
  })
  const gone = await s.change(s.admin, { ...target, action: 'delete', confirm: domain })
  // The final deletion is switched off, so nobody names a day or offers it.
  assert.deepEqual(gone, { ok: true, action: 'delete', dueAt: null })
  assert.deepEqual(
    (await s.list(s.owner)).map((x) => [x.name, x.state, x.dueAt, x.canRestore, x.canPurge]),
    [[domain, 'scheduled', null, true, false]],
  )
  assert.notDeepEqual(await s.change(s.owner, { ...target, action: 'purge', confirm: domain }), {
    ok: true,
    action: 'purge',
    dueAt: null,
  })
  assert.equal((await s.list(s.owner)).length, 1)
  assert.ok((await s.dashboard(s.owner)).sites.every((x) => x.workspaceId !== a))
  const current = await s.own(s.owner)
  assert.ok(current)
  const again = await s.send(
    s.owner,
    'POST',
    s.team + '/change',
    { revision: current.revision, change: { action: 'addSite', domain, confirmed: true } },
    current.accessRevision,
  )
  const known = OrganizationResult.parse(again.body)
  assert.deepEqual([known.workspaceId, known.closed], [a, true])
  await s.change(s.owner, { ...target, action: 'restore' })
  assert.ok((await s.dashboard(s.owner)).sites.some((x) => x.workspaceId === a && !x.archived))
  // Switched on, the same answer names the day.
  await switchOn(t)
  const dated = await s.change(s.admin, { ...target, action: 'delete', confirm: domain })
  assert.ok(typeof dated === 'object' && dated.ok && dated.dueAt)
  assert.ok(dated.dueAt > Date.now() + 29 * 86_400_000)
  assert.deepEqual(
    (await s.list(s.owner)).map((x) => [x.dueAt, x.canPurge]),
    [[dated.dueAt, true]],
  )
})

await test('a customer goes alone and its websites stay without a customer', async () => {
  await using t = await setup()
  await using s = await site(t)
  const { customerA: customer, a } = t.fixture
  await t.admin.query(`UPDATE app.customer SET name='Kunde A' WHERE id=$1`, [customer])
  const view = async () =>
    OrgView.parse(
      (await s.send(s.owner, 'GET', s.team, undefined, (await s.own(s.owner))?.accessRevision)).body,
    )
  const target = { kind: 'customer', target: customer, confirm: 'Kunde A', action: 'delete' }
  assert.deepEqual(await s.change(s.owner, target), { ok: false, issue: 'sites' })
  // A wrong name undoes the assignments as well.
  assert.deepEqual(await s.change(s.owner, { ...target, confirm: 'Kunde', withSites: false }), {
    ok: false,
    issue: 'confirm',
  })
  assert.equal((await view()).sites.find((x) => x.workspaceId === a)?.customerId, customer)
  const gone = await s.change(s.owner, { ...target, withSites: false })
  assert.ok(typeof gone === 'object' && gone.ok)
  const after = await view()
  assert.equal(after.sites.find((x) => x.workspaceId === a)?.customerId, null)
  assert.ok(after.customers.every((x) => x.id !== customer))
})

await test('an organization needs its name and the password, and comes back from outside', async () => {
  await using t = await setup()
  await using s = await site(t)
  const name = (await s.own(s.owner))?.name
  assert.ok(name)
  const target = { kind: 'organization', target: t.fixture.org, action: 'delete', confirm: name }
  assert.equal(await s.change(s.admin, { ...target, password }), 403)
  assert.deepEqual(await s.change(s.owner, { ...target, password: 'wrong' }), {
    ok: false,
    issue: 'password',
  })
  const gone = await s.change(s.owner, { ...target, password })
  assert.ok(typeof gone === 'object' && gone.ok)
  assert.equal(await s.own(s.owner), undefined)
  const found = OwnClosures.parse((await s.send(s.owner, 'GET', '/api/v1/account/closure')).body)
  const [mine] = found.organizations
  assert.equal(mine?.name, name)
  const back = await s.send(
    s.owner,
    'POST',
    s.team + '/closures',
    {
      revision: mine.revision,
      change: { action: 'restore', kind: 'organization', target: t.fixture.org },
    },
    mine.accessRevision,
  )
  assert.deepEqual(back.body, { ok: true, action: 'restore', dueAt: null })
  assert.equal((await s.own(s.owner))?.name, name)
})

await test('an account in its period can be kept, and nothing else', async () => {
  await using t = await setup()
  await using s = await site(t)
  const path = '/api/v1/account/closure'
  const confirm = 'reader@access.example'
  const ask = async (body: object) =>
    AccountClosureResult.parse((await s.send(s.reader, 'POST', path, body)).body)
  assert.deepEqual(await ask({ action: 'delete', confirm, password: 'wrong' }), {
    ok: false,
    issue: 'password',
  })
  const { rows } = await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [
    s.owner.subject,
  ])
  const owner = await s.send(s.owner, 'POST', path, {
    action: 'delete',
    confirm: rows[0]?.email,
    password,
  })
  assert.deepEqual(owner.body, { ok: false, issue: 'owner', organizations: [t.fixture.org] })
  // The operator with an organization keeps the account as long as the installation is theirs.
  const operates = (who: Session) =>
    t.admin.query('UPDATE app.installation SET operator_id=$1', [who.subject])
  await operates(s.reader)
  assert.deepEqual(await ask({ action: 'delete', confirm, password }), { ok: false, issue: 'operator' })
  await operates(s.operator)
  const gone = await ask({ action: 'delete', confirm, password })
  assert.deepEqual(gone, { ok: true, dueAt: null })
  assert.equal((await s.send(s.reader, 'GET', path)).status, 401)
  // Signed in again. The page of the period works, every other request does not.
  await t.admin.query(
    `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
    VALUES($1,$1,$2,now()+interval '2 hours',now(),now())`,
    [s.reader.sessionId, s.reader.subject],
  )
  const own = OwnClosures.parse((await s.send(s.reader, 'GET', path)).body)
  assert.deepEqual(
    [own.session, own.accountClosed, own.accountDueAt, own.canPurge, own.organizations],
    [sessionHeader(s.reader), true, null, false, []],
  )
  for (const [method, where, body] of [
    ['GET', '/api/v1/dashboard'],
    ['GET', '/api/v1/account'],
    ['GET', '/api/v1/account/sessions'],
    ['POST', '/api/v1/account', { action: 'profile', name: 'Neu' }],
    ['POST', '/api/v1/organizations', { name: 'Neu', domain: 'neu.example' }],
    ['POST', path, { action: 'delete', confirm, password }],
    ['GET', '/api/v1/operator/closures'],
  ] as const)
    assert.equal((await s.send(s.reader, method, where, body)).status, 401, method + ' ' + where)
  // Another person keeps nothing of it.
  assert.equal((await s.send(s.editor, 'POST', path, { action: 'restore' })).status, 409)
  assert.deepEqual(await ask({ action: 'restore' }), { ok: true, dueAt: null })
  assert.ok((await s.dashboard(s.reader)).sites.length > 0)
  assert.equal((await s.send(s.reader, 'POST', path, { action: 'restore' })).status, 409)
})
