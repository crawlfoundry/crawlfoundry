import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { CustomerMonth } from '@crawlfoundry/contracts/agent/team'
import { agentConnections, organizationService, startAudit } from '@crawlfoundry/core'
import { organizations, readFunds, monthlyUsage } from '@crawlfoundry/database'
import { agentServer, without } from '../agent.ts'
import { euro, setup, standard } from '../setup.ts'
import { completeBillingAudit } from '../billing-audit.ts'
import { history, past } from './spending-fixture.ts'

await test('first daily cap binds today’s open holds, serialized edits and subsequent partial charges', async () => {
  await using t = await setup({ price: 100 })
  const { owner, org, a, b, editor } = t.fixture
  const service = organizationService(t.app, randomBytes(32))
  const info = async () => {
    const current = await t.app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(current)
    return current
  }
  const who = { ...owner, expectedAccess: (await info()).accessRevision }
  const set = (revision: number, maximumCents: number) =>
    service.change(who, org, { revision, change: { action: 'dailyLimit', maximumCents } })
  const daily = async () => (await service.funds(who, org)).limits.find((l) => l.period === 'daily')
  const before = await info()
  const { operationId } = await startAudit(t.app, owner, a, randomUUID(), standard, euro)
  await assert.rejects(set(before.revision, 99), { code: 'limit_reached' })
  assert.equal(await daily(), undefined)
  const changes = await Promise.allSettled([set(before.revision, 200), set(before.revision, 200)])
  assert.equal(changes.filter((v) => v.status === 'fulfilled').length, 1)
  await assert.rejects(set(before.revision, 400), { code: 'conflict' })
  assert.deepEqual(await daily(), {
    domain: null,
    unit: 'cents',
    period: 'daily',
    maximum: 200,
    consumed: 0,
    reserved: 100,
  })
  const orders = await Promise.allSettled(
    [a, b].map((site) => startAudit(t.app, owner, site, randomUUID(), standard, euro)),
  )
  assert.equal(orders.filter((v) => v.status === 'fulfilled').length, 1)
  assert.equal((await daily())?.reserved, 200)
  const worker = await t.worker()
  try {
    await completeBillingAudit(worker, operationId, 80)
  } finally {
    await worker.close()
  }
  assert.deepEqual(await daily(), {
    domain: null,
    unit: 'cents',
    period: 'daily',
    maximum: 200,
    consumed: 80,
    reserved: 100,
  })
  const current = await info()
  await assert.rejects(set(current.revision, 179), { code: 'limit_reached' })
  await set(current.revision, 180)
  assert.equal((await daily())?.maximum, 180)
  assert.deepEqual(
    (await service.activity(who, org, 1)).events
      .filter((e) => e.action === 'dailyLimit')
      .map((e) => [e.before, e.after])
      .sort(),
    [
      [null, '200'],
      ['200', '180'],
    ].sort(),
  )
  await t.admin.query(
    "UPDATE app.membership SET role='admin',scope='all' WHERE organization_id=$1 AND user_id=$2",
    [org, editor.subject],
  )
  const admin = await t.app.read(editor, (tx) => organizations.info(tx, org))
  assert.ok(admin)
  await assert.rejects(
    service.change({ ...editor, expectedAccess: admin.accessRevision }, org, {
      revision: admin.revision,
      change: { action: 'dailyLimit', maximumCents: 900 },
    }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    t.app.write(editor, (tx) =>
      organizations.change(
        tx,
        admin,
        { action: 'dailyLimit', maximumCents: 900 },
        null,
        () => ({}),
        randomUUID(),
      ),
    ),
    { code: 'forbidden' },
  )
  assert.equal((await daily())?.maximum, 180)
})

await test('a mixed month is rounded once and withheld in full after one purchase right is lost', async () => {
  await using t = await setup()
  const { owner, org, a, customerA } = t.fixture
  await t.admin.query("UPDATE app.customer SET name='Garden' WHERE id=$1", [customerA])
  const jobs = history(t.admin, {
    organization: org,
    workspace: a,
    customer: customerA,
    epoch: t.epoch,
    actor: owner.subject,
  })
  const time = { start: Date.UTC(2024, 1, 10), end: Date.UTC(2024, 1, 11) }
  await past(t.admin, async () => {
    await jobs.audit({ ...time, cents: 3 })
    await jobs.keywords({ ...time, state: 'partial', fees: ['0.005'], missing: ['0.02'] })
    await jobs.keywords({ ...time, unconfirmed: true })
  })
  await using server = await agentServer(t)
  const program = await server.connect('mcp', { whole: true })
  const request = { view: 'billing', month: '2024-02', customerId: customerA, markupBps: 7000 }
  const bill = (page: { limit?: number; cursor?: string } = {}) =>
    server.call(program, 'team_spending', { ...request, ...page })
  const full = await bill()
  assert.equal(full.status, 200)
  // (3 + 0.475) cents plus 70% is 5.9075 cents. Rounding the base first would give 7.
  const report = CustomerMonth.parse(full.body.data)
  assert.partialDeepStrictEqual(report, {
    markupBps: 7000,
    baseCents: 4,
    totalCents: 6,
    undeliveredCents: 2,
  })
  assert.deepEqual(
    report.items.map((l) => [l.service, l.basis, l.costEur]),
    [
      ['audit', 'platform', '0.03'],
      ['metrics', 'direct', '0.00475'],
      ['metrics', 'undelivered', '0.019'],
      ['metrics', 'unpriced', null],
    ],
  )
  const first = await bill({ limit: 1 })
  assert.equal(first.status, 200)
  assert.deepEqual(CustomerMonth.parse(first.body.data).items, report.items.slice(0, 1))
  const cursor = (first.body.page as { next: string }).next
  assert.ok(cursor)
  const revoked = await t.admin.query(
    "DELETE FROM app.grant_right WHERE grant_id=$1 AND area='keywords' AND need='buy'",
    [program.connection.id],
  )
  assert.equal(revoked.rowCount, 1)
  const next = await bill({ limit: 1, cursor })
  assert.equal(next.status, 400)
  assert.equal(next.body.error, 'invalid_request')
  const denied = await bill({ limit: 1 })
  assert.equal(denied.status, 403)
  for (const reply of [next, denied]) {
    assert.equal(reply.body.data, undefined)
    assert.doesNotMatch(reply.text, /Garden|costEur|baseCents|totalCents|undeliveredCents/)
  }
})

await test('customer month includes all 501 captures under the original customer, independent of wallet and current assignment', async () => {
  await using t = await setup()
  const { owner, org, a, customerA, customerB, customerC, editor, reader, apiKey } = t.fixture
  const service = organizationService(t.app, randomBytes(32))
  const name = '=SUM(1,2)'
  const request = { customerId: customerA, month: '2024-02', markupBps: 1250 }
  await t.admin.query('UPDATE app.customer SET name=$1 WHERE id=$2', [name, customerA])
  await assert.rejects(
    t.app.read(apiKey.identity, (tx) => monthlyUsage(tx, org, request)),
    { code: 'forbidden' },
  )
  await t.admin.query("UPDATE app.customer SET name='Next' WHERE id=$1", [customerB])
  await t.admin.query(
    'UPDATE app.membership SET billing=true WHERE organization_id=$1 AND user_id IN ($2,$3)',
    [org, editor.subject, reader.subject],
  )
  await t.admin.query(
    `WITH ops AS (
    INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,result_id,price,price_version,access_revision)
    SELECT gen_random_uuid(),$1,$2,$3,$4,'{}',case when i=0 then $5::bigint-1 when i=502 then $6::bigint
      when i=501 then $6::bigint-1 else $5::bigint end,'completed',gen_random_uuid(),2,4,'private'
    FROM generate_series(0,502) i RETURNING id,created_at,workspace_id,organization_id,actor
  ), requests AS (
    INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id)
    SELECT organization_id,'user:'||actor,'audit.start',gen_random_uuid(),'fixture',id FROM ops
  ), deliveries AS (
    INSERT INTO pgboss.job(name,id,data)
    SELECT 'audit-v1',id,jsonb_build_object('v',1,'operationId',id) FROM ops
  )
  INSERT INTO billing.journal(workspace_id,operation_id,entry,amount,created_at)
  SELECT workspace_id,id,b.entry,b.amount,created_at FROM ops CROSS JOIN (VALUES('reserve',2),('capture',1),('release',1)) b(entry,amount)`,
    [org, a, customerA, owner.subject, Date.UTC(2024, 1, 1), Date.UTC(2024, 2, 1)],
  )
  const current = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(current)
  const who = { ...owner, expectedAccess: current.accessRevision }
  await service.change(who, org, {
    revision: current.revision,
    change: { action: 'assign', workspaceId: a, customerId: customerB },
  })
  const latest = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(latest)
  await service.change(who, org, {
    revision: latest.revision,
    change: { action: 'customerMarkup', customerId: customerA, markupBps: 1800 },
  })
  const next = await service.billingReport(who, org, { customerId: customerA, month: '2024-03' })
  assert.equal(next.markupBps, 1800)
  assert.equal(next.totalCents, 2)
  assert.doesNotMatch(JSON.stringify(await service.view(who, org)), /markup/i)
  const page = await service.billingReport(who, org, request)
  assert.equal(page.customer.name, name)
  assert.deepEqual(
    page.lines.map((r) => [r.date, r.count, r.costEur]),
    [
      ['2024-02-01', 500, '5'],
      ['2024-02-29', 1, '0.01'],
    ],
  )
  assert.equal(page.baseCents, 501)
  assert.equal(page.totalCents, 564)
  await using server = await agentServer(t)
  const api = await server.connect('api', { whole: true })
  const path = `/api/v1/organizations/${org}/spending/billing-report?month=2024-02&customerId=`
  const bill = await server.rest(api, 'GET', path + customerA + '&markupBps=1250')
  assert.equal(bill.status, 200)
  assert.deepEqual(bill.body.data, {
    customer: page.customer,
    month: page.month,
    markupBps: page.markupBps,
    baseCents: page.baseCents,
    totalCents: page.totalCents,
    undeliveredCents: page.undeliveredCents,
    items: page.lines,
  })
  assert.deepEqual(bill.body.untrusted, ['customer.name'])
  assert.equal((await server.rest(api, 'GET', path + customerC)).status, 403)
  assert.equal((await server.rest(api, 'GET', path + customerA + '&markupBps=-1')).status, 400)
  const program = await server.connect('mcp', { whole: true })
  const input = { view: 'billing', customerId: customerA, month: request.month, limit: 1 }
  const saved = await server.call(program, 'team_spending', input)
  assert.equal(saved.status, 200)
  assert.partialDeepStrictEqual(saved.body.data, {
    markupBps: 1800,
    baseCents: 501,
    totalCents: 592,
    items: [page.lines[0]],
  })
  const cursor = (saved.body.page as { next: string }).next
  assert.ok(cursor)
  const more = await server.call(program, 'team_spending', { ...input, cursor })
  assert.partialDeepStrictEqual(more.body.data, { totalCents: 592, items: [page.lines[1]] })
  const sibling = await server.connect('mcp', { whole: true })
  const reused = await server.call(sibling, 'team_spending', { ...input, cursor })
  assert.equal(reused.status, 400)
  assert.equal(reused.body.error, 'invalid_request')
  const zero = await server.call(program, 'team_spending', { ...input, markupBps: 0 })
  assert.partialDeepStrictEqual(zero.body.data, { markupBps: 0, totalCents: 501 })
  const restricted = await server.connect('mcp', { whole: true, rights: without('audit', 'buy') })
  const denied = await server.call(restricted, 'team_spending', input)
  assert.equal(denied.status, 403)
  assert.doesNotMatch(denied.text, /SUM\(|costEur|totalCents/)
  await server.end(program)
  assert.equal((await server.call(program, 'team_spending', { ...input, cursor })).status, 401)

  const first = await server.call(sibling, 'team_spending', input)
  const nextPage = (first.body.page as { next: string }).next
  assert.ok(nextPage)
  await agentConnections.changeConnection(t.app, owner, org, sibling.connection.id, {
    rights: without('audit', 'buy'),
  })
  const stale = await server.call(sibling, 'team_spending', { ...input, cursor: nextPage })
  assert.deepEqual([stale.status, stale.body.error], [400, 'invalid_request'])
  assert.partialDeepStrictEqual(stale.body.fields, [{ path: 'cursor', issue: 'invalid_value' }])
  const fresh = await server.call(sibling, 'team_spending', input)
  assert.equal(fresh.status, 403)
  for (const reply of [stale, fresh]) assert.doesNotMatch(reply.text, /SUM\(|costEur|totalCents/)
  assert.doesNotMatch(JSON.stringify(page), /private|example|accessRevision|receipt|actor/)
  assert.equal(
    (await service.billingReport(who, org, { ...request, customerId: customerB })).totalCents,
    0,
  )
  assert.equal((await service.billingReport(who, org, { ...request, month: '2024-03' })).baseCents, 1)
  assert.equal((await t.app.read(owner, (tx) => readFunds(tx, org))).wallet, null)
  assert.equal((await t.app.read(owner, (tx) => readFunds(tx, org))).bookings.length, 500)
  assert.equal((await t.app.read(editor, (tx) => monthlyUsage(tx, org, request))).lines.length, 2)
  await assert.rejects(
    t.app.read(editor, (tx) => monthlyUsage(tx, org, { ...request, customerId: customerB })),
    { code: 'forbidden' },
  )
  await assert.rejects(
    t.app.read(owner, (tx) => monthlyUsage(tx, org, { ...request, customerId: customerC })),
    { code: 'forbidden' },
  )
  await assert.rejects(
    t.app.read(reader, (tx) => monthlyUsage(tx, org, request)),
    { code: 'forbidden' },
  )
  await assert.rejects(
    t.app.read(apiKey.identity, (tx) => monthlyUsage(tx, org, request)),
    { code: 'unauthorized' },
  )
})
