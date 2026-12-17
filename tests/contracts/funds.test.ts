import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Funds } from '@crawlfoundry/contracts/funds'
import { dashboard, organizationService, startAudit } from '@crawlfoundry/core'
import { complete, prepare } from '@crawlfoundry/core/worker'
import {
  organizations,
  readBalance,
  readFunds,
  work,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { setup, euro, standard } from '../setup.ts'
import { local } from '../../tools/local.ts'
import { login, expectProblem } from '../client.ts'
import { ok } from '../features.ts'

await test('the payer sees holds, partial settlement and release exactly once, with scoped counters', async () => {
  await using t = await setup({ price: 100 })
  const { org, owner, reader, other, apiKey, grantB, editor, a, b, c, customerB } = t.fixture
  const read = (who: Principal) => t.app.read(who, (tx) => readFunds(tx, org))
  const balance = (who: Principal) => t.app.read(who, (tx) => readBalance(tx, org))
  const denied = async (who: Principal) => {
    await assert.rejects(read(who), { code: 'forbidden' })
    await assert.rejects(balance(who), { code: 'forbidden' })
  }
  for (const who of [reader, other, apiKey.identity, grantB.identity, editor]) await denied(who)
  await t.admin.query(
    "INSERT INTO billing.budget VALUES ($1,'organization',$2,'cents','daily',500),($3,'workspace',$4,'jobs','parallel',2),($5,'workspace',$6,'pages','lifetime',80)",
    [randomUUID(), org, randomUUID(), a, randomUUID(), c],
  )
  const request = randomUUID()
  const { operationId } = await startAudit(t.app, owner, a, request, standard, euro)
  await startAudit(t.app, owner, a, request, standard, euro)
  await startAudit(t.app, owner, b, randomUUID(), standard, euro)
  await startAudit(t.app, other, c, randomUUID(), standard, euro)
  const before = await read(owner)
  assert.deepEqual(before.wallet, { balanceCents: 1000, reservedCents: 200 })
  assert.equal(before.bookings.length, 2)
  assert.equal(before.usage.reservations, 2)
  assert.equal(before.usage.chargedCents, 0)
  // Daily limit, the organization's default monthly limit and the site limit.
  assert.equal(before.limits.length, 3)
  assert.equal(before.limits[2]?.reserved, 1)

  const worker = await t.worker()
  try {
    const lease = await work.claim(worker, operationId, Date.now())
    assert.ok(lease)
    const step = await prepare(worker, lease, Date.now())
    assert.ok(step)
    await complete(worker, lease, Date.now(), {
      id: randomUUID(),
      effectId: step.effectId,
      charge: 80,
      metrics: { pagesChecked: 3, warningCount: 1, findingCount: 2, coverage: 'complete' },
    })
  } finally {
    await worker.close()
  }
  const after = await read(owner)
  assert.deepEqual(await balance(owner), { organizationId: org, availableCents: 820 })
  assert.deepEqual(after.wallet, { balanceCents: 920, reservedCents: 100 })
  assert.deepEqual(after.usage, {
    from: (Math.floor(after.asOf / 86400000) - 29) * 86400000,
    reservations: 2,
    captures: 1,
    releases: 1,
    chargedCents: 80,
  })
  assert.deepEqual(after.limits, [
    { domain: null, unit: 'cents', period: 'daily', maximum: 500, reserved: 100, consumed: 80 },
    { domain: null, unit: 'cents', period: 'monthly', maximum: 5000, reserved: 100, consumed: 80 },
    { domain: 'garten.example', unit: 'jobs', period: 'parallel', maximum: 2, reserved: 0, consumed: 0 },
  ])
  const entries = after.bookings.filter((row) => row.reference === operationId)
  assert.deepEqual(Object.fromEntries(entries.map((row) => [row.entry, row.amountCents])), {
    reserve: 100,
    capture: 80,
    release: 20,
  })
  assert.ok(entries.every((row) => row.domain === 'garten.example' && row.priceVersion === 1))
  assert.equal(after.bookings.length, 4)
  assert.equal(after.more, false)

  await t.admin.query("UPDATE app.membership SET billing=true,scope='none' WHERE user_id=$1", [
    reader.subject,
  ])
  const finance = await read(reader)
  assert.deepEqual(finance.usage, after.usage)
  assert.deepEqual(finance.wallet, after.wallet)
  assert.deepEqual(finance.limits, after.limits.slice(0, 2))
  assert.deepEqual(
    finance.bookings,
    after.bookings.map((b) => ({ ...b, domain: null })),
  )
  for (const secret of ['.example', a, b, c, owner.subject, 'pagesChecked', 'audit'])
    assert.ok(!JSON.stringify(finance).includes(secret))
  await t.admin.query("UPDATE app.membership SET scope='site' WHERE user_id=$1", [reader.subject])
  const assigned = await read(reader)
  assert.deepEqual(
    assigned.bookings,
    after.bookings.map((row) => (row.reference === operationId ? row : { ...row, domain: null })),
  )
  await t.admin.query("UPDATE app.customer SET name='Other customer' WHERE id=$1", [customerB])
  await t.app.write(owner, async (tx) => {
    const info = await organizations.info(tx, org)
    assert.ok(info)
    const moved = await organizations.change(
      tx,
      info,
      { action: 'assign', workspaceId: a, customerId: customerB },
      null,
      () => ({}),
      randomUUID(),
    )
    assert.deepEqual(moved, { organizationId: org, workspaceId: a })
  })
  assert.ok((await read(reader)).bookings.every((row) => row.domain === null))
  // Billing can still see the payer's transactions. It cannot grant access
  // to the old customer's audits, even immediately after the owner's read.
  const ownerView = (await dashboard(t.app, owner)).sites.find((s) => s.workspaceId === a)
  assert.ok(ownerView?.latest)
  assert.equal(
    ownerView.operations.find((o) => o.operationId === operationId)?.auditId,
    ownerView.latest.auditId,
  )
  const movedView = (await dashboard(t.app, reader)).sites.find((s) => s.workspaceId === a)
  assert.ok(movedView)
  assert.equal(movedView.latest, null)
  assert.deepEqual(movedView.operations, [])
  assert.equal(movedView.counts, undefined)
  const member = await t.app.read(reader, (tx) => organizations.info(tx, org))
  assert.ok(member)
  let revoked = false
  const revokeAfterRead: Database['read'] = async (actor, run) => {
    const snapshot = await t.app.read(actor, run)
    if (!revoked) {
      await t.admin.query('UPDATE app.membership SET billing=false WHERE user_id=$1', [reader.subject])
      revoked = true
    }
    return snapshot
  }
  const service = organizationService({ ...t.app, read: revokeAfterRead }, randomBytes(32))
  await assert.rejects(service.funds({ ...reader, expectedAccess: member.accessRevision }, org), {
    code: 'forbidden',
  })
  assert.ok(revoked)
  await t.admin.query('UPDATE app.membership SET billing=true WHERE user_id=$1', [reader.subject])
  const restored = await t.app.read(reader, (tx) => organizations.info(tx, org))
  assert.ok(restored)
  revoked = false
  await assert.rejects(service.balance({ ...reader, expectedAccess: restored.accessRevision }, org), {
    code: 'forbidden',
  })
  assert.ok(revoked)
  await t.admin.query('UPDATE app.membership SET active=false,billing=true WHERE user_id=$1', [
    reader.subject,
  ])
  await denied(reader)
  await t.admin.query("UPDATE app.membership SET role='admin',scope='all' WHERE user_id=$1", [
    editor.subject,
  ])
  assert.deepEqual((await read(editor)).wallet, after.wallet)
  await t.admin.query(
    "UPDATE app.membership SET role='member',level='customer',scope='customer' WHERE user_id=$1",
    [editor.subject],
  )
  await denied(editor)
})

await test('no prepaid balance is fabricated for local usage and the period excludes older entries', async () => {
  await using t = await setup()
  const { owner, org, a } = t.fixture
  const read = () => t.app.read(owner, (tx) => readFunds(tx, org))
  const empty = await read()
  assert.equal(empty.wallet, null)
  assert.deepEqual(empty.bookings, [])
  const { operationId } = await startAudit(t.app, owner, a, randomUUID(), standard)
  await t.admin.query('UPDATE billing.journal SET created_at=$1 WHERE operation_id=$2', [
    empty.usage.from - 1,
    operationId,
  ])
  await startAudit(t.app, owner, a, randomUUID(), standard)
  const funds = await read()
  assert.equal(funds.wallet, null)
  assert.equal(funds.bookings.length, 2)
  assert.equal(funds.usage.reservations, 1)
  assert.equal(funds.usage.chargedCents, 0)
})

await test('the funds endpoint binds the live session and finance grant to a single organization', async () => {
  await using t = await local({ worker: false })
  const { org, foreignOrg, owner, a, reader } = t.fixture
  const db = new Client({ connectionString: t.urls.migrate })
  await db.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => db.end())
  await startAudit(t.db, owner, a, randomUUID(), standard)
  await db.query(
    "UPDATE app.membership SET billing=true,scope='none' WHERE organization_id=$1 AND user_id=$2",
    [org, reader.subject],
  )
  const cookie = await login(t, 'reader')
  const root = t.origin + '/api/v1'
  const dashboard = Dashboard.parse(await ok(await fetch(root + '/dashboard', { headers: { cookie } })))
  assert.deepEqual(dashboard.sites, [])
  const currentAccess = async () => {
    const info = await t.db.read(reader, (tx) => organizations.info(tx, org))
    assert.ok(info)
    return info.accessRevision
  }
  const stamp = await currentAccess()
  const call = (
    team: string = org,
    access = stamp,
    session = dashboard.identity.session,
    area = 'funds',
  ) =>
    fetch(root + '/organizations/' + team + '/' + area, {
      headers: { cookie, 'X-Crawl-Session': session, 'X-Crawl-Access': access },
    })
  const total = (team: string = org, access = stamp) =>
    call(team, access, dashboard.identity.session, 'balance')
  const summary = await total()
  assert.match(summary.headers.get('cache-control') ?? '', /no-store/)
  assert.deepEqual(await ok(summary), { organizationId: org, availableCents: null })
  await db.query('UPDATE billing.wallet SET price=50 WHERE organization_id=$1', [org])
  assert.deepEqual(await ok(await total()), { organizationId: org, availableCents: 0 })
  assert.ok(!JSON.stringify(dashboard).includes('availableCents'))
  await expectProblem(await total(foreignOrg), 404)
  await expectProblem(await total(org, '0'.repeat(64)), 403)
  const response = await call()
  const funds = Funds.parse(await ok(response))
  assert.match(response.headers.get('cache-control') ?? '', /no-store/)
  assert.equal(funds.organizationId, org)
  assert.equal(funds.usage.reservations, 1)
  assert.equal(funds.bookings[0]?.domain, null)
  assert.ok(!JSON.stringify(funds).includes('.example'))
  await expectProblem(await call(foreignOrg), 404)
  await expectProblem(await call(org, '0'.repeat(64)), 403)
  await expectProblem(await call(org, stamp, ''), 403)
  await db.query('UPDATE app.membership SET billing=false WHERE organization_id=$1 AND user_id=$2', [
    org,
    reader.subject,
  ])
  await expectProblem(await call(), 403)
  await expectProblem(await call(org, await currentAccess()), 403)
  await expectProblem(await total(), 403)
  await expectProblem(await total(org, await currentAccess()), 403)
})
