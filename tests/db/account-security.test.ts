import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { AccountChange } from '@crawlfoundry/contracts/account'
import type { OrganizationChange, Permission } from '@crawlfoundry/contracts/organization'
import {
  changeAccount,
  confirmEmail,
  Fault,
  organizationService,
  personalAccount,
  personalSessions,
} from '@crawlfoundry/core'
import { operatorUserService } from '@crawlfoundry/core/operator-users'
import { organizations, type Principal } from '@crawlfoundry/database'
import { delivered } from './signup-fixture.ts'
import { setup, type TestSystem } from '../setup.ts'

type Person = Extract<Principal, { kind: 'session' }>
const origin = 'https://seo.example'
const password = 'a'.repeat(100)
const refused = (code: Fault['code']) => (e: unknown) => e instanceof Fault && e.code === code
const passwords = {
  verifyPassword: ({ password: given }: { password: string }) =>
    Promise.resolve(given === 'richtiges Passwort'),
  hashPassword: () => Promise.resolve('c'.repeat(100)),
}

await test('only the signed-in member controls their alert mail', async () => {
  await using t = await setup()
  const { owner, reader } = t.fixture
  const stop = { action: 'alertMail', enabled: false } as const
  const result = await changeAccount(t.app, reader, stop, false, passwords)
  assert.ok(result.ok && result.account.alertsOff)
  assert.equal((await personalAccount(t.app, owner, false)).alertsOff, undefined)
  const resume = await changeAccount(t.app, reader, { ...stop, enabled: true }, false, passwords)
  assert.ok(resume.ok && resume.account.alertsOff === undefined)
  await assert.rejects(
    changeAccount(
      t.app,
      { kind: 'api', digest: 'x', client: 'x', resource: 'x' },
      stop,
      false,
      passwords,
    ),
    refused('forbidden'),
  )
})

function tools(t: TestSystem) {
  const key = randomBytes(32)
  const change = (who: Principal, input: AccountChange, demo = false) =>
    changeAccount(t.app, who, input, demo, passwords, key)
  const email = (who: Principal, address: string, current = 'richtiges Passwort') =>
    change(who, { action: 'email', email: address, current })
  const mails = async () =>
    (
      await t.admin.query<{ id: string; recipient: string; text_body: string }>(
        'SELECT id,recipient,text_body FROM app.mail_outbox ORDER BY created_at,id',
      )
    ).rows
  const token = async (path: string, to: string) => {
    const found = (await mails()).filter((m) => m.recipient === to).at(-1)
    assert.ok(found)
    assert.match(found.text_body, /^cf-handover-v1:/)
    const text = await delivered(t, key, found.id)
    const value = (
      path === 'email' ? /\b(\d{6})\b/ : /https:\/\/seo\.example\/invite#([A-Za-z0-9_-]{43})/
    ).exec(text)?.[1]
    assert.ok(value)
    assert.ok(!found.text_body.includes(value))
    return value
  }
  const signIn = async (who: Person, agent: string | null = null): Promise<Person> => {
    const sessionId = randomUUID()
    await t.admin.query(
      `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt","userAgent","ipAddress")
       VALUES($1,$2,$3,now()+interval '2 hours',now(),now(),$4,'203.0.113.9')`,
      [sessionId, randomUUID(), who.subject, agent],
    )
    return { ...who, sessionId }
  }
  const mailServer = () =>
    t.admin.query(`INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
      VALUES('smtp.example',465,'tls','post@seo.example',1,1)`)
  // A minute passes for the pause between two mails.
  const later = () =>
    t.admin.query(
      "UPDATE app.email_change SET created_at=created_at-60001; DELETE FROM app.attempt_limit WHERE kind='mail_minute'",
    )
  const address = async (who: Person) =>
    (await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [who.subject]))
      .rows[0]?.email
  const confirm = (who: Principal, code: string) => change(who, { action: 'confirmEmail', code })
  return { change, email, mails, token, signIn, mailServer, later, address, confirm, key }
}

