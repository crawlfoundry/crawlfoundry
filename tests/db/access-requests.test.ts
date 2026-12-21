import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { accessRequests as requests, type Principal } from '@crawlfoundry/database'
import type { AccessDecision, AccessTarget } from '@crawlfoundry/contracts/access-requests'
import { setup, type TestSystem } from '../setup.ts'

type Person = Extract<Principal, { kind: 'session' }>
async function person(
  t: TestSystem,
  name: string,
  team: string,
  access: { role?: string; scope: string; level: string; billing?: boolean; targets?: string[] },
) {
  const who = { kind: 'session', subject: randomUUID(), sessionId: randomUUID(), name } as const
  await t.admin.query(
    `INSERT INTO auth."user"(id,name,email,"emailVerified","createdAt","updatedAt") VALUES($1,$2,$3,true,now(),now())`,
    [who.subject, name, who.subject.slice(0, 8) + '@demo.example'],
  )
  await t.admin.query(
    `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
     VALUES($1,$2,$3,now()+interval '2 hours',now(),now())`,
    [who.sessionId, randomUUID(), who.subject],
  )
  await t.admin.query(
    'INSERT INTO app.membership(user_id,organization_id,role,scope,level,billing) VALUES($1,$2,$3,$4,$5,$6)',
    [who.subject, team, access.role ?? 'member', access.scope, access.level, access.billing ?? false],
  )
  for (const target of access.targets ?? [])
    await t.admin.query('INSERT INTO app.assignment(user_id,organization_id,target) VALUES($1,$2,$3)', [
      who.subject,
      team,
      target,
    ])
  return who
}

