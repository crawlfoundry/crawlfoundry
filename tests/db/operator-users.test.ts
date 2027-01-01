import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Permission } from '@crawlfoundry/contracts/organization'
import {
  operatorCreditMaximumCents,
  type OperatorUserChange,
} from '@crawlfoundry/contracts/operator-users'
import {
  policy,
  signupService,
  Fault,
  organizationService,
  spendingService,
  startAudit,
} from '@crawlfoundry/core'
import { operatorUserService } from '@crawlfoundry/core/operator-users'
import {
  installation,
  openDatabase,
  signup,
  listScopes,
  organizations,
  type Principal,
} from '@crawlfoundry/database'
import { euro, setup, standard, type TestSystem } from '../setup.ts'
import { delivered } from './signup-fixture.ts'
import { beforeMigration } from './before-migration.ts'

type Person = Extract<Principal, { kind: 'session' }>
const origin = 'https://seo.example'
const mailServer = `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
  VALUES('smtp.example',465,'tls','post@seo.example',1,1)`
const refused = (code: Fault['code']) => (e: unknown) => e instanceof Fault && e.code === code

async function operator(t: TestSystem) {
  const key = randomBytes(32)
  const service = operatorUserService(t.app, origin, key)
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const change = async (
    person: string,
    input: OperatorUserChange,
    by: Principal = owner,
    at?: number,
  ) => {
    const revision = at ?? (await service.user(owner, person)).revision
    return service.change(by, person, { revision, change: input })
  }
  const signIn = async (who: Person): Promise<Person> => {
    const sessionId = randomUUID()
    await t.admin.query(
      `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
       VALUES($1,$2,$3,now()+interval '2 hours',now(),now())`,
      [sessionId, randomUUID(), who.subject],
    )
    return { ...who, sessionId }
  }
  const mails = async () =>
    (
      await t.admin.query<{ id: string; recipient: string; text_body: string }>(
        'SELECT id,recipient,text_body FROM app.mail_outbox ORDER BY created_at,id',
      )
    ).rows
  const sites = async (who: Principal) => (await t.app.read(who, (tx) => listScopes(tx))).length
  return { service, change, signIn, mails, sites, key }
}

