import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { OrganizationChange, Permission, Spending } from '@crawlfoundry/contracts/organization'
import {
  buyMarket,
  Fault,
  organizationService,
  quoteMarket,
  spendingService,
  startAudit,
} from '@crawlfoundry/core'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { listScopes, organizations, type Principal } from '@crawlfoundry/database'
import { euro, setup, standard, type TestSystem } from '../setup.ts'
import { beforeMigration } from './before-migration.ts'
import { change as closeTarget } from './closure-fixture.ts'

type Person = Extract<Principal, { kind: 'session' }>
const euros = (n: number) => ({ mode: 'limited' as const, maximumCents: n * 100 })
const none: Spending = { mode: 'none' }
const free: Spending = { mode: 'unlimited' }
const admin: Permission = { role: 'admin', level: 'manage', scope: 'all', targets: [], billing: true }

function people(t: TestSystem) {
  const { org, a } = t.fixture
  const service = organizationService(t.app, randomBytes(32))
  const requests = spendingService(t.app)
  const session = async (who: Principal, team = org) => {
    const info = await t.app.read(who, (tx) => organizations.info(tx, team))
    assert.ok(info)
    return { who: { ...who, expectedAccess: info.accessRevision }, revision: info.revision }
  }
  const change = async (who: Principal, input: OrganizationChange) => {
    const s = await session(who)
    return service.change(s.who, org, { revision: s.revision, change: input })
  }
  const allow = (who: Principal, member: Person, spending: Spending) =>
    change(who, { action: 'spending', userId: member.subject, spending })
  const mine = async (who: Principal) => requests.mine((await session(who)).who, org)
  const team = async (who: Principal) => service.team((await session(who)).who, org)
  const spendingEvents = async (who: Principal) =>
    (await service.activity((await session(who)).who, org, 1)).events
      .filter((e) => e.action === 'spending')
      .map((e) => [e.actor, e.target, e.before, e.after])
  // Registers a person from an invitation link and signs them in.
  const join = async (token: string, name: string): Promise<Person> => {
    const { email } = await service.register({ token, name, password: 'ein langes Passwort' }, () =>
      Promise.resolve('0'.repeat(64)),
    )
    const user = await t.admin.query<{ id: string }>('SELECT id FROM auth."user" WHERE email=$1', [
      email,
    ])
    const subject = user.rows[0]!.id
    const who = { kind: 'session', subject, sessionId: randomUUID(), name } as const
    await t.admin.query(
      `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
       VALUES($1,$2,$3,now()+interval '2 hours',now(),now())`,
      [who.sessionId, randomUUID(), subject],
    )
    return who
  }
  const invite = async (who: Principal, name: string, permission: Permission, spending?: Spending) => {
    const email = name.toLowerCase() + '@demo.example'
    const result = await change(who, {
      action: 'invite',
      email,
      permission,
      ...(spending && { spending }),
    })
    return join(result.invitation!.token, name)
  }
  const buy = (who: Principal, key = randomUUID()) => startAudit(t.app, who, a, key, standard, euro)
  return { service, requests, session, change, allow, mine, team, spendingEvents, invite, join, buy }
}
const refused = (code: Fault['code']) => (e: unknown) => e instanceof Fault && e.code === code

await test('archiving between invitation preview and registration pauses the same link', async () => {
  await using t = await setup()
  const { owner, org } = t.fixture
  const p = people(t)
  const sent = await p.change(owner, {
    action: 'invite',
    email: 'archive@demo.example',
    permission: admin,
  })
  const token = sent.invitation!.token
  const target = { kind: 'organization', target: org }
  await assert.rejects(
    p.service.register({ token, name: 'Archive', password: 'ein langes Passwort' }, async () => {
      await closeTarget(t, owner, org, { ...target, action: 'archive' })
      return '0'.repeat(64)
    }),
    refused('not_found'),
  )
  await assert.rejects(p.service.preview(undefined, token), refused('not_found'))
  await closeTarget(t, owner, org, { ...target, action: 'restore' })
  await p.join(token, 'Archive')
  await assert.rejects(p.service.preview(undefined, token), refused('not_found'))
})

