import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import { operatorBoard } from '@crawlfoundry/database'
import { sendOperatorReport } from '@crawlfoundry/core/worker'
import { operatorUserService } from '@crawlfoundry/core/operator-users'
import { startAudit } from '@crawlfoundry/core'
import { setup, euro, standard } from '../setup.ts'
import { value } from './connect-link-fixture.ts'
import { inCloud } from './signup-fixture.ts'

await test('the cloud operator sees settled charges per person and channel, separate from links', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor, reader, other, org, foreignOrg, c } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const local = operatorUserService(t.app, 'https://seo.example')
  const { users } = await local.users(owner, { page: 1 })
  for (const key of ['cloudUsed', 'cloudCents', 'connectCents', 'connectLinks'])
    assert.ok(users.every((u) => !(key in u)))
  await using cloud = await inCloud(t)
  const service = operatorUserService(cloud.system.app, 'https://seo.example')
  await assert.rejects(service.users(other, { page: 1 }), { code: 'forbidden' })
  await assert.rejects(service.users(owner, { page: 1 }), { code: 'forbidden' })
  await t.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [owner.subject])
  await t.admin.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  await t.admin.query(
    `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,
       key_hash,price_version,issued_at,redeemed_at,term,monthly_limit,label,origin,peer_epoch,held,held_at)
     SELECT gen_random_uuid(),'cloud',m.organization_id,m.user_id,m.incarnation,$1,gen_random_uuid(),
       repeat('a',64),2,1,r.redeemed,2,500,'Office','https://seo.example',gen_random_uuid(),r.held,r.since
     FROM app.membership m CROSS JOIN (VALUES (2,NULL,NULL),(2,'paused',3),(NULL,NULL,NULL)) r(redeemed,held,since)
     WHERE m.organization_id=$2 AND m.user_id=$3`,
    [t.epoch, org, owner.subject],
  )
  await t.admin.query("SELECT app.org_event($1,'addSite',$2,$3,'free.example',NULL,NULL)", [
    foreignOrg,
    other.subject,
    c,
  ])
  const reserve = async (source: string, person: string, charge?: number) => {
    const args = [org, source, randomUUID()]
    assert.equal(
      await value(t.admin, 'billing.wallet_reserve($1,$2,$3,$4,100,100,1,$5)', [
        ...args,
        person,
        Date.now(),
      ]),
      true,
    )
    if (charge !== undefined)
      assert.equal(
        await value(t.admin, 'billing.wallet_settle($1,$2,$3,$4,$5)', [...args, charge, Date.now()]),
        true,
      )
  }
  await reserve('connect', owner.subject, 21)
  await reserve('audit', editor.subject, 37)
  await reserve('market', editor.subject, 10)
  await reserve('audit', reader.subject, 0)
  await reserve('market', reader.subject)
  const list = async () => (await service.users(owner, { page: 1 })).users
  const rows = await list()
  const usage = (id: string) => {
    const row = rows.find((u) => u.id === id)!
    return [row.cloudUsed, row.cloudCents, row.connectCents, row.connectLinks]
  }
  assert.deepEqual(usage(owner.subject), [false, 0, 21, 2])
  assert.deepEqual(usage(editor.subject), [true, 47, 0, 0])
  assert.deepEqual(usage(reader.subject), [false, 0, 0, 0])
  assert.deepEqual(usage(other.subject), [true, 0, 0, 0])
  await t.admin.query("UPDATE billing.connect_grant SET revoked_at=4,ended='payer' WHERE held IS NULL")
  assert.partialDeepStrictEqual(
    (await list()).find((u) => u.id === owner.subject),
    {
      connectCents: 21,
      connectLinks: 1,
    },
  )
})

