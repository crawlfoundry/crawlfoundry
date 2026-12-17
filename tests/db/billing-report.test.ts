import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { organizationService, startAudit } from '@crawlfoundry/core'
import { complete, prepare } from '@crawlfoundry/core/worker'
import { organizations, readFunds, work, monthlyUsage } from '@crawlfoundry/database'
import { euro, setup, standard } from '../setup.ts'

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