await test('access requests', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner, reader, other, customerA, grant } = t.fixture
  const team = t.fixture.org
  await t.admin.query("UPDATE app.customer SET name='Gartenbau Nord' WHERE id=$1", [customerA])
  const info = async (who: Principal, org: string = team) =>
    (await t.app.read(who, (tx) => tx.execute(sql`SELECT app.org_info(${org}::uuid) AS value`))).rows[0]
      ?.value as { accessRevision: string; revision: number }
  const stamp = async (who: Principal) => (await info(who)).accessRevision
  const as = {
    contact: async (who: Principal, ask: Parameters<typeof requests.contact>[3]) => {
      const expected = await stamp(who)
      return t.app.read(who, (tx) => requests.contact(tx, team, expected, ask))
    },
    ask: async (who: Principal, input: Parameters<typeof requests.ask>[3]) => {
      const expected = await stamp(who)
      return t.app.write(who, (tx) => requests.ask(tx, team, expected, input))
    },
    list: async (who: Principal) => {
      const expected = await stamp(who)
      return t.app.read(who, (tx) => requests.list(tx, team, expected))
    },
    decide: async (who: Principal, id: string, decision: AccessDecision) => {
      const expected = await stamp(who)
      return t.app.write(who, (tx) => requests.decide(tx, team, expected, id, decision))
    },
  }
  const approve = async (
    who: Principal,
    id: string,
    member: Person,
    permission: object,
    memberRevision?: number,
  ) => {
    const row = await t.admin.query<{ revision: number }>(
      'SELECT revision FROM app.membership WHERE user_id=$1 AND organization_id=$2',
      [member.subject, team],
    )
    return as.decide(who, id, {
      decision: 'approve',
      revision: (await info(who)).revision,
      memberRevision: memberRevision ?? row.rows[0]!.revision,
      permission: { role: 'member', billing: false, ...permission } as never,
    })
  }
  const manager = await person(t, 'Vera Lang', team, {
    scope: 'customer',
    level: 'manage',
    targets: [customerA],
  })
  const finance = await person(t, 'Finn Roth', team, { scope: 'none', level: 'read', billing: true })
  const viewer = await person(t, 'Cleo Sand', team, { scope: 'site', level: 'customer', targets: [a] })
  const wide = await person(t, 'Mika Berg', team, { scope: 'site', level: 'read', targets: [a, b] })
  const site = { kind: 'site', workspaceId: a } as const

  await suite.test('the server names the person who decides', async () => {
    assert.deepEqual(await as.contact(reader, { target: site, level: 'edit' }), {
      name: 'Vera Lang',
      role: 'manager',
      pending: null,
    })
    const all = await as.contact(reader, { target: { kind: 'all' }, level: 'read' })
    assert.ok('role' in all && all.role === 'owner')
    assert.deepEqual(await as.contact(reader, { target: site, level: 'read' }), { error: 'conflict' })
    assert.deepEqual(await as.contact(owner, { target: site, level: 'edit' }), { error: 'conflict' })
    const unknown: AccessTarget[] = [
      { kind: 'site', workspaceId: b },
      { kind: 'site', workspaceId: c },
      { kind: 'site', workspaceId: randomUUID() as typeof a },
      { kind: 'customer', customerId: randomUUID() },
    ]
    for (const target of unknown)
      assert.deepEqual(await as.contact(reader, { target, level: 'edit' }), { error: 'not_found' })
    assert.deepEqual(await as.contact(finance, { target: { kind: 'all' }, level: 'read' }), {
      error: 'not_found',
    })
    await assert.rejects(
      t.app.read(grant.identity, (tx) =>
        requests.contact(tx, team, 'x'.repeat(64), { target: site, level: 'edit' }),
      ),
      { code: 'forbidden' },
    )
    await assert.rejects(
      t.app.read(reader, (tx) =>
        tx.execute(
          sql`SELECT app.access_request_contact(${team},${'x'},'{"kind":"site"}'::jsonb,'edit')`,
        ),
      ),
      { code: 'forbidden' },
    )
  })

  let first = ''
  await suite.test('repeated asks merge and are rate limited', async () => {
    const receipt = await as.ask(reader, { target: site, level: 'edit', reason: 'Ich pflege die Seite' })
    assert.ok('requestId' in receipt)
    assert.deepEqual([receipt.merged, receipt.approver], [false, 'Vera Lang'])
    first = receipt.requestId
    assert.deepEqual(await as.ask(reader, { target: site, level: 'edit' }), { error: 'rate_limited' })
    assert.equal(await t.app.write(manager, (tx) => requests.markRead(tx, [first])), 1)
    await t.admin.query(
      'UPDATE app.access_request SET last_asked_at=last_asked_at-120000,created_at=created_at-120000 WHERE id=$1',
      [first],
    )
    const merged = await as.ask(reader, { target: site, level: 'manage' })
    assert.ok('merged' in merged && merged.merged && merged.requestId === first)
    const row = await t.admin.query<{
      level: string
      reason: string | null
      approver_id: string | null
      approver_seen_at: string | null
    }>('SELECT level,reason,approver_id,approver_seen_at FROM app.access_request WHERE id=$1', [first])
    // A manager cannot grant manage, so the request goes to an admin or the owner at once.
    assert.deepEqual(
      [row.rows[0]?.level, row.rows[0]?.reason, row.rows[0]?.approver_id, row.rows[0]?.approver_seen_at],
      ['manage', 'Ich pflege die Seite', owner.subject, null],
    )
    await t.admin.query(
      "UPDATE app.access_request SET last_asked_at=last_asked_at-120000,level='edit',approver_id=$2 WHERE id=$1",
      [first, manager.subject],
    )
    const pending = await as.contact(reader, { target: site, level: 'edit' })
    assert.ok('pending' in pending && pending.pending?.requestId === first)
  })

  await suite.test('daily and organization limits', async () => {
    await t.admin.query(
      `INSERT INTO app.access_request(id,organization_id,requester_id,approver_id,kind,target_id,level,state,created_at,last_asked_at,expires_at,updated_at)
       SELECT gen_random_uuid(),$1,$2,$3,'site',gen_random_uuid(),'read','expired',$4::bigint,$4::bigint,$4::bigint+1,$4::bigint FROM generate_series(1,9)`,
      [team, reader.subject, owner.subject, Date.now() - 1000],
    )
    assert.deepEqual(await as.ask(reader, { target: { kind: 'all' }, level: 'read' }), {
      error: 'rate_limited',
    })
    await t.admin.query("DELETE FROM app.access_request WHERE requester_id=$1 AND state='expired'", [
      reader.subject,
    ])
    await t.admin.query(
      `INSERT INTO app.access_request(id,organization_id,requester_id,approver_id,kind,target_id,level,state,created_at,last_asked_at,expires_at,updated_at)
       SELECT gen_random_uuid(),$1,$2,$3,'site',gen_random_uuid(),'read','open',$4::bigint,$4::bigint,$4::bigint+86400000,$4::bigint FROM generate_series(1,199)`,
      [team, wide.subject, owner.subject, Date.now() - 100_000],
    )
    assert.deepEqual(await as.ask(reader, { target: { kind: 'all' }, level: 'read' }), {
      error: 'limit_reached',
    })
    await t.admin.query('DELETE FROM app.access_request WHERE requester_id=$1', [wide.subject])
  })

  await suite.test('only deciders see requests', async () => {
    assert.deepEqual(
      (await as.list(manager)).requests.map((r) => [r.id, r.mine, r.label, r.current.level]),
      [[first, true, 'garten.example', 'read']],
    )
    assert.deepEqual(
      (await as.list(owner)).requests.map((r) => [r.id, r.mine]),
      [[first, false]],
    )
    for (const who of [reader, viewer, finance]) assert.deepEqual(await as.list(who), { requests: [] })
    await assert.rejects(
      t.app.read(other, (tx) => requests.list(tx, team, 'f'.repeat(64))),
      { code: 'forbidden' },
    )
    const notices = await t.app.read(manager, (tx) => requests.notices(tx))
    assert.deepEqual(
      notices.items.map((n) => [n.id, n.kind, n.person, n.read]),
      [[first, 'asked', 'Eli Bach', false]],
    )
    assert.equal(notices.unread, 1)
  })

  await suite.test('managers only extend inside their area', async () => {
    for (const permission of [
      { scope: 'site', level: 'manage', targets: [a] },
      { scope: 'site', level: 'edit', targets: [a], billing: true },
      { scope: 'site', level: 'edit', targets: [a, b] },
      { scope: 'all', level: 'edit', targets: [] },
      { scope: 'customer', level: 'edit', targets: [customerA] },
    ])
      await assert.rejects(approve(manager, first, reader, permission), { code: 'forbidden' })
    assert.deepEqual(
      await approve(manager, first, reader, { scope: 'site', level: 'edit', targets: [a] }, 99),
      {
        error: 'conflict',
      },
    )
    const stale = await stamp(manager)
    await t.admin.query('UPDATE app.organization SET revision=revision+1 WHERE id=$1', [team])
    assert.deepEqual(
      await t.app.write(manager, async (tx) =>
        requests.decide(tx, team, stale, first, {
          decision: 'approve',
          revision: 1,
          memberRevision: 1,
          permission: { role: 'member', scope: 'site', level: 'edit', targets: [a], billing: false },
        } as never),
      ),
      { error: 'conflict' },
    )
    const readerStamp = await stamp(reader)
    assert.deepEqual(
      await approve(manager, first, reader, { scope: 'site', level: 'edit', targets: [a] }),
      {
        organizationId: team,
        requestId: first,
        state: 'approved',
      },
    )
    const member = await t.admin.query<{ level: string }>(
      'SELECT level FROM app.membership WHERE user_id=$1 AND organization_id=$2',
      [reader.subject, team],
    )
    assert.equal(member.rows[0]?.level, 'edit')
    const event = await t.admin.query(
      "SELECT actor,subject FROM app.organization_event WHERE organization_id=$1 AND action='permissions' ORDER BY at DESC LIMIT 1",
      [team],
    )
    assert.deepEqual(event.rows[0], { actor: manager.subject, subject: reader.subject })
    await assert.rejects(
      t.app.read(reader, (tx) => requests.list(tx, team, readerStamp)),
      { code: 'forbidden' },
    )
    const result = await t.app.read(reader, (tx) => requests.notices(tx))
    assert.deepEqual(
      result.items.map((n) => [n.kind, n.person, n.read]),
      [['approved', 'Vera Lang', false]],
    )
  })

  await suite.test('people outside the area go to an admin', async () => {
    const receipt = await as.ask(wide, { target: site, level: 'edit' })
    assert.ok('approver' in receipt && receipt.approver === 'Robin Keller')
    assert.deepEqual(await as.list(manager), { requests: [] })
    await assert.rejects(
      approve(manager, receipt.requestId, wide, { scope: 'site', level: 'edit', targets: [a, b] }),
      {
        code: 'forbidden',
      },
    )
    const own = await as.ask(viewer, { target: site, level: 'read' })
    assert.ok('requestId' in own)
    await assert.rejects(
      approve(owner, own.requestId, viewer, {
        scope: 'site',
        level: 'customer',
        targets: [a],
        billing: true,
      }),
      { code: 'forbidden' },
    )
  })

  await suite.test('declines notify the requester once', async () => {
    const receipt = await as.ask(wide, { target: { kind: 'all' }, level: 'read' })
    assert.ok('requestId' in receipt)
    assert.deepEqual(
      await as.decide(owner, receipt.requestId, {
        decision: 'decline',
        reason: 'Nicht in diesem Projekt',
      }),
      {
        organizationId: team,
        requestId: receipt.requestId,
        state: 'declined',
      },
    )
    const notices = await t.app.read(wide, (tx) => requests.notices(tx))
    const declined = notices.items.find((n) => n.id === receipt.requestId)
    assert.deepEqual(
      [declined?.kind, declined?.person, declined?.reason, declined?.label],
      ['declined', 'Robin Keller', 'Nicht in diesem Projekt', null],
    )
    assert.equal(notices.unread, 1)
    assert.equal(await t.app.write(wide, (tx) => requests.markRead(tx, [first])), 0)
    assert.equal(await t.app.write(wide, (tx) => requests.markRead(tx, [receipt.requestId])), 1)
    assert.equal((await t.app.read(wide, (tx) => requests.notices(tx))).unread, 0)
    assert.deepEqual(await as.decide(owner, receipt.requestId, { decision: 'decline' }), {
      error: 'not_found',
    })
  })

  await suite.test('expired and withdrawn requests disappear', async () => {
    const open = await t.admin.query<{ id: string }>(
      "SELECT id FROM app.access_request WHERE requester_id=$1 AND state='open'",
      [wide.subject],
    )
    const id = open.rows[0]!.id
    await t.admin.query('UPDATE app.access_request SET expires_at=last_asked_at+1 WHERE id=$1', [id])
    assert.ok(!(await as.list(owner)).requests.some((r) => r.id === id))
    assert.deepEqual(await as.decide(owner, id, { decision: 'decline' }), { error: 'not_found' })
    const again = await as.ask(wide, { target: site, level: 'edit' })
    assert.ok('merged' in again && !again.merged && again.requestId !== id)
    await t.admin.query(
      'UPDATE app.membership SET active=false WHERE user_id=$1 AND organization_id=$2',
      [wide.subject, team],
    )
    const state = await t.admin.query<{ state: string }>(
      'SELECT state FROM app.access_request WHERE id=$1',
      [again.requestId],
    )
    assert.equal(state.rows[0]?.state, 'withdrawn')
    assert.ok(!(await as.list(owner)).requests.some((r) => r.requester.id === wide.subject))
  })

  await suite.test('one approval settles every covered ask', async () => {
    const site_ = await as.ask(viewer, {
      target: { kind: 'customer', customerId: customerA },
      level: 'read',
    })
    const all = await t.admin.query<{ id: string }>(
      "SELECT id FROM app.access_request WHERE requester_id=$1 AND state='open' AND kind='site'",
      [viewer.subject],
    )
    assert.ok('requestId' in site_)
    assert.deepEqual(
      await approve(owner, all.rows[0]!.id, viewer, {
        scope: 'customer',
        level: 'read',
        targets: [customerA],
      }),
      { organizationId: team, requestId: all.rows[0]!.id, state: 'approved' },
    )
    const states = await t.admin.query(
      'SELECT state,decided_by FROM app.access_request WHERE requester_id=$1 ORDER BY created_at',
      [viewer.subject],
    )
    assert.deepEqual(states.rows, [
      { state: 'approved', decided_by: owner.subject },
      { state: 'approved', decided_by: owner.subject },
    ])
  })
})