await test('deleting a client removes only that client and its sites from invitations', async () => {
  await using t = await setup()
  const { owner, org, a, b, customerA, customerB } = t.fixture
  const p = people(t)
  await t.admin.query("UPDATE app.customer SET name='Garden' WHERE id=$1", [customerA])
  await t.admin.query("UPDATE app.customer SET name='Bikes' WHERE id=$1", [customerB])
  const invite = async (scope: 'site' | 'customer', targets: string[]) => {
    const sent = await p.change(owner, {
      action: 'invite',
      email: scope + targets.length + '@demo.example',
      permission: { role: 'member', level: 'read', scope, targets, billing: false },
    })
    return sent.invitation!.token
  }
  const single = [await invite('site', [a]), await invite('customer', [customerA])]
  const mixed = [await invite('site', [a, b]), await invite('customer', [customerB, customerA])]
  const links = [...single, ...mixed]
  const before = (await p.team(owner)).invitations
  const target = { kind: 'customer', target: customerA }
  await closeTarget(t, owner, org, { ...target, action: 'archive' })
  for (const link of links)
    await assert.rejects(p.service.preview(undefined, link), refused('not_found'))
  await closeTarget(t, owner, org, { ...target, action: 'restore' })
  for (const link of links) assert.equal((await p.service.preview(undefined, link)).mode, 'guest')
  const deleted = await closeTarget(t, owner, org, {
    ...target,
    action: 'delete',
    confirm: 'Garden',
    withSites: true,
  })
  assert.equal(deleted?.action, 'delete')
  const remaining = before
    .filter((i) => i.permission.targets.length === 2)
    .map((i) => ({
      ...i,
      permission: { ...i.permission, targets: [i.permission.scope === 'site' ? b : customerB] },
    }))
  assert.deepEqual((await p.team(owner)).invitations, remaining)
  for (const link of mixed) assert.equal((await p.service.preview(undefined, link)).mode, 'guest')
  await assert.rejects(
    p.change(owner, {
      action: 'invite',
      email: 'later@demo.example',
      permission: {
        role: 'member',
        level: 'read',
        scope: 'customer',
        targets: [customerA],
        billing: false,
      },
    }),
    { code: 'forbidden' },
  )
  const restored = await closeTarget(t, owner, org, { ...target, action: 'restore' })
  assert.equal(restored?.action, 'restore')
  assert.deepEqual((await p.team(owner)).invitations, remaining)
  for (const link of single)
    await assert.rejects(p.service.preview(undefined, link), refused('not_found'))
  for (const link of mixed) {
    const member = await p.join(link, 'Guest')
    const sites = await t.app.read(member, (tx) => listScopes(tx))
    assert.deepEqual(
      sites.map((s) => s.site),
      [b],
    )
    await assert.rejects(p.service.preview(undefined, link), refused('not_found'))
  }
})

await test('only closure narrows an invitation and preserves its code requirement', async () => {
  await using t = await setup()
  const { rows } = await t.admin.query(
    `SELECT rolname FROM pg_roles WHERE rolname IN ('cf_app','cf_worker','cf_auth','cf_agent')
     AND (has_column_privilege(oid,'app.invitation','permission','UPDATE')
       OR has_function_privilege(oid,'app.remove_invitation_target(uuid,text,uuid)','EXECUTE'))`,
  )
  assert.deepEqual(rows, [])
  const { owner, org, a, b } = t.fixture
  const p = people(t)
  const { invitation } = await p.change(owner, {
    action: 'invite',
    email: 'code@demo.example',
    permission: { role: 'member', level: 'read', scope: 'site', targets: [b, a], billing: false },
  })
  assert.ok(invitation)
  // A link issued before Connect was disconnected still requires a code.
  await t.admin.query('UPDATE app.invitation SET requires_code=true WHERE organization_id=$1', [org])
  await closeTarget(t, owner, org, {
    action: 'delete',
    kind: 'site',
    target: a,
    confirm: 'garten.example',
  })
  assert.deepEqual((await p.team(owner)).invitations[0]?.permission.targets, [b])
  assert.equal((await p.service.preview(undefined, invitation.token)).mode, 'guest')
  await assert.rejects(p.join(invitation.token, 'Guest'), refused('not_found'))
})