await test('a person ends one of their own sessions and no other', async () => {
  await using t = await setup({ passwordHash: password })
  const { editor, reader, owner, grant } = t.fixture
  const { change, signIn } = tools(t)
  const agent = 'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0'
  const second = await signIn(editor, agent)
  const third = await signIn(editor)
  const { sessions } = await personalSessions(t.app, editor)
  assert.deepEqual(
    sessions.map((s) => s.current),
    [true, false, false],
  )
  const text = JSON.stringify(sessions)
  for (const secret of [editor.sessionId, second.sessionId, '203.0.113.9', 'Mozilla'])
    assert.ok(!text.includes(secret))
  const linux = sessions.find((s) => s.device.system === 'linux')
  assert.equal(linux?.device.browser, 'firefox')

  // A handle of somebody else, the own session and an unknown one end nothing.
  const foreign = (await personalSessions(t.app, reader)).sessions[0]!.id
  for (const id of [foreign, sessions[0]!.id, '0'.repeat(64)])
    assert.deepEqual(await change(editor, { action: 'endSession', id }), {
      ok: false,
      issue: 'conflict',
    })
  assert.equal((await personalSessions(t.app, reader)).sessions.length, 1)

  const ended = await change(editor, { action: 'endSession', id: linux.id })
  assert.ok(ended.ok && ended.account.otherSessions === 1)
  await assert.rejects(personalSessions(t.app, second))
  assert.equal((await personalSessions(t.app, third)).sessions.length, 2)
  await assert.rejects(personalSessions(t.app, grant.identity), refused('forbidden'))

  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { events } = await operatorUserService(t.app, origin).user(owner, editor.subject)
  assert.deepEqual(
    events.map((e) => [e.action, e.actor]),
    [['endSession', (await personalAccount(t.app, editor, false)).name]],
  )
  // Somebody who left has no account page any more.
  await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [editor.subject])
  await assert.rejects(change(third, { action: 'endSession', id: sessions[0]!.id }))
})