await test('only the operator sees and changes people', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor, reader, other, org, foreignOrg, grant } = t.fixture
  const { service, change } = await operator(t)
  const list = await service.users(owner, { page: 1 })
  assert.equal(list.total, 4)
  assert.deepEqual(
    list.users.map((u) => [u.name, u.state, u.operator, u.organizations]),
    [
      ['Alex Jordan', 'active', false, 1],
      ['Eli Bach', 'active', false, 1],
      ['Jana Wolf', 'active', false, 1],
      ['Robin Keller', 'active', true, 1],
    ],
  )
  // A search finds names, addresses and organizations and treats wildcards as text.
  const names = async (term: string) =>
    (await service.users(owner, { term, page: 1 })).users.map((u) => u.name)
  assert.deepEqual(await names('JANA'), ['Jana Wolf'])
  assert.deepEqual(await names('other@demo'), ['Alex Jordan'])
  assert.deepEqual(await names('atelier west'), ['Alex Jordan'])
  assert.deepEqual(await names('%'), [])

  await startAudit(t.app, editor, t.fixture.a, randomUUID(), standard, euro)
  const detail = await service.user(owner, editor.subject)
  assert.partialDeepStrictEqual(detail, {
    name: 'Jana Wolf',
    state: 'active',
    sessions: 1,
    organizations: [
      { id: org, role: 'member', spending: { mode: 'unlimited' }, monthCents: 100, availableCents: 900 },
    ],
    obstacles: { block: null, delete: null, resetPassword: 'mail' },
  })
  // The server sorts, because the lists come in pages.
  const sorted = async (sort: 'name' | 'lastLoginAt' | 'monthCents', descending: boolean) =>
    (await service.users(owner, { page: 1, sort, descending })).users.map((u) => u.name)
  assert.deepEqual(await sorted('name', true), ['Robin Keller', 'Jana Wolf', 'Eli Bach', 'Alex Jordan'])
  assert.deepEqual(await sorted('monthCents', true), [
    'Jana Wolf',
    'Alex Jordan',
    'Eli Bach',
    'Robin Keller',
  ])
  assert.equal((await sorted('monthCents', false)).at(-1), 'Jana Wolf')
  await t.admin.query(
    'UPDATE app.account_state SET last_login_at=CASE user_id WHEN $1 THEN NULL WHEN $2 THEN 9 ELSE 5 END',
    [owner.subject, reader.subject],
  )
  assert.deepEqual(await sorted('lastLoginAt', true), [
    'Eli Bach',
    'Alex Jordan',
    'Jana Wolf',
    'Robin Keller',
  ])
  assert.deepEqual(await sorted('lastLoginAt', false), [
    'Alex Jordan',
    'Jana Wolf',
    'Eli Bach',
    'Robin Keller',
  ])
  const teams = await service.organizations(owner, { page: 1, sort: 'monthCents', descending: true })
  assert.deepEqual(
    teams.organizations.map((o) => [o.id, o.ownerId, o.monthCents]),
    [
      [org, owner.subject, 100],
      [foreignOrg, other.subject, 0],
    ],
  )
  for (const sort of ['members', 'monthCents', 'availableCents'] as const) {
    const [up, down] = await Promise.all(
      [false, true].map((descending) => service.organizations(owner, { page: 1, sort, descending })),
    )
    assert.deepEqual(
      up!.organizations.map((o) => o[sort]),
      down!.organizations.map((o) => o[sort]).reverse(),
    )
  }
  assert.deepEqual((await service.user(owner, other.subject)).obstacles.delete, 'owner')
  assert.deepEqual((await service.user(owner, owner.subject)).obstacles.block, 'operator')
  await assert.rejects(service.user(owner, randomUUID()), refused('not_found'))

  // The owner of another organization and members are nobody here.
  const mcp = { ...grant.identity } as Principal
  for (const who of [editor, reader, other, mcp]) {
    await assert.rejects(service.users(who, { page: 1 }), refused('forbidden'))
    await assert.rejects(service.user(who, reader.subject), refused('forbidden'))
    await assert.rejects(service.organizations(who, { page: 1 }), refused('forbidden'))
    await assert.rejects(change(reader.subject, { action: 'endSessions' }, who))
    await assert.rejects(change(reader.subject, { action: 'block', reason: 'x' }, who))
    await assert.rejects(
      change(reader.subject, { action: 'delete', reason: 'x', email: 'reader@demo.example' }, who),
    )
    await assert.rejects(
      service.credit(who, foreignOrg, { requestId: randomUUID(), cents: 100, reason: 'x' }),
    )
  }
  assert.equal((await service.user(owner, reader.subject)).revision, 0)
  // Neither runtime role reaches the tables or the inner functions directly.
  const { rows } = await t.admin.query(`
    SELECT r.rolname,p.proname FROM pg_roles r CROSS JOIN pg_proc p
    WHERE r.rolname ~ '^cf_' AND r.rolname<>'cf_migrate' AND p.proname=ANY(ARRAY['account_open','end_access',
      'operator_target','operator_note','operator_actor','operator_permission','operator_invitation','operator_obstacle'])
      AND NOT (r.rolname='cf_auth' AND p.proname='account_open') AND has_function_privilege(r.oid,p.oid,'EXECUTE')
    UNION ALL
    SELECT r.rolname,p.proname FROM pg_roles r CROSS JOIN pg_proc p
    WHERE r.rolname ~ '^cf_' AND r.rolname NOT IN ('cf_migrate','cf_app') AND p.proname ~ '^(operator_(user|change|delete|credit|invite|organization)|reset_password|password_reset)'
      AND has_function_privilege(r.oid,p.oid,'EXECUTE')
    UNION ALL
    SELECT r.rolname,c.relname FROM pg_roles r CROSS JOIN pg_class c
    WHERE r.rolname ~ '^cf_' AND r.rolname<>'cf_migrate' AND c.oid=ANY(ARRAY['app.account_state','app.password_reset','app.operator_event']::regclass[])
      AND has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE')`)
  assert.deepEqual(rows, [])
  // The operator role is read at the time of the command.
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  await assert.rejects(service.users(owner, { page: 1 }), refused('forbidden'))
  assert.equal((await service.users(other, { page: 1 })).total, 4)
})