await test('new members may not spend until someone with the right allows it', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor, other, a, org } = t.fixture
  const p = people(t)
  const site: Permission = { role: 'member', level: 'edit', scope: 'site', targets: [a], billing: false }

  const nina = await p.invite(owner, 'Nina', site)
  const status = await p.mine(nina)
  assert.deepEqual(status.spending, none)
  assert.equal(status.remainingCents, 0)
  assert.deepEqual(status.approver, { name: 'Robin Keller', role: 'owner' })
  await assert.rejects(p.buy(nina), refused('spending_limit'))
  // The wallet and every other counter stay untouched.
  const wallet = await t.admin.query(
    'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
    [org],
  )
  assert.deepEqual(wallet.rows, [{ balance: 1000, reserved: 0 }])

  // Members, the person and strangers cannot allow it.
  await assert.rejects(p.allow(editor, nina, free), { code: 'forbidden' })
  await assert.rejects(p.allow(nina, nina, free), { code: 'forbidden' })
  await assert.rejects(p.allow(other, nina, free))
  const info = await t.app.read(editor, (tx) => organizations.info(tx, org))
  await assert.rejects(
    t.app.write(editor, (tx) =>
      organizations.change(
        tx,
        info!,
        { action: 'spending', userId: nina.subject, spending: free },
        null,
        () => ({}),
        org,
      ),
    ),
  )
  // A person of another organization is unknown here.
  await assert.rejects(p.allow(owner, other, free), { code: 'not_found' })

  await p.allow(owner, nina, euros(1))
  await p.buy(nina)
  await assert.rejects(p.buy(nina), refused('spending_limit'))
  const after = await p.mine(nina)
  assert.equal(after.usedCents, 100)
  assert.equal(after.remainingCents, 0)
  const row = (await p.team(owner)).members.find((m) => m.id === nina.subject)
  assert.deepEqual([row?.spending, row?.spentCents, row?.canSetSpending], [euros(1), 100, true])
  assert.deepEqual(await p.spendingEvents(owner), [['Robin Keller', 'nina@demo.example', 'none', '100']])

  // Existing people were never limited. The owner cannot be.
  await p.buy(editor)
  assert.equal((await p.mine(owner)).approver, null)
  await assert.rejects(p.allow(owner, owner, none), { code: 'forbidden' })
})

await test('free actions work without permission and after a limit was lowered', async () => {
  await using t = await setup()
  const { owner, editor } = t.fixture
  const p = people(t)
  await p.allow(owner, editor, none)
  await startAudit(t.app, editor, t.fixture.a, randomUUID(), standard, euro)
  await p.allow(owner, editor, free)
  await t.admin.query(
    `INSERT INTO billing.counter(budget,"window",consumed) SELECT id,'monthly',900 FROM billing.budget
     WHERE kind='member' AND subject=$1 ON CONFLICT(budget,"window") DO UPDATE SET consumed=900`,
    [t.fixture.org + ':' + editor.subject],
  )
  await p.allow(owner, editor, euros(1))
  assert.equal((await p.mine(editor)).remainingCents, 0)
  await startAudit(t.app, editor, t.fixture.a, randomUUID(), standard, euro)
})