await test('only the requesting session can confirm the address by code', async () => {
  await using t = await setup({ passwordHash: password })
  const { editor, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { change, email, mails, token, mailServer, later, address, confirm, signIn } = tools(t)
  const next = 'neu@studio.example'
  assert.equal((await personalAccount(t.app, editor, false)).mail, false)
  await assert.rejects(email(editor, next), refused('mail_unavailable'))
  await mailServer()
  assert.equal((await personalAccount(t.app, editor, false)).mail, true)
  await assert.rejects(
    change(editor, { action: 'email', email: next, current: 'richtiges Passwort' }, true),
    refused('forbidden'),
  )
  assert.deepEqual(await email(editor, next, 'falsch'), { ok: false, issue: 'current' })
  assert.deepEqual(await email(editor, 'editor@demo.example'), { ok: false, issue: 'same' })
  assert.equal((await mails()).length, 0)

  const asked = await email(editor, next)
  assert.ok(asked.ok)
  assert.equal(asked.account.email, 'editor@demo.example')
  assert.equal(asked.account.pendingEmail?.email, next)
  await t.admin.query('UPDATE app.email_change SET created_at=created_at-30000 WHERE user_id=$1', [
    editor.subject,
  ])
  await assert.rejects(
    email(editor, 'andere@studio.example'),
    (error: unknown) =>
      refused('rate_limited')(error) && error instanceof Fault && (error.details.retryAfter ?? 60) <= 30,
  )
  const link = await token('email', next)
  const stored = await t.admin.query('SELECT row_to_json(c)::text AS row FROM app.email_change c')
  assert.ok(!JSON.stringify([stored.rows, asked]).includes(link))
  await assert.rejects(confirmEmail(t.app, { token: 'x'.repeat(43) }), refused('not_found'))

  // A reset link in the old mailbox ends with the address.
  await t.admin.query(
    `INSERT INTO app.password_reset(user_id,token_hash,epoch,created_at,expires_at)
     SELECT $1,$2,epoch,1,9999999999999 FROM app.email_change`,
    [editor.subject, '1'.repeat(64)],
  )
  assert.deepEqual(await confirm(await signIn(editor), link), { ok: false, issue: 'code' })
  assert.deepEqual(await confirm(t.fixture.other, link), { ok: false, issue: 'code' })
  assert.equal((await confirm(editor, link)).ok, true)
  const after = await personalAccount(t.app, editor, false)
  assert.equal(after.email, next)
  assert.equal(after.pendingEmail, undefined)
  assert.equal((await t.admin.query('SELECT FROM app.password_reset')).rowCount, 0)
  const notice = (await mails()).filter((m) => m.recipient === 'editor@demo.example')
  assert.equal(notice.length, 1)
  assert.ok(!notice[0]!.text_body.includes(next))
  assert.deepEqual(await confirm(editor, link), { ok: false, issue: 'code' })
  const { events } = await operatorUserService(t.app, origin).user(owner, editor.subject)
  assert.deepEqual(
    events.map((e) => e.action),
    ['changeEmail'],
  )

  await later()
  assert.ok((await email(editor, 'limit@studio.example')).ok)
  const spent = await token('email', 'limit@studio.example')
  for (let i = 0; i < 3; i++)
    assert.equal((await confirm(editor, spent === '111111' ? '222222' : '111111')).ok, false)
  assert.equal((await confirm(editor, spent)).ok, false)

  await later()
  assert.ok((await email(editor, 'wechsel@example.org')).ok)
  assert.equal((await confirm(editor, await token('email', 'wechsel@example.org'))).ok, true)
  assert.ok((await email(t.fixture.reader, 'limit+alias@studio.example')).ok)
  assert.equal(
    (await confirm(t.fixture.reader, await token('email', 'limit+alias@studio.example'))).ok,
    true,
  )

  // Expiry, cancellation and password changes invalidate the code.
  for (const spoil of [
    () => t.admin.query('UPDATE app.email_change SET created_at=1,expires_at=2'),
    () => change(editor, { action: 'cancelEmail' }),
    async () => {
      await t.admin.query(
        `INSERT INTO app.password_reset(user_id,token_hash,code_hash,epoch,created_at,expires_at)
         SELECT $1,$2,$3,epoch,1,9999999999999 FROM app.installation`,
        [editor.subject, 'a'.repeat(64), 'b'.repeat(64)],
      )
      await change(editor, {
        action: 'password',
        current: 'richtiges Passwort',
        password: 'ein neues Passwort',
      })
      assert.equal(
        (await t.admin.query('SELECT FROM app.password_reset WHERE user_id=$1', [editor.subject]))
          .rowCount,
        0,
      )
    },
  ]) {
    await later()
    assert.ok((await email(editor, 'dritte@studio.example')).ok)
    const fresh = await token('email', 'dritte@studio.example')
    await spoil()
    assert.equal((await personalAccount(t.app, editor, false)).pendingEmail, undefined)
    assert.equal((await confirm(editor, fresh)).ok, false)
  }
  assert.equal(await address(editor), 'wechsel@example.org')
})

await test('an address in use stays with its owner and is not revealed', async () => {
  await using t = await setup({ passwordHash: password })
  const { editor, reader, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { email, mails, token, mailServer, address, confirm, later } = tools(t)
  await mailServer()
  const free = await email(reader, 'frei@studio.example')
  const taken = await email(editor, 'owner@demo.example')
  assert.ok(free.ok && taken.ok)
  assert.equal(taken.account.pendingEmail?.email, 'owner@demo.example')
  const [mail] = (await mails()).filter((m) => m.recipient === 'owner@demo.example')
  assert.ok(mail && !/#[A-Za-z0-9_-]{43}/.test(mail.text_body))

  // Two valid challenges race for the same address.
  const link = await token('email', 'frei@studio.example')
  await later()
  assert.ok((await email(editor, 'frei@studio.example')).ok)
  const rival = await token('email', 'frei@studio.example')
  const results = await Promise.all([confirm(reader, link), confirm(editor, rival)])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.ok(results.some((r) => !r.ok && r.issue === 'code'))
  assert.equal(
    [await address(editor), await address(reader)].filter((a) => a === 'frei@studio.example').length,
    1,
  )
  assert.equal(await address(owner), 'owner@demo.example')
})

await test('a blocked person cannot finish a change of address', async () => {
  await using t = await setup({ passwordHash: password })
  const { editor, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { email, token, mailServer, address, confirm } = tools(t)
  await mailServer()
  await email(editor, 'neu@studio.example')
  const link = await token('email', 'neu@studio.example')
  const operator = operatorUserService(t.app, origin)
  await operator.change(owner, editor.subject, {
    revision: (await operator.user(owner, editor.subject)).revision,
    change: { action: 'block', reason: 'Test' },
  })
  await assert.rejects(confirm(editor, link), { code: 'unauthorized' })
  assert.equal(await address(editor), 'editor@demo.example')
})

await test('an invitation goes out by mail and its link stays out of the answer', async () => {
  await using t = await setup({ passwordHash: password })
  const { owner, org, a } = t.fixture
  const { mails, token, mailServer, key } = tools(t)
  const service = organizationService(t.app, key, undefined, origin)
  const access = async () => {
    const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    return { revision: info.revision, actor: { ...owner, expectedAccess: info.accessRevision } }
  }
  const change = async (input: OrganizationChange, from = service) => {
    const { revision, actor } = await access()
    return from.change(actor, org, { revision, change: input })
  }
  const team = async (from = service) => from.team((await access()).actor, org)
  const permission: Permission = {
    role: 'member',
    scope: 'site',
    targets: [a],
    level: 'read',
    billing: false,
  }
  const guest = 'gast@studio.example'
  const invite = { action: 'invite', email: guest, permission, mail: true } as const
  assert.equal((await team()).mail, false)
  await assert.rejects(change(invite), refused('mail_unavailable'))
  assert.equal((await team()).invitations.length, 0)
  await mailServer()
  assert.equal((await team()).mail, true)
  // Without an address of its own the server has nowhere to lead the link.
  const bare = organizationService(t.app, randomBytes(32))
  assert.equal((await team(bare)).mail, false)
  await assert.rejects(change(invite, bare), refused('mail_unavailable'))

  const sent = await change(invite)
  assert.equal(sent.invitation, undefined)
  const [open] = (await team()).invitations
  assert.equal(sent.mailed?.expiresAt, open?.expiresAt)
  const link = await token('invite', guest)
  assert.ok(!JSON.stringify(sent).includes(link))
  assert.equal((await service.preview(undefined, link)).email, guest)

  // Renewing again within the minute is refused and leaves the first link alone.
  const renew = { action: 'renew', invitationId: open!.id, mail: true } as const
  const minute = Math.floor(Date.now() / 60000)
  const again = await change(renew).catch((e: unknown) => e)
  if (minute === Math.floor(Date.now() / 60000)) {
    assert.ok(refused('rate_limited')(again))
    assert.equal((await service.preview(undefined, link)).email, guest)
  }
  await t.admin.query('DELETE FROM app.mail_outbox')
  assert.ok((await change(renew)).mailed)
  await assert.rejects(service.preview(undefined, link), refused('not_found'))
  assert.equal((await service.preview(undefined, await token('invite', guest))).email, guest)
  assert.equal((await mails()).length, 1)
  // Passing the link on by hand works as before.
  const { invitation, mailed } = await change({ action: 'renew', invitationId: open!.id })
  assert.ok(invitation && !mailed)
  assert.equal((await mails()).length, 1)
})

await test('a deleted account leaves none of its addresses in the history', async () => {
  await using t = await setup({ passwordHash: password })
  const { editor, owner, org } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const { email, token, mailServer, confirm } = tools(t)
  const organization = organizationService(t.app, randomBytes(32))
  const allow = async (maximumCents: number) => {
    const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    await organization.change({ ...owner, expectedAccess: info.accessRevision }, org, {
      revision: info.revision,
      change: {
        action: 'spending',
        userId: editor.subject,
        spending: { mode: 'limited', maximumCents },
      },
    })
  }
  await mailServer()
  await allow(100)
  const next = 'neu@studio.example'
  await email(editor, next)
  assert.ok((await confirm(editor, await token('email', next))).ok)
  await allow(200)
  const targets = async () =>
    (
      await t.admin.query<{ target: string }>(
        "SELECT target FROM app.organization_event WHERE action='spending' ORDER BY at,id",
      )
    ).rows.map((r) => r.target)
  assert.deepEqual((await targets()).sort(), ['editor@demo.example', next])
  // Whoever uses the old address afterwards keeps their own history.
  await t.admin.query(
    `INSERT INTO app.organization_event(organization_id,at,action,actor,subject,target)
     VALUES($1,9999999999999,'invite',$2,'x','editor@demo.example')`,
    [org, owner.subject],
  )
  const service = operatorUserService(t.app, origin)
  const { revision } = await service.user(owner, editor.subject)
  await service.change(owner, editor.subject, {
    revision,
    change: { action: 'delete', reason: 'Auf Wunsch', email: next },
  })
  assert.deepEqual(await targets(), ['Gelöschtes Konto', 'Gelöschtes Konto'])
  const left = await t.admin.query(
    "SELECT action FROM app.organization_event WHERE target='editor@demo.example'",
  )
  assert.deepEqual(left.rows, [{ action: 'invite' }])
})