await test('operator reads and controls require an operator session and a hosted second factor', async () => {
  await using t = await setup({ price: 100, passwordHash: 'a'.repeat(100) })
  const { owner, editor, other, org, foreignOrg, grant, apiKey } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  assert.equal((await operatorBoardService(t.app).attention(owner)).dailyMail, false)
  await using cloud = await inCloud(t)
  const { app } = cloud.system
  const board = operatorBoardService(app)
  const users = operatorUserService(app, 'https://seo.example')
  const period = { from: Date.now() - 86400000, until: Date.now() + 86400000 }
  const stop = { channel: 'connect', supplier: 'dataforseo', confirmed: true } as const
  const credit = { requestId: randomUUID(), cents: 150, reason: 'Kulanz' }
  const forbidden = { code: 'forbidden' }
  for (const actor of [editor, other, owner, grant.identity, apiKey.identity]) {
    await assert.rejects(board.attention(actor), forbidden)
    await assert.rejects(board.figures(actor, period), forbidden)
    await assert.rejects(board.causes(actor, period.from), forbidden)
    await assert.rejects(board.queues(actor), forbidden)
    await assert.rejects(board.runs(actor, { state: 'all', since: 0, cursor: null }), forbidden)
    await assert.rejects(board.organization(actor, org), forbidden)
    await assert.rejects(board.stop(actor, stop), forbidden)
    await assert.rejects(board.stopAll(actor, { confirmed: true }), forbidden)
    await assert.rejects(board.daily(actor, { enabled: false }), forbidden)
    await assert.rejects(users.credit(actor, org, credit), forbidden)
  }
  await t.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [owner.subject])
  const initial = await board.attention(owner)
  assert.equal((await board.queues(owner)).length, initial.queues.length)
  assert.equal(initial.dailyMail, true)
  assert.equal(initial.connectLimitCents, null)
  const result = await Promise.all([board.stop(owner, stop), board.stop(owner, stop)])
  assert.equal(result.filter((r) => r.changed).length, 1)
  assert.deepEqual((await board.attention(owner)).sales, [
    { channel: 'connect', supplier: 'dataforseo', open: false },
  ])
  await t.admin.query("SELECT billing.set_connect_supply_limit(1000,'operator')")
  const lower = { cents: 400, expectedCents: 1000, confirmed: true } as const
  const never = () =>
    new Promise<never>(() => {
      assert.fail('a reduction needs no proof')
    })
  await assert.rejects(board.limit(other, lower, never, never), forbidden)
  assert.deepEqual(await board.limit(owner, lower, never, never), { changed: true })
  assert.deepEqual(await board.limit(owner, lower, never, never), { changed: false })
  await assert.rejects(board.limit(owner, { ...lower, cents: 500 }, never, never), { code: 'conflict' })
  assert.equal((await board.attention(owner)).connectLimitCents, 400)
  const events = await t.admin.query<{ event: string }>(
    "SELECT event FROM app.system_event WHERE actor=$1 AND (event LIKE 'connect_limit:%' OR event LIKE 'sales_stopped:%') ORDER BY event",
    [owner.subject],
  )
  assert.deepEqual(
    events.rows.map((r) => r.event),
    ['connect_limit:1000:400', 'sales_stopped:connect:dataforseo'],
  )
  const raise = { cents: 750, expectedCents: 400, confirmed: true, password: 'sample' } as const
  await assert.rejects(
    board.limit(owner, raise, () => Promise.resolve(false), never),
    forbidden,
  )
  await assert.rejects(
    board.limit(owner, raise, () => Promise.resolve(true), never),
    forbidden,
  )
  const withCode = { ...raise, code: '123456' }
  await assert.rejects(
    board.limit(
      owner,
      withCode,
      () => Promise.resolve(true),
      () => Promise.resolve(false),
    ),
    forbidden,
  )
  assert.equal((await board.attention(owner)).connectLimitCents, 400)
  const ok = await board.limit(
    owner,
    withCode,
    () => Promise.resolve(true),
    (id, code) => Promise.resolve(id === owner.subject && code === withCode.code),
  )
  assert.equal(ok.changed, true)
  assert.equal((await board.attention(owner)).connectLimitCents, 750)
  const before = await board.organization(owner, org)
  await Promise.all([users.credit(owner, org, credit), users.credit(owner, org, credit)])
  await assert.rejects(users.credit(owner, foreignOrg, credit), { code: 'conflict' })
  await assert.rejects(users.credit(owner, org, { ...credit, requestId: randomUUID(), reason: '  ' }))
  const after = await board.organization(owner, org)
  assert.equal(after.balanceCents, before.balanceCents + 150)
  assert.ok(after.members.every((m) => m.id !== other.subject))
  await t.admin.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  const ref = randomUUID()
  assert.equal((await board.figures(owner, period)).balanceGiftCents, 150)
  assert.equal(
    await value(t.admin, "billing.wallet_reserve($1,'audit',$2,$3,100,100,1,$4)", [
      org,
      ref,
      owner.subject,
      Date.now(),
    ]),
    true,
  )
  assert.equal((await board.figures(owner, period)).balanceGiftCents, 150)
  assert.equal(
    await value(t.admin, "billing.wallet_settle($1,'audit',$2,83,$3)", [org, ref, Date.now()]),
    true,
  )
  const figures = await board.figures(owner, period)
  assert.equal(figures.balanceGiftCents, 67)
  assert.partialDeepStrictEqual(figures.total, { revenueCents: 0, giftCents: 83, marginCents: 0 })
  assert.equal(
    figures.daily.reduce((sum, row) => sum + row.giftCents, 0),
    83,
  )
  await t.admin.query(`INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
    VALUES('smtp.example',465,'tls','post@seo.example',1,1)`)
  const worker = await cloud.system.worker()
  try {
    await board.daily(owner, { enabled: false })
    assert.equal(await sendOperatorReport(worker), false)
    await board.daily(owner, { enabled: true })
    const yesterday = Math.floor(Date.now() / 86400000) * 86400000 - 43200000
    const lot = randomUUID()
    await t.admin.query(
      "SELECT billing.grant_paid($1,gen_random_uuid(),$2,$3,1000,$4,1190,190,20,1,'tax-19','eur-1')",
      [org, lot, owner.subject, yesterday],
    )
    await t.admin.query('SELECT billing.reverse($1,gen_random_uuid(),$2,250,$3,NULL,true)', [
      org,
      lot,
      yesterday,
    ])
    const daily = await worker.process((tx) => operatorBoard.dailyReport(tx))
    assert.equal(daily?.deposits, 750)
    const from = Math.floor(yesterday / 86400000) * 86400000
    const sameDay = await board.figures(owner, { from, until: from + 86400000 })
    assert.deepEqual(daily?.figures, sameDay.total)
    assert.partialDeepStrictEqual(daily?.figures, {
      chargebackCents: 250,
      uncoveredCents: 0,
      paymentFeeCents: 20,
      marginCents: -20,
    })
    await Promise.all([sendOperatorReport(worker), sendOperatorReport(worker)])
    assert.equal(await sendOperatorReport(worker), false)
    const mail = await t.admin.query<{ text_body: string }>(
      "SELECT text_body FROM app.mail_outbox WHERE idempotency LIKE 'operator:daily:%'",
    )
    assert.equal(mail.rowCount, 1)
    assert.match(mail.rows[0]!.text_body, /Umsatz|Revenue/)
  } finally {
    await worker.close()
  }
})