await test('a blocked account loses every access and spends nothing until it is unblocked', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor, other, org, a } = t.fixture
  const { service, change, signIn, sites } = await operator(t)
  const organization = organizationService(t.app, randomBytes(32))
  await t.admin.query("UPDATE billing.budget SET maximum=500 WHERE kind='member' AND subject=$1", [
    org + ':' + editor.subject,
  ])
  const accepted = await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  await t.admin.query(
    `INSERT INTO app.access_grant(id,user_id,workspace_id,organization_id,kind,client,resource,scope,token_hash,epoch,expires_at,revoked,maximum_cents)
     VALUES($1,$2,$3,$4,'api','test','https://seo.example/api/v1','audit:read',$5,$6,now()+interval '1 day',false,0)`,
    [randomUUID(), editor.subject, a, org, 'a'.repeat(64), t.epoch],
  )
  const key = {
    kind: 'api',
    digest: 'a'.repeat(64),
    client: 'test',
    resource: 'https://seo.example/api/v1',
  } as const
  assert.equal(await sites(key), 1)
  const { user } = await change(editor.subject, { action: 'block', reason: 'Verdacht auf Missbrauch' })
  assert.partialDeepStrictEqual(user, {
    state: 'blocked',
    sessions: 0,
    blocked: { by: 'Robin Keller', reason: 'Verdacht auf Missbrauch' },
    organizations: [{ spending: { mode: 'none' }, monthCents: 100 }],
    events: [{ action: 'block', actor: 'Robin Keller', reason: 'Verdacht auf Missbrauch' }],
    obstacles: { resetPassword: 'blocked' },
  })
  await assert.rejects(change(editor.subject, { action: 'block', reason: 'x' }), refused('conflict'))
  await assert.rejects(sites(key), { code: 'unauthorized' })
  // Even a session that slipped in while the block was committing is worthless.
  const late = await signIn(editor)
  await assert.rejects(sites(late), { code: 'unauthorized' })
  await assert.rejects(startAudit(t.app, late, a, randomUUID(), standard, euro))
  const scopes = await t.admin.query('SELECT FROM app.authority($1)', [editor.subject])
  assert.equal(scopes.rowCount, 0)
  // Nobody in the organization can hand the money back meanwhile.
  for (const spending of [
    { mode: 'unlimited' },
    { mode: 'none' },
    { mode: 'limited', maximumCents: 200 },
  ] as const) {
    const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const by = { ...owner, expectedAccess: info.accessRevision }
    await organization.change(by, org, {
      revision: info.revision,
      change: { action: 'spending', userId: editor.subject, spending },
    })
    const blocked = await t.admin.query<{ maximum: number }>(
      "SELECT maximum FROM billing.budget WHERE kind='member' AND subject=$1",
      [org + ':' + editor.subject],
    )
    assert.deepEqual(blocked.rows, [{ maximum: 0 }])
    const { members } = await organization.team(by, org)
    assert.deepEqual(members.find((m) => m.id === editor.subject)?.spending, spending)
  }
  // The purchase accepted before the block keeps its reservation.
  const running = await t.admin.query('SELECT status FROM jobs.operation WHERE id=$1', [
    accepted.operationId,
  ])
  assert.deepEqual(running.rows, [{ status: 'queued' }])

  await change(editor.subject, { action: 'unblock', reason: 'Geklärt' })
  await assert.rejects(sites(late), { code: 'unauthorized' })
  const back = await signIn(editor)
  assert.equal(await sites(back), 1)
  // The last decision of the organization counts, not the allowance from before the block.
  assert.deepEqual((await service.user(owner, editor.subject)).organizations[0]?.spending, {
    mode: 'limited',
    maximumCents: 200,
  })
  await assert.rejects(sites(key), { code: 'unauthorized' })
  // The operator cannot lock themselves out. Owners can be blocked.
  await assert.rejects(change(owner.subject, { action: 'block', reason: 'x' }), refused('forbidden'))
  await change(other.subject, { action: 'block', reason: 'Zahlungsbetrug' })
  assert.equal((await service.users(owner, { state: 'blocked', page: 1 })).total, 1)
})