await test('an invitation carries the allowance and nobody gives more than they have', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor } = t.fixture
  const p = people(t)
  const all: Permission = { role: 'member', level: 'edit', scope: 'all', targets: [], billing: false }
  const lena = await p.invite(owner, 'Lena', admin, euros(5))
  assert.deepEqual((await p.mine(lena)).spending, euros(5))
  const milo = await p.invite(lena, 'Milo', all, euros(5))
  assert.deepEqual((await p.mine(milo)).spending, euros(5))
  await assert.rejects(p.invite(lena, 'Zu-viel', all, euros(6)), { code: 'forbidden' })
  // An admin does not decide about other admins, the owner or their own allowance.
  await assert.rejects(p.invite(lena, 'Admin', admin, euros(1)), { code: 'forbidden' })
  await assert.rejects(p.invite(lena, 'Admin', admin), { code: 'forbidden' })
  const second = await p.invite(owner, 'Zweite', admin)
  assert.deepEqual((await p.mine(second)).spending, none)
  for (const target of [second, owner, lena])
    await assert.rejects(p.allow(lena, target, none), { code: 'forbidden' })
  // Lowering is always possible, raising ends at the admin's own allowance.
  await p.allow(lena, editor, euros(20))
  await assert.rejects(p.allow(lena, editor, euros(30)), { code: 'forbidden' })
  await assert.rejects(p.allow(second, editor, free), { code: 'forbidden' })

  // The inviting admin loses part of their allowance before the link is used.
  const sent = await p.change(lena, {
    action: 'invite',
    email: 'spaet@demo.example',
    permission: all,
    spending: euros(5),
  })
  await p.allow(owner, lena, euros(2))
  const late = await p.join(sent.invitation!.token, 'Spaet')
  assert.deepEqual((await p.mine(late)).spending, euros(2))
  const invitations = await p.change(owner, {
    action: 'invite',
    email: 'offen@demo.example',
    permission: all,
    spending: free,
  })
  assert.ok(invitations.invitation)
  const open = (await p.team(owner)).invitations
  assert.deepEqual(
    open.map((i) => i.spending),
    [free],
  )
  // A manager invites without an allowance only.
  await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])
  await assert.rejects(
    p.change(editor, {
      action: 'invite',
      email: 'kunde@demo.example',
      permission: { ...all, scope: 'customer', targets: [t.fixture.customerA] },
      spending: euros(1),
    }),
    { code: 'forbidden' },
  )
})

await test('parallel purchases stop exactly at the allowance', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor } = t.fixture
  const p = people(t)
  await p.allow(owner, editor, euros(3))
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      p.buy(editor).then(
        () => 'bought',
        (e: unknown) => (e instanceof Fault ? e.code : 'error'),
      ),
    ),
  )
  assert.deepEqual(
    [results.filter((r) => r === 'bought').length, results.filter((r) => r === 'spending_limit').length],
    [3, 17],
  )
  // Someone else's allowance is not affected.
  await p.buy(owner)
  assert.equal((await p.mine(editor)).usedCents, 300)
})

await test('a purchase that waits sees the withdrawn right', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor, org } = t.fixture
  const p = people(t)
  const steps: [string, string, (e: unknown) => boolean][] = [
    [
      `UPDATE billing.budget SET maximum=0 WHERE kind='member' AND subject=$2::text||':'||$1::text`,
      'allowance withdrawn',
      refused('spending_limit'),
    ],
    [
      "UPDATE app.membership SET level='read' WHERE user_id=$1 AND organization_id=$2::uuid",
      'role lowered',
      (e) => e instanceof Error && 'code' in e && e.code === 'forbidden',
    ],
    [
      'UPDATE app.membership SET active=false,billing=false WHERE user_id=$1 AND organization_id=$2::uuid',
      'member removed',
      (e) => e instanceof Error && 'code' in e && e.code === 'forbidden',
    ],
  ]
  for (const [statement, label, expected] of steps) {
    await t.admin.query('BEGIN')
    await t.admin.query('SELECT FROM billing.wallet WHERE organization_id=$1 FOR UPDATE', [org])
    const purchase = p.buy(editor).then(
      () => 'bought',
      (e: unknown) => e,
    )
    await new Promise((done) => setTimeout(done, 300))
    await t.admin.query(statement, [editor.subject, org])
    await t.admin.query('COMMIT')
    const result = await purchase
    assert.ok(expected(result), label + ': ' + String(result))
    if (label === 'allowance withdrawn') await p.allow(owner, editor, free)
  }
  const spent = await t.admin.query('SELECT reserved FROM billing.wallet WHERE organization_id=$1', [
    org,
  ])
  assert.deepEqual(spent.rows, [{ reserved: 0 }])
})