await test('operator runs expose work and age without inputs or queue data', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor, a, org } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const board = operatorBoardService(t.app)
  await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  const filter = { state: 'queued', since: 0, cursor: null } as const
  const { items } = await board.runs(owner, filter)
  const job = items.find((r) => r.kind === 'audit')
  assert.ok(job)
  const { id, startedAt, kind } = job
  assert.equal(job.organizationId, org)
  assert.equal(job.organization, (await board.organization(owner, org)).name)
  assert.equal(job.maximumCents, 100)
  assert.deepEqual(Object.keys(job).sort(), [
    'ageMs',
    'id',
    'kind',
    'maximumCents',
    'organization',
    'organizationId',
    'reason',
    'startedAt',
    'state',
  ])
  const page = await board.runs(owner, { ...filter, cursor: { id, startedAt, kind } })
  assert.equal(
    page.items.some((r) => r.id === id),
    false,
  )
  const queues = await board.queues(owner)
  assert.ok(queues.some((q) => q.waiting > 0 && q.oldestMs !== null))
  assert.ok((await board.organization(owner, org)).runs.some((r) => r.id === id))
  await t.admin.query('UPDATE jobs.operation SET created_at=created_at-3456000000 WHERE id=$1', [id])
  assert.equal((await board.attention(owner)).runs.stalled, 1)
  const open = (await board.organization(owner, org)).runs.find((r) => r.id === id)
  assert.equal(open?.maximumCents, 100)
  assert.deepEqual((await board.organization(owner, org)).open, { runs: 1, maximumCents: 100 })
})