await test('a blocked person cannot come back through an invitation of their own', async () => {
  await using t = await setup()
  const { owner, editor, org } = t.fixture
  const { service, change } = await operator(t)
  const organization = organizationService(t.app, randomBytes(32))
  await t.admin.query(
    "UPDATE app.membership SET role='admin',level='manage',scope='all' WHERE user_id=$1",
    [editor.subject],
  )
  const info = await t.app.read(editor, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const { invitation } = await organization.change(
    { ...editor, expectedAccess: info.accessRevision },
    org,
    {
      revision: info.revision,
      change: {
        action: 'invite',
        email: 'zweit@demo.example',
        permission: { role: 'member', level: 'edit', scope: 'all', targets: [], billing: false },
      },
    },
  )
  assert.ok(invitation)
  const { token } = invitation
  assert.equal((await organization.preview(undefined, token)).mode, 'guest')
  const { rows } = await t.admin.query<{ row: unknown }>(
    'SELECT row_to_json(i) AS row FROM app.invitation i',
  )
  const { organizations: before } = await service.user(owner, editor.subject)

  await change(editor.subject, { action: 'block', reason: 'Verdacht auf Missbrauch' })
  assert.equal((await t.admin.query('SELECT FROM app.invitation')).rowCount, 0)
  const seen = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(seen)
  const { events } = await organization.activity(
    { ...owner, expectedAccess: seen.accessRevision },
    org,
    1,
  )
  assert.ok(events.some((e) => e.action === 'revoke' && e.target === 'zweit@demo.example'))
  // Nor through one that was written at the same moment as the block.
  await t.admin.query(
    'INSERT INTO app.invitation SELECT * FROM json_populate_record(NULL::app.invitation,$1)',
    [rows[0]!.row],
  )
  await assert.rejects(organization.preview(undefined, token), refused('not_found'))
  await assert.rejects(
    organization.register({ token, name: 'Zweite Adresse', password: 'ein langes Passwort' }, () =>
      Promise.resolve('0'.repeat(64)),
    ),
  )
  // What nobody changed meanwhile comes back.
  await change(editor.subject, { action: 'unblock', reason: 'Geklärt' })
  assert.deepEqual((await service.user(owner, editor.subject)).organizations, before)
})

await test('a person who is removed while blocked does not get the allowance back', async () => {
  await using t = await setup()
  const { owner, editor, reader, org } = t.fixture
  const { service, change } = await operator(t)
  await change(editor.subject, { action: 'block', reason: 'x' })
  await change(reader.subject, { action: 'block', reason: 'x' })
  await t.admin.query('UPDATE app.membership SET active=false,billing=false WHERE user_id=$1', [
    editor.subject,
  ])
  await t.admin.query(
    "UPDATE app.membership SET role='owner',level='manage',scope='all',billing=true WHERE user_id=$1",
    [reader.subject],
  )
  await change(editor.subject, { action: 'unblock', reason: 'x' })
  await change(reader.subject, { action: 'unblock', reason: 'x' })
  assert.deepEqual((await service.user(owner, editor.subject)).organizations, [])
  const rows = await t.admin.query(
    "SELECT maximum FROM billing.budget WHERE kind='member' AND subject IN ($1,$2) ORDER BY maximum",
    [org + ':' + editor.subject, org + ':' + reader.subject],
  )
  assert.deepEqual(rows.rows, [{ maximum: 0 }, { maximum: 2147483647 }])
})

await test('a mailed link sets a new password once', async () => {
  await using t = await setup({ passwordHash: 'a'.repeat(100) })
  const { owner, editor } = t.fixture
  const { service, change, mails, signIn } = await operator(t)
  const hash = (value: string) => Promise.resolve(value.length.toString(16).padStart(100, 'b'))
  await assert.rejects(change(editor.subject, { action: 'resetPassword' }), refused('mail_unavailable'))
  assert.equal((await service.user(owner, editor.subject)).revision, 0)
  await t.admin.query(mailServer)
  await t.admin.query("INSERT INTO app.appearance(user_id,locale,theme) VALUES($1,'de','dark')", [
    editor.subject,
  ])
  const answer = await change(editor.subject, { action: 'resetPassword' })
  const [mail] = await mails()
  assert.equal(mail?.recipient, 'editor@demo.example')
  assert.match(mail.text_body, /Passwort vergessen/)
  assert.doesNotMatch(mail.text_body, /Forgot password|#|\d{6}/)
  assert.equal((await t.admin.query('SELECT FROM app.password_reset')).rowCount, 0)
  // Outstanding links from the previous release can still be redeemed.
  const legacy = async () => {
    const token = randomBytes(32).toString('base64url')
    await t.admin.query(
      `INSERT INTO app.password_reset(user_id,token_hash,epoch,created_at,expires_at)
       VALUES($1,encode(sha256($2::bytea),'hex'),$3,1,9999999999999)`,
      [editor.subject, token, t.epoch],
    )
    return token
  }
  const token = await legacy()
  // The operator's answer and the stored row do not lead to the link.
  assert.ok(!JSON.stringify(answer).includes(token))
  const stored = await t.admin.query('SELECT row_to_json(r)::text AS row FROM app.password_reset r')
  assert.ok(!JSON.stringify(stored.rows).includes(token))
  await assert.rejects(change(editor.subject, { action: 'resetPassword' }), refused('rate_limited'))
  assert.equal((await service.user(owner, editor.subject)).sessions, 1)

  await assert.rejects(
    service.reset({ token: 'x'.repeat(43), password: 'ein neues Passwort' }, hash),
    refused('not_found'),
  )
  assert.deepEqual(await service.reset({ token, password: 'ein neues Passwort' }, hash), { ok: true })
  const saved = await t.admin.query<{ password: string }>(
    'SELECT password FROM auth.account WHERE "userId"=$1',
    [editor.subject],
  )
  assert.equal(saved.rows[0]?.password, await hash('ein neues Passwort'))
  const after = await service.user(owner, editor.subject)
  assert.equal(after.sessions, 0)
  assert.deepEqual(after.events.map((e) => [e.action, e.actor]).sort(), [
    ['passwordSet', 'Jana Wolf'],
    ['resetPassword', 'Robin Keller'],
  ])
  await assert.rejects(
    service.reset({ token, password: 'noch ein Passwort' }, hash),
    refused('not_found'),
  )

  // An expired link and one of a person who was blocked meanwhile are worthless.
  for (const spoil of [
    () => t.admin.query('UPDATE app.password_reset SET created_at=1,expires_at=2'),
    () => change(editor.subject, { action: 'block', reason: 'x' }),
  ]) {
    await t.admin.query('DELETE FROM app.password_reset')
    const fresh = await legacy()
    assert.ok(fresh)
    await spoil()
    await assert.rejects(
      service.reset({ token: fresh, password: 'ein neues Passwort' }, hash),
      refused('not_found'),
    )
  }
  // Ending the operator's own sessions keeps the one in use.
  await signIn(owner)
  assert.equal((await service.user(owner, owner.subject)).sessions, 2)
  assert.equal((await change(owner.subject, { action: 'endSessions' })).user?.sessions, 1)
})

await test('deleting removes the person and keeps orders, receipts and history', async () => {
  await using t = await setup({ price: 100, passwordHash: 'a'.repeat(100) })
  const { owner, editor, other, org, a } = t.fixture
  const { service, change } = await operator(t)
  await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  const book = () =>
    t.admin.query(`SELECT (SELECT count(*)::int FROM billing.ledger_event) AS events,
      (SELECT count(*)::int FROM jobs.operation) AS jobs,
      (SELECT reserved FROM billing.wallet WHERE organization_id='${org}') AS reserved`)
  const before = (await book()).rows
  const gone = (email: string, person: string = editor.subject, at?: number) =>
    change(person, { action: 'delete', reason: 'Auf Wunsch', email }, owner, at)
  await assert.rejects(gone('jana@demo.example'), refused('conflict'))
  await assert.rejects(gone('editor@demo.example', editor.subject, 7), refused('conflict'))
  // The last owner and the operator stay.
  await assert.rejects(gone('other@demo.example', other.subject), refused('forbidden'))
  await assert.rejects(gone('owner@demo.example', owner.subject), refused('forbidden'))
  assert.deepEqual(await gone('Editor@demo.example'), { user: null })
  await assert.rejects(service.user(owner, editor.subject), refused('not_found'))
  assert.equal((await service.users(owner, { page: 1 })).total, 3)
  assert.deepEqual((await book()).rows, before)
  const left = await t.admin.query<{ name: string; email: string; access: number }>(
    `SELECT u.name,u.email,(SELECT count(*)::int FROM auth.session WHERE "userId"=u.id)+
      (SELECT count(*)::int FROM auth.account WHERE "userId"=u.id)+
      (SELECT count(*)::int FROM app.membership WHERE user_id=u.id AND active) AS access
     FROM auth."user" u WHERE u.id=$1`,
    [editor.subject],
  )
  assert.deepEqual(left.rows, [
    { name: 'Gelöschtes Konto', email: `deleted-${editor.subject}@account.invalid`, access: 0 },
  ])
  const traces = await t.admin.query(
    "SELECT FROM app.organization_event WHERE row_to_json(organization_event)::text ILIKE '%editor@demo%'",
  )
  assert.equal(traces.rowCount, 0)
  await assert.rejects(startAudit(t.app, editor, a, randomUUID(), standard, euro))
})

await test('the operator invites by mail and never lets themselves in', async () => {
  await using t = await setup()
  const { owner, other, foreignOrg, c } = t.fixture
  const { service, mails, key } = await operator(t)
  const organization = organizationService(t.app, randomBytes(32))
  const permission: Permission = {
    role: 'member',
    level: 'edit',
    scope: 'site',
    targets: [c],
    billing: false,
  }
  const input = { organizationId: foreignOrg, email: 'neu@demo.example', permission } as const
  await assert.rejects(service.invite(owner, input), refused('mail_unavailable'))
  await t.admin.query(mailServer)
  await assert.rejects(service.invite(other, input))
  await assert.rejects(service.invite(owner, { ...input, email: 'owner@demo.example' }))
  // A website of another organization is no target here.
  await assert.rejects(
    service.invite(owner, { ...input, permission: { ...permission, targets: [t.fixture.a] } }),
  )
  await assert.rejects(
    service.invite(owner, { ...input, email: 'other@demo.example' }),
    refused('duplicate'),
  )
  await service.invite(owner, { ...input, spending: { mode: 'limited', maximumCents: 700 } }, 'de')
  await assert.rejects(service.invite(owner, input), refused('duplicate'))
  const [mail] = await mails()
  assert.doesNotMatch(mail!.text_body, /invite#/)
  const text = await delivered(t, key, mail!.id)
  assert.match(text, /Du wurdest eingeladen/)
  assert.doesNotMatch(text, /You have been invited/)
  const token = /https:\/\/seo\.example\/invite#([A-Za-z0-9_-]{43})/.exec(text)?.[1]
  assert.ok(token)
  // The organization sees the invitation and who sent it.
  const info = await t.app.read(other, (tx) => organizations.info(tx, foreignOrg))
  assert.ok(info)
  const there = { ...other, expectedAccess: info.accessRevision }
  assert.deepEqual(
    (await organization.team(there, foreignOrg)).invitations.map((i) => i.email),
    ['neu@demo.example'],
  )
  const events = (await organization.activity(there, foreignOrg, 1)).events
  assert.ok(events.some((e) => e.action === 'invite' && e.actor === 'Robin Keller'))
  // Another customer for the website leaves the operator's invitation alone.
  const customerId = randomUUID()
  await t.admin.query("INSERT INTO app.customer(id,organization_id,name) VALUES($1,$2,'Kunde')", [
    customerId,
    foreignOrg,
  ])
  const now = await t.app.read(other, (tx) => organizations.info(tx, foreignOrg))
  assert.ok(now)
  await organization.change({ ...other, expectedAccess: now.accessRevision }, foreignOrg, {
    revision: now.revision,
    change: { action: 'assign', workspaceId: c, customerId },
  })
  assert.equal((await organization.preview(undefined, token)).mode, 'guest')
  await organization.register({ token, name: 'Nora Neu', password: 'ein langes Passwort' }, () =>
    Promise.resolve('0'.repeat(64)),
  )
  const joined = await service.users(owner, { term: 'nora', page: 1 })
  assert.deepEqual((await service.user(owner, joined.users[0]!.id)).organizations[0]?.spending, {
    mode: 'limited',
    maximumCents: 700,
  })
  // A link stops working when the operator changes.
  await service.invite(owner, { ...input, email: 'spaet@demo.example' })
  const late = /#([A-Za-z0-9_-]{43})/.exec(await delivered(t, key, (await mails()).at(-1)!.id))![1]!
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
  await assert.rejects(organization.preview(undefined, late), refused('not_found'))
})

await test('credit goes to the organization once and has no daily share', async () => {
  await using t = await setup({ price: 100 })
  const { owner, org, foreignOrg, a } = t.fixture
  const { service } = await operator(t)
  await t.admin.query('UPDATE billing.wallet SET price=1000 WHERE organization_id=$1', [org])
  const listed = await service.organizations(owner, { term: 'nord', page: 1 })
  assert.deepEqual(listed.organizations, [
    {
      id: org,
      name: 'Studio Nord',
      owner: 'Robin Keller',
      ownerId: owner.subject,
      members: 3,
      monthCents: 0,
      availableCents: 1000,
    },
  ])
  assert.equal(listed.credit, true)
  const requestId = randomUUID()
  const credit = { requestId, cents: 5000, reason: 'Kulanz' }
  const answers = await Promise.all(Array.from({ length: 4 }, () => service.credit(owner, org, credit)))
  assert.deepEqual(new Set(answers.map((x) => x.availableCents)), new Set([6000]))
  await assert.rejects(service.credit(owner, org, { ...credit, cents: 4000 }), refused('conflict'))
  await assert.rejects(service.credit(owner, foreignOrg, credit), refused('conflict'))
  await assert.rejects(service.credit(owner, org, { ...credit, cents: 50001 }))
  await assert.rejects(service.credit(owner, org, { ...credit, requestId: randomUUID(), cents: 50001 }))
  const events = await t.admin.query(
    "SELECT actor,after,target FROM app.organization_event WHERE action='credit'",
  )
  assert.deepEqual(events.rows, [{ actor: owner.subject, after: '5000', target: 'Kulanz' }])
  // Six euros on one day, more than the daily share of a welcome gift.
  for (let i = 0; i < 2; i++)
    await startAudit(t.app, owner, a, randomUUID(), standard, { maximum: 1000, priceVersion: 1 })
  const state = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(state)
  const mine = await spendingService(t.app).mine({ ...owner, expectedAccess: state.accessRevision }, org)
  assert.equal(mine.usedCents, 2000)
  // The contract and the database allow the same maximum.
  const most = { requestId: randomUUID(), cents: operatorCreditMaximumCents, reason: 'Kulanz' }
  assert.equal((await service.credit(owner, org, most)).availableCents, 6000 - 2000 + most.cents)
  const { rows } = await t.admin.query<{ source: string }>(
    `SELECT pg_get_functiondef(p.oid) AS source FROM pg_proc p
     WHERE p.pronamespace='app'::regnamespace AND p.proname='operator_credit'`,
  )
  const maximum = /amount NOT BETWEEN 1 AND (\d+)/.exec(rows[0]?.source ?? '')?.[1]
  assert.equal(Number(maximum), operatorCreditMaximumCents)
})

await test('the upgrade takes the last sign-in from open sessions and changes no right', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, upgrade } = await beforeMigration(resources, 'user_administration.sql')
  await db.query('DELETE FROM auth.session WHERE "userId"=$1', [f.reader.subject])
  await db.query(
    `UPDATE auth.session SET "createdAt"=timestamptz '2026-12-01 08:00Z' WHERE "userId"=$1`,
    [f.editor.subject],
  )
  await db.query('COMMIT')
  const rights = async () =>
    (
      await db.query<{ subject: string; maximum: number }>(
        'SELECT subject,maximum FROM billing.budget ORDER BY id',
      )
    ).rows
  const before = await rights()
  await upgrade('next')
  assert.deepEqual(await rights(), before)
  const state = await db.query(
    `SELECT last_login_at::float8 AS at,revision,blocked_at,app.account_open(u.id) AS open
     FROM auth."user" u LEFT JOIN app.account_state s ON s.user_id=u.id WHERE u.id=ANY($1) ORDER BY at NULLS LAST`,
    [[f.editor.subject, f.reader.subject]],
  )
  assert.deepEqual(state.rows, [
    { at: Date.UTC(2026, 11, 1, 8), revision: 0, blocked_at: null, open: true },
    { at: null, revision: null, blocked_at: null, open: true },
  ])
})

await test('a change of the installation never starts with a shared lock on it', async () => {
  await using t = await setup()
  const { rows } = await t.admin.query<{ name: string }>(
    `SELECT oid::regprocedure::text AS name FROM pg_proc
     WHERE prosrc ~ 'app\\.operator_actor\\(\\)' AND prosrc ~ 'UPDATE app\\.installation'`,
  )
  assert.deepEqual(rows, [])
})

await test('existing installations keep automatic registration and start with a completed guide', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, epoch, urls, upgrade } = await beforeMigration(resources, '0111_guided_setup.sql')
  await db.query(
    'UPDATE app.installation SET operator_id=$1, allow_organizations=true, allow_registration=true',
    [f.owner.subject],
  )
  await db.query('COMMIT')
  await upgrade('all')
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  resources.defer(() => app.close())
  assert.equal((await app.read(f.owner, (tx) => installation.progress(tx)))?.finished, true)
  assert.equal(await app.entry(signup.registration), 'approval')
  await db.query(mailServer)
  assert.equal(await app.entry(signup.registration), 'code')
  await assert.rejects(
    app.write(f.editor, (tx) => installation.defaults(tx, { version: 0, enabled: [] })),
    { code: 'forbidden' },
  )
})

