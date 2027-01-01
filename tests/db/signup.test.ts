// One system for all cases. They run in order and use addresses of their own.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { SignupRequests } from '@crawlfoundry/contracts/signup'
import { organizationService, signupService } from '@crawlfoundry/core'
import { organizations, signup, type Principal } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import { as, delivered, denied, inCloud, people, sha, sweep, visit } from './signup-fixture.ts'

const secret = 'p'.repeat(100)
const mailServer = (t: TestSystem) =>
  t.admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at) VALUES('smtp.example',465,'tls','post@seo.example',1,1)`,
  )
const open = (t: TestSystem, who: Principal, allowed = true) =>
  as(t, who, sql`SELECT app.set_registration(${allowed}) AS v`)
const start = async (t: TestSystem, email: string, code = '123456') => {
  const ticket = sha(randomBytes(16).toString('hex'))
  const answer = await visit(
    t,
    sql`SELECT app.request_signup(${email},${secret},${ticket},${sha(ticket + code)}) AS v`,
  )
  const confirm = (given: string) =>
    visit(t, sql`SELECT app.confirm_signup(${ticket},${sha(ticket + given)}) AS v`)
  const state = () => visit(t, sql`SELECT app.signup_state(${ticket}) AS v`)
  return { ticket, answer, confirm, state }
}

await test('upgrading open registration without email preserves approval', async () => {
  await using t = await setup()
  const { operator } = await people(t)
  assert.equal(await open(t, operator), 'approval')
  assert.equal(await visit(t, sql`SELECT app.registration() AS v`), 'approval')
  await mailServer(t)
  assert.equal(await visit(t, sql`SELECT app.registration() AS v`), 'code')
  await t.admin.query("UPDATE app.installation SET registration_mode='approval'")
  assert.equal(await visit(t, sql`SELECT app.registration() AS v`), 'approval')
  await t.admin.query("UPDATE app.installation SET registration_mode='code'")
  assert.equal(await visit(t, sql`SELECT app.registration() AS v`), 'code')
})

await test('password codes are private, single use and keep the second factor', async () => {
  await using t = await setup({ passwordHash: secret })
  const { reader } = await people(t)
  await mailServer(t)
  const key = randomBytes(32)
  const service = signupService(t.app, key, 'https://seo.example', true)
  const visitor = '127.0.0.1'
  const hash = () => Promise.resolve('r'.repeat(100))
  const email = 'reader@demo.example'
  const other = await service.forgot('unknown@demo.example', visitor)
  const legacy = sha(randomBytes(32).toString('hex'))
  await t.admin.query(
    `INSERT INTO app.password_reset(user_id,token_hash,epoch,created_at,expires_at)
     VALUES($1,$2,$3,1,9999999999999)`,
    [reader.subject, legacy, t.epoch],
  )
  const request = await service.forgot(email, visitor)
  assert.equal(await visit(t, sql`SELECT app.password_reset_open(${legacy}) AS v`), true)
  assert.deepEqual(Object.keys(request), Object.keys(other))
  assert.equal(request.accepted, true)
  assert.equal(other.accepted, true)
  assert.deepEqual(await service.resetState(request.ticket), await service.resetState(other.ticket))
  const pending = async () => {
    const { rows } = await t.admin.query<{ id: string; subject: string; text_body: string }>(
      "SELECT id,subject,text_body FROM app.mail_outbox WHERE state='pending'",
    )
    assert.equal(rows.length, 1)
    assert.match(rows[0]!.text_body, /^cf-handover-v1:/)
    const text = await delivered(t, key, rows[0]!.id)
    const code =
      /\b([23456789ABCDEFGHJKMNPQRTUVWXYZ]{4}(?: [23456789ABCDEFGHJKMNPQRTUVWXYZ]{4}){2})\b/.exec(
        text,
      )?.[1]
    assert.ok(code)
    assert.ok(!rows[0]!.subject.includes(code))
    return code
  }
  const code = await pending()
  const reset = (value: string, from = visitor, address = email) =>
    service.reset({ email: address, code: value, password: 'a long new password' }, from, hash)
  const wrong = { result: 'wrong' }
  assert.deepEqual(await reset(code, visitor, 'unknown@demo.example'), wrong)
  assert.equal(await visit(t, sql`SELECT app.password_reset_open(${sha(request.ticket)}) AS v`), false)
  const stored = await t.admin.query<{ lifetime: string }>(
    'SELECT expires_at-created_at AS lifetime,row_to_json(r) AS row FROM app.password_reset r',
  )
  assert.equal(Number(stored.rows[0]?.lifetime), 86400000)
  assert.ok(!JSON.stringify(stored.rows).includes(code.replaceAll(' ', '')))
  const guess = code.startsWith('A') ? 'BBBBBBBBBBBB' : 'AAAAAAAAAAAA'
  for (let i = 0; i < 3; i++) assert.deepEqual(await reset(guess), wrong)
  await assert.rejects(reset(code), { code: 'rate_limited' })
  const renew = async (from: string) => {
    await t.admin.query("DELETE FROM app.attempt_limit WHERE kind='mail_minute'")
    await t.admin.query('UPDATE app.password_reset SET created_at=created_at-61000')
    return service.forgot(email, from)
  }
  const codes = [code]
  for (let i = 1; i < 10; i++) {
    if (i === 3) await assert.rejects(renew(visitor), { code: 'rate_limited' })
    const from = i < 3 ? visitor : '192.0.2.' + Math.floor(i / 3)
    const next = await renew(from)
    assert.notEqual(next.ticket, request.ticket)
    codes.push(await pending())
  }
  await assert.rejects(renew('192.0.2.6'), { code: 'rate_limited' })
  const person = '192.0.2.7'
  assert.deepEqual(await reset(codes[6]!, person), wrong)
  await t.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [reader.subject])
  assert.deepEqual(await reset(codes[7]!.toLowerCase().replace(' ', '-'), person), { result: 'done' })
  assert.equal(await visit(t, sql`SELECT app.password_reset_open(${legacy}) AS v`), false)
  assert.deepEqual(await reset(codes[7]!, person), wrong)
  assert.deepEqual(await reset(codes[9]!, '192.0.2.8'), wrong)
  await t.admin.query("DELETE FROM app.attempt_limit WHERE kind='code_day'")
  await renew('192.0.2.9')
  const expired = await pending()
  await t.admin.query('UPDATE app.password_reset SET created_at=1,expires_at=2')
  assert.deepEqual(await reset(expired, '192.0.2.9'), wrong)
  assert.equal(
    (await t.admin.query('SELECT FROM auth.session WHERE "userId"=$1', [reader.subject])).rowCount,
    0,
  )
  const { rows: factors } = await t.admin.query(
    'SELECT "twoFactorEnabled" FROM auth."user" WHERE id=$1',
    [reader.subject],
  )
  assert.deepEqual(factors, [{ twoFactorEnabled: true }])
})

await test('a shared network keeps the address cap and separate reset requests', async () => {
  await using t = await setup({ passwordHash: secret })
  const { operator } = await people(t)
  await mailServer(t)
  await open(t, operator)
  const service = signupService(t.app, randomBytes(32), 'https://seo.example', false)
  const address = 'absent@example.org'
  const visitor = '192.0.2.15'
  const request = () => service.forgot(address, visitor)
  for (let n = 0; n < 10; n++) {
    await t.admin.query("DELETE FROM app.attempt_limit WHERE kind='mail_minute'")
    assert.equal((await request()).accepted, true)
  }
  await assert.rejects(
    request(),
    (error: unknown) =>
      !!error &&
      typeof error === 'object' &&
      'details' in error &&
      Number((error.details as { retryAfter?: number }).retryAfter) > 3600,
  )
  const started = await service.start(
    { email: address, password: 'p'.repeat(16), proof: 'ok' },
    visitor,
    () => Promise.resolve(secret),
  )
  assert.equal(started.step, 'code')
})

await test('registration and second factor', async (s) => {
  await using t = await setup({ passwordHash: secret })
  const { operator, reader } = await people(t)
  const mailOf = async (id: string) =>
    (await t.admin.query<{ email: string }>('SELECT email FROM auth."user" WHERE id=$1', [id])).rows[0]!
      .email
  const reset = (address: string) =>
    visit(t, sql`SELECT app.request_reset(${address},${sha(address + Math.random())}) AS v`)

  let guest:
    | { ask: (on: TestSystem, ticket: string) => Promise<Record<string, unknown>>; invite: string }
    | undefined

  await s.test('closed at first, without a mail server the operator decides', async () => {
    assert.deepEqual((await start(t, 'neu@example.org')).answer, { error: 'not_found' })
    await assert.rejects(open(t, reader), denied)
    // Without a mail server nobody gets a link, whatever the address.
    assert.equal(await reset((await mailOf(reader.subject)).toLowerCase()), null as never)
    assert.equal(await open(t, operator), 'approval')
    const one = await start(t, 'anna@example.org')
    const two = await start(t, 'weg@example.org')
    assert.equal((await one.state())?.step, 'approval')
    const list = async () =>
      (await as(t, operator, sql`SELECT app.signup_requests() AS v`)).requests as {
        id: string
        email: string
      }[]
    const third = await start(t, 'expires@example.org')
    const requests = SignupRequests.parse(await as(t, operator, sql`SELECT app.signup_requests() AS v`))
    const last = requests.requests.find((r) => r.email === 'expires@example.org')
    assert.ok(last && last.expiresAt > last.createdAt && !last.known)
    await t.admin.query('UPDATE app.signup_request SET created_at=1,expires_at=2 WHERE id=$1', [last.id])
    assert.equal(await third.state(), null)
    assert.deepEqual(await as(t, operator, sql`SELECT app.decide_signup(${last.id},true) AS v`), {
      error: 'not_found',
    })
    assert.equal((await list()).length, 2)
    const [a, b] = await list()
    assert.deepEqual([a!.email, b!.email], ['anna@example.org', 'weg@example.org'])
    assert.equal(await as(t, reader, sql`SELECT app.signup_requests() AS v`), null as never)
    await assert.rejects(as(t, reader, sql`SELECT app.decide_signup(${a!.id},true) AS v`), denied)
    await as(t, operator, sql`SELECT app.decide_signup(${a!.id},true) AS v`)
    await as(t, operator, sql`SELECT app.decide_signup(${b!.id},false) AS v`)
    assert.equal((await one.state())?.step, 'approved')
    assert.equal(await two.state(), null)
    assert.deepEqual(await as(t, operator, sql`SELECT app.decide_signup(${a!.id},true) AS v`), {
      error: 'not_found',
    })
    const { rows } = await t.admin.query(
      `SELECT "emailVerified" AS v FROM auth."user" WHERE email IN ('anna@example.org','weg@example.org')`,
    )
    assert.deepEqual(rows, [{ v: false }])
  })

  await s.test('registration by code: one account, three attempts, no hint about accounts', async () => {
    await open(t, operator, false)
    assert.deepEqual((await start(t, 'neu@example.org')).answer, { error: 'not_found' })
    await mailServer(t)
    assert.equal(await open(t, operator), 'code')

    const one = await start(t, 'neu@example.org')
    const rival = await start(t, 'neu@example.org')
    assert.deepEqual(one.answer, { step: 'code', known: false })
    assert.deepEqual(await one.confirm('000000'), { result: 'wrong' })
    assert.deepEqual(await one.confirm('123456'), { result: 'done', email: 'neu@example.org' })
    assert.deepEqual(await rival.confirm('123456'), { result: 'gone' })
    const made = await t.admin.query<{ verified: boolean; role: string; sites: string; name: string }>(
      `SELECT u."emailVerified" AS verified,m.role,o.name,(SELECT count(*) FROM app.workspace w WHERE w.organization_id=o.id) AS sites
       FROM auth."user" u JOIN app.membership m ON m.user_id=u.id JOIN app.organization o ON o.id=m.organization_id WHERE u.email='neu@example.org'`,
    )
    assert.deepEqual(made.rows, [{ verified: true, role: 'owner', name: 'neu', sites: '0' }])

    // A known address behaves exactly like a wrong code, all the way.
    const known = await start(t, 'neu@example.org')
    assert.equal(known.answer.known, true)
    const fresh = await start(t, 'zwei@example.org')
    for (const expected of ['wrong', 'wrong', 'spent', 'spent', 'spent', 'spent']) {
      assert.deepEqual(await known.confirm('999999'), { result: expected })
      assert.deepEqual(await fresh.confirm('999999'), { result: expected })
    }
    assert.deepEqual(
      Object.keys((await known.state()) as object),
      Object.keys((await fresh.state()) as object),
    )
    assert.deepEqual(await fresh.confirm('123456'), { result: 'spent' })
    await visit(t, sql`SELECT app.renew_signup(${fresh.ticket},${sha(fresh.ticket + '222222')}) AS v`)
    assert.deepEqual(await fresh.confirm('222222'), { result: 'done', email: 'zwei@example.org' })

    // Closing stops open attempts, a signed-in person never registers.
    const late = await start(t, 'drei@example.org')
    await open(t, operator, false)
    assert.deepEqual(await late.confirm('123456'), { result: 'gone' })
    assert.equal(await late.state(), null)
    await assert.rejects(
      as(
        t,
        reader,
        sql`SELECT app.request_signup('x@example.org',${secret},${sha('a')},${sha('b')}) AS v`,
      ),
      denied,
    )
  })

  await s.test('legal links come from the operator, an invited person proves the mailbox', async () => {
    const links = (who: Principal, terms: string | null) =>
      as(t, who, sql`SELECT app.set_registration_links(${terms},NULL) AS v`)
    await assert.rejects(links(reader, 'https://seo.example/agb'), denied)
    await links(operator, 'https://seo.example/agb')
    assert.deepEqual(await visit(t, sql`SELECT app.registration_links() AS v`), {
      terms: 'https://seo.example/agb',
      privacy: null,
    })
    await links(operator, null)

    // The invitation of a private server is enough. A hosted one also asks for the code.
    const { org } = t.fixture
    const service = organizationService(t.app, randomBytes(32), undefined, 'https://seo.example')
    const info = await t.app.read(operator, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const { invitation } = await service.change(
      { ...operator, expectedAccess: info.accessRevision },
      org,
      {
        revision: info.revision,
        change: {
          action: 'invite',
          email: 'gast@example.org',
          permission: {
            role: 'member',
            scope: 'site',
            targets: [t.fixture.a],
            level: 'read',
            billing: false,
          },
        },
      },
    )
    assert.ok(invitation)
    const invite = sha(invitation.token)
    const ask = (on: TestSystem, ticket: string) =>
      visit(
        on,
        sql`SELECT app.request_invited(${invite},'Gast',${secret},${ticket},${sha(ticket + '123456')}) AS v`,
      )
    assert.equal(await visit(t, sql`SELECT app.invitation_way() AS v`), 'direct')
    assert.deepEqual(await ask(t, sha('t1')), { error: 'not_found' })
    guest = { ask, invite }
  })

  await s.test('limits, reset for everybody and cleanup', async () => {
    const count = async (area: string, key: string) =>
      Number(await visit(t, sql`SELECT app.count_attempt(${area},${sha(key)}) AS v`))
    for (let n = 0; n < 30; n++) assert.equal(await count('origin_ip', 'a'), 0)
    assert.ok((await count('origin_ip', 'a')) > 0)
    assert.equal(await count('origin_ip', 'b'), 0)
    for (let n = 0; n <= 10; n++) {
      await t.admin.query("DELETE FROM app.attempt_limit WHERE kind='mail_minute'")
      const retry = await visit(t, sql`SELECT app.code_request(${sha('test')},${sha(String(n))}) AS v`)
      assert.equal(Number(retry) === 0, n < 10)
    }
    for (let n = 0; n < 5; n++) assert.equal(await count('signup_ip', 'a'), 0)
    assert.ok((await count('signup_ip', 'a')) > 3500)
    assert.equal(await count('signup_ip', 'b'), 0)
    for (let n = 0; n < 10; n++) assert.equal(await count('login', 'a'), 0)
    const first = await count('login', 'a')
    assert.ok(first > 50 && first <= 60)
    await t.admin.query(`UPDATE app.attempt_limit SET blocked_until=1 WHERE kind='login'`)
    assert.equal(await count('login', 'a'), 0)
    assert.ok((await count('login', 'a')) > 60)
    await visit(t, sql`SELECT app.forget_attempts(${sha('a')}) AS v`)
    assert.equal(await count('login', 'a'), 0)
    await assert.rejects(count('anything', 'a'))
    assert.equal(await count('proof', 'a'), 0)
    assert.ok((await count('proof', 'a')) > 0)

    const address = await mailOf(reader.subject)
    const mail = address.toLowerCase()
    assert.equal(await reset(mail), address)
    assert.equal(await reset(mail), null as never)
    assert.equal(await reset('niemand@example.org'), null as never)

    await t.admin.query('UPDATE app.attempt_limit SET ends_at=1,blocked_until=0')
    await sweep(t, sql`SELECT app.sweep_registration()`)
    assert.equal((await t.admin.query('SELECT FROM app.attempt_limit')).rowCount, 0)
  })

  await s.test(
    'second factor: due only for a hosted operator, cleared by the operator, gone with the account',
    async () => {
      const allowed = async (on = t) =>
        (await as(on, operator, sql`SELECT app.signup_requests() AS v`)) !== null
      assert.equal(await allowed(), true)
      await t.admin.query(
        `INSERT INTO auth."twoFactor"(id,secret,"backupCodes","userId") VALUES('f','s','b',$1)`,
        [reader.subject],
      )
      await t.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [reader.subject])
      assert.equal(
        await as(t, operator, sql`SELECT app.operator_factor(${reader.subject}) AS v`),
        true as never,
      )
      assert.equal(
        await as(t, reader, sql`SELECT app.operator_factor(${reader.subject}) AS v`),
        null as never,
      )
      await assert.rejects(
        as(t, reader, sql`SELECT app.operator_clear_factor(${operator.subject},0,'x') AS v`),
        denied,
      )
      assert.deepEqual(
        await as(
          t,
          operator,
          sql`SELECT app.operator_clear_factor(${reader.subject},0,'Gerät verloren') AS v`,
        ),
        { cleared: true },
      )
      assert.equal((await t.admin.query('SELECT FROM auth."twoFactor"')).rowCount, 0)
      assert.equal(
        (await t.admin.query('SELECT FROM auth.session WHERE "userId"=$1', [reader.subject])).rowCount,
        0,
      )

      // Deleting the account takes the factor and an open registration with it.
      await t.admin.query(
        `INSERT INTO auth."twoFactor"(id,secret,"backupCodes","userId") VALUES('g','s','b',$1)`,
        [reader.subject],
      )
      const address = await mailOf(reader.subject)
      await open(t, operator)
      const pending = await start(t, address)
      assert.equal(pending.answer.step, 'code')
      const { rows } = await t.admin.query<{ revision: number }>(
        'SELECT revision FROM app.account_state WHERE user_id=$1',
        [reader.subject],
      )
      const gone = await as(
        t,
        operator,
        sql`SELECT app.operator_delete(${reader.subject},${rows[0]?.revision ?? 0},'auf Wunsch',${address}) AS v`,
      )
      assert.equal(gone.error, undefined)
      assert.equal((await t.admin.query('SELECT FROM auth."twoFactor"')).rowCount, 0)
      assert.equal(
        (await t.admin.query('SELECT FROM app.signup_request WHERE lower(email)=lower($1)', [address]))
          .rowCount,
        0,
      )

      await open(t, operator, false)
      await using cloud = await inCloud(t)
      const hosted = cloud.system
      assert.equal(await allowed(hosted), false)
      await assert.rejects(open(hosted, operator), denied)
      await t.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [
        operator.subject,
      ])
      assert.equal(await allowed(hosted), true)

      // Registration may be closed, an invited person still gets in with the right code.
      assert.ok(guest)
      const ticket = sha('t2')
      assert.deepEqual(await guest.ask(hosted, ticket), {
        step: 'code',
        known: false,
        email: 'gast@example.org',
      })
      const confirm = (code: string) =>
        visit(hosted, sql`SELECT app.confirm_signup(${ticket},${sha(ticket + code)}) AS v`)
      assert.deepEqual(await confirm('000000'), { result: 'wrong' })
      assert.deepEqual(await confirm('123456'), { result: 'done', email: 'gast@example.org' })
      const joined = await t.admin.query<{ name: string; verified: boolean; role: string; org: string }>(
        `SELECT u.name,u."emailVerified" AS verified,m.role,m.organization_id AS org
       FROM auth."user" u JOIN app.membership m ON m.user_id=u.id WHERE u.email='gast@example.org'`,
      )
      assert.deepEqual(joined.rows, [
        { name: 'Gast', verified: true, role: 'member', org: t.fixture.org },
      ])
      assert.deepEqual(await confirm('123456'), { result: 'gone' })
      assert.deepEqual(await guest.ask(hosted, sha('t3')), { error: 'not_found' })
      assert.equal((await t.admin.query('SELECT FROM app.mail_outbox')).rowCount, 0)
    },
  )
})

await test('one private operator notice per new Cloud account confirmed by code', async () => {
  await using t = await setup({ passwordHash: secret })
  const { operator } = await people(t)
  await mailServer(t)
  await t.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [operator.subject])
  await using cloud = await inCloud(t)
  const hosted = cloud.system
  assert.equal(await open(hosted, operator), 'code')
  const email = 'new-customer@example.org'
  const { ticket } = await start(hosted, email)
  const { app } = hosted
  const confirm = (code: string) =>
    app.entry((tx) => signup.confirm(tx, app.queue, ticket, sha(ticket + code)))
  const notices = async () =>
    (
      await t.admin.query<{ operator: boolean; queued: boolean; subject: string; text_body: string }>(
        `SELECT m.recipient=u.email AS operator, m.subject, m.text_body, j.id IS NOT NULL AS queued
         FROM app.mail_outbox m CROSS JOIN app.installation i JOIN auth."user" u ON i.operator_id=u.id
         LEFT JOIN pgboss.job j ON j.id=m.id AND j.name='mail-v1'`,
      )
    ).rows
  assert.deepEqual(await confirm('000000'), { result: 'wrong' })
  assert.deepEqual(await notices(), [])
  assert.deepEqual(await confirm('123456'), { result: 'done', email })
  assert.deepEqual(await confirm('123456'), { result: 'gone' })
  const found = await notices()
  assert.equal(found.length, 1)
  assert.equal(found[0]?.operator, true)
  assert.equal(found[0]?.queued, true)
  assert.doesNotMatch(JSON.stringify(found), /new-customer|123456/)
})