await test('removed people lose the allowance, ownership keeps it', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor, org } = t.fixture
  const p = people(t)
  const limit = async (who: Person) =>
    (
      await t.admin.query<{ maximum: number }>(
        "SELECT maximum FROM billing.budget WHERE kind='member' AND subject=$1",
        [org + ':' + who.subject],
      )
    ).rows[0]?.maximum
  await p.change(owner, { action: 'remove', userId: editor.subject })
  assert.equal(await limit(editor), 0)
  // Coming back does not bring the old allowance back.
  await t.admin.query('SELECT app.assign_member($1,$2,$3)', [
    org,
    editor.subject,
    JSON.stringify({ role: 'admin', level: 'manage', scope: 'all', targets: [], billing: true }),
  ])
  assert.equal(await limit(editor), 0)
  await assert.rejects(p.buy(editor), refused('spending_limit'))
  // The last owner cannot leave or be limited. The next owner is never limited.
  await assert.rejects(p.change(owner, { action: 'leave' }), { code: 'forbidden' })
  await assert.rejects(p.allow(editor, owner, none), { code: 'forbidden' })
  await p.change(owner, { action: 'transferOwner', userId: editor.subject, confirmed: true })
  assert.deepEqual([await limit(editor), await limit(owner)], [2147483647, 2147483647])
  await p.buy(editor)
  await p.allow(editor, owner, none)
  await assert.rejects(p.buy(owner), refused('spending_limit'))
})

await test('a person asks, the owner allows or declines', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor, reader, other, org } = t.fixture
  const p = people(t)
  await p.allow(owner, editor, none)
  const who = async (person: Principal) => (await p.session(person)).who
  const receipt = await p.requests.ask(await who(editor), org, { maximumCents: 500, reason: 'Rankings' })
  assert.equal(receipt.approver, 'Robin Keller')
  await assert.rejects(p.requests.ask(await who(editor), org, { maximumCents: 900 }), {
    code: 'rate_limited',
  })
  assert.equal((await p.mine(editor)).request?.maximumCents, 500)
  // Only people who may allow it see or answer the request.
  assert.deepEqual((await p.requests.requests(await who(editor), org)).requests, [])
  assert.deepEqual((await p.requests.requests(await who(reader), org)).requests, [])
  await assert.rejects(p.session(other), undefined)
  const [open] = (await p.requests.requests(await who(owner), org)).requests
  assert.deepEqual(
    [open?.id, open?.maximumCents, open?.reason, open?.mine],
    [receipt.requestId, 500, 'Rankings', true],
  )
  const approve = async (by: Principal, spending: ReturnType<typeof euros>, revision?: number) => {
    const s = await p.session(by)
    return p.requests.decide(s.who, org, receipt.requestId, {
      decision: 'approve',
      revision: revision ?? s.revision,
      spending,
    })
  }
  await assert.rejects(approve(reader, euros(5)), { code: 'forbidden' })
  await assert.rejects(approve(editor, euros(5)), { code: 'forbidden' })
  await assert.rejects(approve(owner, euros(5), 0), { code: 'conflict' })
  // Less than asked is possible as well.
  assert.equal((await approve(owner, euros(2))).state, 'approved')
  await assert.rejects(approve(owner, euros(2)), { code: 'not_found' })
  await p.buy(editor)
  await p.buy(editor)
  await assert.rejects(p.buy(editor), refused('spending_limit'))
  assert.equal((await p.mine(editor)).request, null)
  assert.deepEqual((await p.spendingEvents(owner))[0]?.slice(2), ['none', '200'])

  const again = await p.requests.ask(await who(editor), org, { maximumCents: null })
  const declined = await p.requests.decide(await who(owner), org, again.requestId, {
    decision: 'decline',
    reason: 'Erst im Januar',
  })
  assert.equal(declined.state, 'declined')
  assert.deepEqual((await p.mine(editor)).spending, euros(2))
  // Changing the allowance directly closes a covered request.
  const third = await p.requests.ask(await who(editor), org, { maximumCents: 300 })
  await p.allow(owner, editor, euros(3))
  const closed = await t.admin.query('SELECT state FROM app.access_request WHERE id=$1', [
    third.requestId,
  ])
  assert.deepEqual(closed.rows, [{ state: 'approved' }])
})