await test('signup codes use the selected language and known addresses use their own choice', async () => {
  await using t = await setup()
  const { mails, key } = await operator(t)
  await t.admin.query(mailServer)
  const { owner, editor } = t.fixture
  const service = signupService(t.app, key, origin)
  await t.admin.query('UPDATE app.installation SET allow_organizations=true')
  await service.setRegistration(owner, { chosen: 'code' })
  await t.admin.query("INSERT INTO app.appearance(user_id,locale,theme) VALUES($1,'en','dark')", [
    editor.subject,
  ])
  const send = (email: string) =>
    service.start(
      { email, language: 'de', password: 'a'.repeat(16), proof: 'checked' },
      '127.0.0.1',
      () => Promise.resolve('b'.repeat(96)),
      'en',
    )
  assert.equal((await send('neu@demo.example')).step, 'code')
  assert.equal((await send('editor@demo.example')).step, 'code')
  const [first, known] = await mails()
  assert.match(first!.text_body, /^cf-handover-v1:/)
  const text = await delivered(t, key, first!.id)
  assert.match(text, /Dein Code [0-9]{6}/)
  assert.doesNotMatch(text, /Your code/)
  assert.match(known!.text_body, /Someone tried to sign up/)
  assert.doesNotMatch(known!.text_body, /Jemand wollte/)
})