await test('operator causes count each run once and page inside the chosen reason', async () => {
  await using t = await setup({ price: 100 })
  const { owner, editor, a, org, foreignOrg } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const board = operatorBoardService(t.app)
  const since = Date.now() - 86400000
  const old = since - 40 * 86400000
  assert.deepEqual((await board.organization(owner, org)).open, { runs: 0, maximumCents: 0 })
  await startAudit(t.app, editor, a, randomUUID(), standard, euro)
  await t.admin.query(
    "UPDATE jobs.operation SET status='acceptance_unknown',created_at=$1,reason='reconcile' WHERE organization_id=$2",
    [old, org],
  )
  await t.admin.query(
    `INSERT INTO data.domain_check(organization_id,number,kind,domain,market_key,scope,actor,
       state,reason,simulated,created_at,finished_at)
     SELECT CASE WHEN n=51 THEN $2::uuid ELSE $1::uuid END,n,'links','private.example','global','{}',$3,
       CASE WHEN n IN (54,55) THEN 'running' ELSE 'failed' END,
       CASE WHEN n<=51 THEN 'account' WHEN n=52 THEN 'busy' WHEN n=53 THEN 'private detail' END,
       true,$4::bigint+CASE n WHEN 55 THEN -1 WHEN 56 THEN -1 ELSE n END,
       CASE WHEN n NOT IN (54,55) THEN $4::bigint+100 END FROM generate_series(1,56) n`,
    [org, foreignOrg, owner.subject, since],
  )
  const failed = { state: 'failed', organizations: 1, runs: 1, maximumCents: null }
  assert.deepEqual(await board.causes(owner, since), {
    since,
    items: [
      {
        state: 'unresolved',
        reason: 'reconcile',
        runs: 1,
        organizations: 1,
        oldestAt: old,
        maximumCents: 100,
      },
      { ...failed, reason: 'account', runs: 51, organizations: 2, oldestAt: since + 1 },
      { ...failed, reason: 'busy', oldestAt: since + 52 },
      { ...failed, reason: null, oldestAt: since + 53 },
      { ...failed, state: 'stalled', reason: null, oldestAt: since + 54 },
    ],
  })
  assert.deepEqual((await board.organization(owner, org)).open, { runs: 3, maximumCents: 100 })
  assert.deepEqual((await board.organization(owner, foreignOrg)).open, { runs: 0, maximumCents: 0 })
  const query = { state: 'failed', since, reason: 'account', cursor: null } as const
  const first = await board.runs(owner, query)
  assert.equal(first.more, true)
  assert.equal(first.items.length, 50)
  assert.ok(first.items.every((r) => r.reason === 'account'))
  const { startedAt, id, kind } = first.items[49]!
  const last = await board.runs(owner, { ...query, cursor: { startedAt, id, kind } })
  assert.equal(last.more, false)
  assert.deepEqual(
    last.items.map((r) => r.startedAt),
    [since + 1],
  )
  const none = await board.runs(owner, { ...query, reason: 'none' })
  assert.deepEqual(
    none.items.map((r) => r.startedAt),
    [since + 53],
  )
  const unresolved = { state: 'unresolved', since, cursor: null } as const
  assert.deepEqual((await board.runs(owner, unresolved)).items, [])
  const details = await board.runs(owner, { ...unresolved, reason: 'reconcile' })
  assert.deepEqual(
    details.items.map((r) => r.startedAt),
    [old],
  )
  await assert.rejects(board.causes(owner, since - 31 * 86400000), { code: 'invalid_request' })
})