await test('purchases paid directly to the supplier ask for the same allowance', async () => {
  await using t = await setup()
  // The edit level is enough to buy. The allowance decides.
  const { owner, editor, org, a, customerA } = t.fixture
  const p = people(t)
  // No supplier transport. Quotes and orders stay in this disposable database.
  const supplier = productionSupplier.parse({
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    provider: 'dataforseo',
    login: 'test@example.org',
    password: randomUUID(),
    validUntil: Date.now() + 3600000,
    priceVersion: 1,
    dailyBudgetCents: 500,
    eurPerUsd: '0.95',
    domainSnapshot: { rows: 100 },
  })
  const day = new Date().toISOString().slice(0, 10)
  const buy = async (domain: string) => {
    const quote = await quoteMarket(
      t.app,
      editor,
      a,
      {
        selection: MarketSelection.parse({
          domain,
          kind: 'domainSnapshot',
          from: day,
          to: day,
          page: 1,
          market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
        }),
        refresh: true,
      },
      supplier,
    )
    const { id, priceVersion, maximumCents, pricing } = quote
    await buyMarket(
      t.app,
      editor,
      a,
      { id, priceVersion, maximumCents, confirmed: true, externalUsd: pricing?.externalUsd },
      supplier,
    )
    return maximumCents
  }
  await p.allow(owner, editor, none)
  await assert.rejects(buy('erste.example'), refused('spending_limit'))
  await p.allow(owner, editor, free)
  const cost = await buy('zweite.example')
  assert.equal((await p.mine(editor)).usedCents, cost)
  await p.allow(owner, editor, { mode: 'limited', maximumCents: 2 * cost })
  await buy('dritte.example')
  await assert.rejects(buy('vierte.example'), refused('spending_limit'))
  // A limit of the organization keeps its own name.
  await p.allow(owner, editor, free)
  await p.change(owner, { action: 'monthlyLimit', maximumCents: 2 * cost })
  await assert.rejects(buy('fuenfte.example'), refused('limit_reached'))
})

await test('the month of every member follows the organization', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor } = t.fixture
  const p = people(t)
  await p.allow(owner, editor, euros(5))
  await p.buy(editor)
  await p.change(owner, { action: 'monthlyLimit', maximumCents: null, zone: 'Europe/Berlin' })
  const status = await p.mine(editor)
  assert.equal(status.usedCents, 100)
  assert.ok([22, 23].includes(new Date(status.windowEnd).getUTCHours()))
  // Last month's spending no longer counts, open reservations do.
  await t.admin.query(
    `UPDATE billing.period_state SET started_at=started_at-2678400000 WHERE budget IN (
       SELECT id FROM billing.budget WHERE kind='member')`,
  )
  await t.admin.query(
    `UPDATE billing.counter SET consumed=400 WHERE budget IN (SELECT id FROM billing.budget WHERE kind='member')`,
  )
  await p.buy(editor)
  assert.equal((await p.mine(editor)).usedCents, 200)
})

await test('the upgrade keeps the rights of existing members', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, upgrade } = await beforeMigration(resources, 'member_spending.sql')
  await db.query('UPDATE app.membership SET active=false,billing=false WHERE user_id=$1', [
    f.reader.subject,
  ])
  await db.query('COMMIT')
  await upgrade('next')
  const rows = await db.query(
    `SELECT m.user_id=$1 AS former,b.maximum FROM app.membership m
     JOIN billing.budget b ON b.kind='member' AND b.subject=m.organization_id::text||':'||m.user_id
     WHERE b.unit='cents' AND b.period='monthly' ORDER BY former`,
    [f.reader.subject],
  )
  assert.deepEqual(rows.rows, [
    { former: false, maximum: 2147483647 },
    { former: false, maximum: 2147483647 },
    { former: false, maximum: 2147483647 },
    { former: true, maximum: 0 },
  ])
})
