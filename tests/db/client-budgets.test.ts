import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { VisibilityState } from '@crawlfoundry/contracts/visibility'
import { PreviewedSchedule } from '@crawlfoundry/contracts/agent/automation'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import type { OrganizationChange, Permission } from '@crawlfoundry/contracts/organization'
import {
  Fault,
  organizationService,
  purchaseService,
  quoteMarket,
  startAudit,
  storeDocument,
} from '@crawlfoundry/core'
import {
  bind,
  listScopes,
  organizations,
  spendLimits,
  visibilityRuns,
  type Principal,
} from '@crawlfoundry/database'
import { moduleCommand, moduleQuery } from '../../packages/core/src/modules.ts'
import { completeBillingAudit } from '../billing-audit.ts'
import { euro, setup, standard, type TestSystem } from '../setup.ts'
import { buying, selfHosted } from '../purchases.ts'
import { connectShop } from '../connect-shop.ts'
import { answer, briefSystem, click, useful } from './company-brief-fixture.ts'
import { value } from './connect-link-fixture.ts'
import { connectShop as checkShop } from './domain-checks-shop.ts'
import { handovers } from './handover.ts'
import { playedSupplier } from './market-channel-fixture.ts'
import { date, market } from './market-lists-fixture.ts'

async function clients(t: Pick<TestSystem, 'app' | 'admin' | 'fixture'>) {
  const { org, owner, a, customerA, customerB } = t.fixture
  const service = organizationService(t.app, randomBytes(32))
  await t.admin.query(
    "UPDATE app.customer SET name=CASE WHEN id=$1 THEN 'Garden' ELSE 'Bikes' END WHERE organization_id=$2",
    [customerA, org],
  )
  async function session(actor: Principal) {
    const info = await t.app.read(actor, (tx) => organizations.info(tx, org))
    assert.ok(info)
    return { actor: { ...actor, expectedAccess: info.accessRevision }, revision: info.revision }
  }
  async function change(change: OrganizationChange, who: Principal = owner) {
    const { actor, revision } = await session(who)
    return service.change(actor, org, { revision, change })
  }
  const customer = (maximumCents: number | null, who = owner) =>
    change({ action: 'customerBudget', customerId: customerA, maximumCents }, who)
  const site = (maximumCents: number | null, who = owner) =>
    change({ action: 'siteBudget', workspaceId: a, maximumCents }, who)
  const ceiling = (ceilingCents: number | null) =>
    change({ action: 'budgetCeiling', kind: 'workspace', target: a, ceilingCents })
  const read = async (who: Principal = owner) => service.budgets((await session(who)).actor, org)
  const item = async (id: string) =>
    (await read()).items.find((row) => row.target === id) ?? assert.fail()
  const buy = () => startAudit(t.app, owner, a, randomUUID(), standard, euro)
  const move = () => change({ action: 'assign', workspaceId: a, customerId: customerB })
  const preview = (amount: number, who: Principal = owner) =>
    t.app.read(who, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      return spendLimits.purchase(tx, scope, amount, 'keywords')
    })
  return { service, session, change, customer, site, ceiling, read, item, buy, move, preview }
}

await test('one of two websites gives no client authority, a delegation needs live manage access', async () => {
  await using t = await setup()
  const { a, b, customerA, editor, org, owner, apiKey, customerC, c } = t.fixture
  const p = await clients(t)
  await p.change({ action: 'assign', workspaceId: b, customerId: customerA })
  // Changing the editor's scope revokes this key.
  const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
  assert.ok(info)
  const cmd = { action: 'siteBudget', workspaceId: a, maximumCents: 1 } as const
  assert.throws(() => p.service.change(apiKey.identity, org, { revision: info.revision, change: cmd }), {
    code: 'forbidden',
  })
  await assert.rejects(
    t.app.write(apiKey.identity, (tx) => organizations.change(tx, info, cmd, null, () => ({}), org)),
    { code: 'forbidden' },
  )
  const permission = { role: 'member', level: 'manage', scope: 'site', billing: false } as const
  const userId = editor.subject
  await p.change({ action: 'permissions', userId, permission: { ...permission, targets: [a] } })
  await assert.rejects(
    t.app.read(apiKey.identity, (tx) => listScopes(tx, a)),
    {
      code: 'unauthorized',
    },
  )
  await assert.rejects(p.customer(100, editor), { code: 'forbidden' })
  await assert.rejects(p.site(100, editor), { code: 'forbidden' })
  const delegate = { action: 'budgetDelegate', workspaceId: a, userId, enabled: true } as const
  await assert.rejects(p.change(delegate, editor), { code: 'forbidden' })
  await p.change(delegate)
  await p.ceiling(200)
  const managed = await p.item(a)
  assert.equal(managed.setBy, 'admin')
  assert.ok(managed.managers && managed.managers.count >= 2 && managed.managers.names.length <= 5)
  assert.ok(managed.managers.names.includes('Jana Wolf'))
  assert.ok(managed.managers.names.includes('Robin Keller'))
  assert.equal((await p.read(editor)).items[0]?.managers, null)
  await p.site(120, editor)
  assert.equal((await p.item(a)).setBy, 'manager')
  await assert.rejects(p.site(201, editor), { code: 'limit_reached' })
  await assert.rejects(p.site(null, editor), { code: 'limit_reached' })
  assert.deepEqual(
    (await p.read(editor)).items.map((i) => i.target),
    [a],
  )
  await p.change({ ...delegate, enabled: false })
  await assert.rejects(p.site(80, editor), { code: 'forbidden' })
  await p.change({
    action: 'permissions',
    userId,
    permission: { ...permission, scope: 'customer', targets: [customerA] },
  })
  await p.customer(95)
  assert.equal((await p.item(customerA)).setBy, 'admin')
  await p.customer(110, editor)
  assert.equal((await p.item(customerA)).setBy, 'manager')
  await p.change({ action: 'budgetCeiling', kind: 'customer', target: customerA, ceilingCents: 115 })
  await assert.rejects(p.customer(116, editor), { code: 'limit_reached' })
  await assert.rejects(p.customer(null, editor), { code: 'limit_reached' })
  await assert.rejects(p.site(100, editor), { code: 'forbidden' })
  await assert.rejects(p.site(111), { code: 'limit_reached' })
  await assert.rejects(p.change({ action: 'customerBudget', customerId: customerC, maximumCents: 0 }), {
    code: 'forbidden',
  })
  await assert.rejects(p.change({ action: 'siteBudget', workspaceId: c, maximumCents: 0 }), {
    code: 'forbidden',
  })
  const events = await p.service.activity((await p.session(owner)).actor, org, 1)
  for (const action of ['customerBudget', 'siteBudget', 'budgetDelegate', 'budgetCeiling'])
    assert.ok(events.events.some((event) => event.action === action))
})

await test('a returning manager needs a new delegation for the same website', async () => {
  await using t = await setup()
  const { a, b, editor, org } = t.fixture
  const p = await clients(t)
  const userId = editor.subject
  const permission: Permission = {
    role: 'member',
    level: 'manage',
    scope: 'site',
    targets: [a],
    billing: false,
  }
  const delegate = { action: 'budgetDelegate', workspaceId: a, userId, enabled: true } as const
  await p.change({ action: 'permissions', userId, permission })
  await assert.rejects(p.change({ ...delegate, workspaceId: b }), { code: 'forbidden' })
  await p.change(delegate)
  await p.change(delegate)
  assert.deepEqual((await p.read()).delegates, [{ workspaceId: a, userId }])
  await p.change({ action: 'remove', userId })
  await t.admin.query('SELECT app.assign_member($1,$2,$3)', [org, userId, JSON.stringify(permission)])
  assert.deepEqual((await p.read()).delegates, [])
  await assert.rejects(p.site(0, editor), { code: 'forbidden' })
  await p.change(delegate)
  await p.site(0, editor)
  assert.equal((await p.item(a)).maximumCents, 0)
})

await test('new limits inherit this month, including open holds and their later partial capture', async () => {
  await using t = await setup({ price: 100 })
  const { a, customerA } = t.fixture
  const p = await clients(t)
  await p.change({ action: 'monthlyLimit', maximumCents: 500, zone: 'Europe/Berlin' })
  await assert.rejects(p.site(501), { code: 'limit_reached' })
  const worker = await t.worker()
  try {
    await completeBillingAudit(worker, (await p.buy()).operationId, 80)
    const open = await p.buy()
    for (const id of [a, customerA])
      assert.partialDeepStrictEqual(await p.item(id), {
        maximumCents: null,
        setBy: null,
        usedCents: 180,
        reservedCents: 100,
        usageReason: null,
      })
    const conflict = { code: 'conflict', details: { reason: 'budget_held' } }
    await assert.rejects(p.customer(99), conflict)
    await p.customer(300)
    await p.site(250)
    await assert.rejects(p.ceiling(99), conflict)
    await p.ceiling(180)
    assert.partialDeepStrictEqual(await p.item(a), {
      maximumCents: 180,
      ceilingCents: 180,
      usedCents: 180,
      reservedCents: 100,
    })
    await completeBillingAudit(worker, open.operationId, 60)
    for (const id of [a, customerA])
      assert.partialDeepStrictEqual(await p.item(id), { usedCents: 140, reservedCents: 0 })
    await p.change({ action: 'monthlyLimit', maximumCents: 500, zone: 'America/New_York' })
    const zones = await t.admin.query<{ zone: string }>(
      `UPDATE billing.period_state s SET started_at=s.started_at-32*86400000::bigint
       FROM billing.budget b WHERE s.budget=b.id AND b.subject IN ($1,$2) RETURNING s.zone`,
      [a, customerA],
    )
    assert.deepEqual(
      zones.rows.map((r: { zone: string }) => r.zone),
      ['America/New_York', 'America/New_York'],
    )
    assert.equal((await p.item(a)).usedCents, 0)
    await spendLimits.rollPeriods(worker)
    assert.equal((await p.item(customerA)).usedCents, 0)
  } finally {
    await worker.close()
  }
})

await test('client and website keep only open holds across the budget month', async () => {
  await using t = await setup({ price: 100 })
  const { owner, org, a, customerA } = t.fixture
  const p = await clients(t)
  await p.change({ action: 'monthlyLimit', maximumCents: 500, zone: 'Europe/Berlin' })
  await p.customer(350)
  await p.site(250)
  const { actor } = await p.session(owner)
  async function check(consumed: number, reserved: number, left: number) {
    const funds = await p.service.funds(actor, org)
    assert.partialDeepStrictEqual(funds.customerLimits, [
      { customer: customerA, maximum: 350, consumed, reserved },
    ])
    const site = funds.limits.find((l) => l.domain === 'garten.example' && l.period === 'monthly')
    assert.partialDeepStrictEqual(site, { maximum: 250, consumed, reserved })
    for (const id of [customerA, a])
      assert.partialDeepStrictEqual(await p.item(id), {
        usedCents: consumed + reserved,
        reservedCents: reserved,
      })
    const exact = await p.preview(left)
    assert.partialDeepStrictEqual(exact, {
      blocked: false,
      limit: { scope: 'workspace', remainingCents: left },
    })
    assert.equal((await p.preview(left + 1)).blocked, true)
  }
  const worker = await t.worker()
  try {
    await completeBillingAudit(worker, (await p.buy()).operationId, 80)
    const open = await p.buy()
    await check(80, 100, 70)
    await t.admin.query(
      `UPDATE billing.period_state s SET started_at=billing.month_start(s.started_at-1,s.zone)
       FROM billing.budget b WHERE s.budget=b.id AND b.subject IN ($1,$2,$3) AND b.period='monthly'`,
      [org, customerA, a],
    )
    await check(0, 100, 150)
    await spendLimits.rollPeriods(worker)
    await check(0, 100, 150)
    await completeBillingAudit(worker, open.operationId, 60)
    await check(60, 0, 190)
  } finally {
    await worker.close()
  }
})

await test('parallel purchases cannot spend the same client allowance twice', async (suite) => {
  for (const [maximum, purchases, remaining] of [
    [150, 1, 50],
    [200, 2, 0],
  ] as const) {
    await suite.test(`${maximum} cents`, async () => {
      await using t = await setup({ price: 100 })
      const p = await clients(t)
      await p.customer(maximum)
      const attempts = await Promise.allSettled(Array.from({ length: 6 }, p.buy))
      const accepted = attempts.filter((a) => a.status === 'fulfilled')
      assert.equal(accepted.length, purchases)
      for (const result of attempts) {
        if (result.status === 'fulfilled') continue
        assert.ok(result.reason instanceof Fault)
        assert.equal(result.reason.code, 'limit_reached')
      }
      const { org, a, customerA } = t.fixture
      const jobs = await t.admin.query<{ id: string }>(
        'SELECT id FROM jobs.operation WHERE organization_id=$1 AND workspace_id=$2 AND customer_id=$3',
        [org, a, customerA],
      )
      assert.deepEqual(
        jobs.rows.map((r) => r.id).sort(),
        accepted.map((a) => a.value.operationId).sort(),
      )
      assert.partialDeepStrictEqual(await p.item(customerA), {
        maximumCents: maximum,
        usedCents: purchases * 100,
        reservedCents: purchases * 100,
      })
      const next = await p.preview(100)
      assert.equal(next.blocked, true)
      assert.equal(next.limit?.scope, 'customer')
      assert.equal(next.limit?.remainingCents, remaining)
    })
  }
})

await test('a move preserves the original client charge, the current spending group follows the website', async () => {
  await using t = await setup({ price: 100 })
  const p = await clients(t)
  const { org, owner, customerA, customerB } = t.fixture
  await p.customer(100)
  const worker = await t.worker()
  try {
    await completeBillingAudit(worker, (await p.buy()).operationId, 80)
  } finally {
    await worker.close()
  }
  await p.move()
  await p.change({ action: 'customerBudget', customerId: customerB, maximumCents: 100 })
  await p.buy()
  assert.equal((await p.item(customerA)).usedCents, 80)
  assert.equal((await p.item(customerB)).reservedCents, 100)
  const today = new Date().toISOString().slice(0, 10)
  const { actor } = await p.session(owner)
  const report = await p.service.spendingOverview(actor, org, {
    zone: 'UTC',
    period: { from: today, to: today },
    group: 'customer',
  })
  assert.equal(report.groups.find((part) => part.key === customerB)?.cents, 80)
  assert.equal(
    report.groups.some((part) => part.key === customerA),
    false,
  )
})

await test('handover discards the ceiling and delegation and starts with a jobs limit', async () => {
  await using t = await setup()
  const { owner, other, org, foreignOrg, a, editor } = t.fixture
  const p = await clients(t)
  await p.change({
    action: 'permissions',
    userId: editor.subject,
    permission: { role: 'member', scope: 'site', level: 'manage', targets: [a], billing: false },
  })
  await p.change({ action: 'budgetDelegate', workspaceId: a, userId: editor.subject, enabled: true })
  await p.ceiling(100)
  const fresh = await handovers(t).move([owner, org], [other, foreignOrg], a)
  const rows = await t.admin.query(
    `SELECT unit FROM billing.budget WHERE kind='workspace' AND subject=$2 AND maximum>0
     UNION ALL SELECT kind FROM billing.budget_ceiling WHERE target=$1::uuid
     UNION ALL SELECT user_id FROM app.budget_delegate WHERE workspace_id=$1::uuid`,
    [a, fresh],
  )
  assert.deepEqual(rows.rows, [{ unit: 'jobs' }])
})

await test('the original budget settles a call that was in flight during reassignment', async () => {
  await using t = await setup()
  const p = await clients(t)
  const { owner, customerA, customerB, a } = t.fixture
  const worker = await t.worker()
  try {
    const { briefs, play } = await briefSystem({ app: t.app, admin: t.admin, worker, owner })
    await p.customer(1000)
    await p.change({ action: 'customerBudget', customerId: customerB, maximumCents: 0 })
    play.reply = async () => {
      const reserved = (await p.item(customerA)).reservedCents
      assert.ok(reserved !== null && reserved > 0)
      await p.move()
      return answer(useful, '0.0123')
    }
    await briefs.write(owner, a, click(3))
    assert.partialDeepStrictEqual(await p.item(customerA), { usedCents: 2, reservedCents: 0 })
    assert.equal((await p.item(customerB)).usedCents, 0)
    await assert.rejects(briefs.write(owner, a, click(3)), { code: 'unavailable' })
  } finally {
    await worker.close()
  }
})

await test('the reason survives redaction and no free action is blocked', async () => {
  await using t = await setup()
  const p = await clients(t)
  const { a, reader, owner, editor, customerA } = t.fixture
  const preview = (who: Principal, amount = 1) => p.preview(amount, who)
  for (const kind of ['installation', 'person', 'member', 'host', 'workspace']) {
    const { rows } = await t.admin.query<{ id: string }>(
      `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
       SELECT gen_random_uuid(),$1,CASE $1 WHEN 'installation' THEN 'local' WHEN 'host' THEN domain
         WHEN 'person' THEN $2 WHEN 'member' THEN billing.member_subject(organization_id,$2) ELSE id::text END,
         'cents','lifetime',0 FROM app.workspace WHERE id=$3
       ON CONFLICT(kind,subject,unit,period) DO UPDATE SET maximum=0 RETURNING id`,
      [kind, owner.subject, a],
    )
    const quote = await preview(owner)
    assert.equal(quote.blocked, true)
    assert.deepEqual(quote.limit, {
      scope: kind,
      period: 'lifetime',
      remainingCents: 0,
      canRaise: false,
      raise: null,
    })
    assert.equal((await preview(owner, 0)).blocked, false)
    await t.admin.query('UPDATE billing.budget SET maximum=2147483647 WHERE id=$1', [rows[0]?.id])
  }
  await p.change({ action: 'monthlyLimit', maximumCents: 0 })
  const hidden = await preview(editor)
  assert.deepEqual(hidden.limit, {
    scope: 'organization',
    period: 'monthly',
    remainingCents: null,
    canRaise: false,
    raise: null,
  })
  assert.equal(hidden.blocked, true)
  assert.equal(
    hidden.limits.some((l) => l.scope === 'organization'),
    false,
  )
  assert.equal((await preview(editor, 0)).blocked, false)
  assert.equal((await preview(owner)).limit?.canRaise, true)
  await p.change({ action: 'monthlyLimit', maximumCents: 500 })
  await p.customer(0)
  assert.deepEqual((await preview(reader)).limit, {
    scope: 'customer',
    period: 'monthly',
    remainingCents: null,
    canRaise: false,
    raise: null,
  })
  assert.equal((await preview(editor)).limit?.remainingCents, 0)
  const prompt = await storeDocument(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    maximumCents: 0,
    title: 'Rosen',
    body: {
      kind: 'prompt',
      tracked: true,
      text: 'Welche Rosen?',
      brand: 'Garden',
      market: 'DE',
      language: 'de',
    },
  })
  const state = await moduleQuery(
    'visibility',
    t.app,
    reader,
    a,
    VisibilityState.shape.wallet,
    async (tx, s) => (await visibilityRuns.status(tx, s, prompt.id, []))?.wallet,
  )
  assert.equal(state.limitRemainingCents, null)
  const ownerWallet = await moduleQuery(
    'visibility',
    t.app,
    owner,
    a,
    VisibilityState.shape.wallet,
    async (tx, s) => (await visibilityRuns.status(tx, s, prompt.id, []))?.wallet,
  )
  assert.equal(ownerWallet.limitRemainingCents, 0)
  await t.app.read(reader, async (tx) => {
    const [scope] = await listScopes(tx, a)
    assert.ok(scope)
    await bind(tx, scope, 'read')
    const status = await visibilityRuns.explorerStatus(tx, scope)
    assert.equal(status?.wallet?.limitRemainingCents, null)
  })
  await p.change({ action: 'customerMarkup', customerId: customerA, markupBps: 250 })
  await p.change({
    action: 'permissions',
    userId: reader.subject,
    permission: {
      role: 'member',
      level: 'customer',
      scope: 'customer',
      targets: [customerA],
      billing: false,
    },
  })
  await assert.rejects(p.read(reader), { code: 'forbidden' })
  await assert.rejects(
    p.change({ action: 'customerMarkup', customerId: customerA, markupBps: 0 }, reader),
    { code: 'forbidden' },
  )
  const { actor } = await p.session(reader)
  assert.doesNotMatch(JSON.stringify(await p.service.view(actor, t.fixture.org)), /markup/i)
})

await test('a hidden team limit covers the whole backlink package without revealing the remainder', async () => {
  await using t = await setup({ price: 100 })
  const { a, editor } = t.fixture
  const p = await clients(t)
  const marketSupplier = playedSupplier(t)
  const service = purchaseService(
    t.app,
    { keywordRates: undefined, marketSupplier },
    'https://app.example',
  )
  const domain = 'garten.example'
  const preview = () => service.previewBacklinks(editor, a, { domain, packages: ['overview'] })
  await p.change({ action: 'monthlyLimit', maximumCents: 20 })
  const day = date(0)
  const selection = MarketSelection.parse({
    domain,
    kind: 'marketLinks',
    from: day,
    to: day,
    page: 1,
    market,
  })
  const single = await quoteMarket(t.app, editor, a, { selection, refresh: false }, marketSupplier)
  assert.equal('coverageCents' in single, false)
  assert.equal(single.limit?.remainingCents, null)
  assert.equal(single.availableCents, 5)
  const ready = await preview()
  assert.equal(ready.state, 'ready')
  assert.equal(ready.blocked, null)
  assert.equal(ready.maximumCents, 20)
  assert.deepEqual(
    ready.orders.map((order) => order.maximumCents),
    [5, 5, 5, 5],
  )
  assert.equal(ready.limit?.remainingCents, null)
  assert.equal(ready.budgetCents, null)

  // Each list still fits on its own.
  await p.change({ action: 'monthlyLimit', maximumCents: 19 })
  const blocked = await preview()
  assert.equal(blocked.state, 'limit_reached')
  assert.equal(blocked.limit?.remainingCents, null)
  assert.equal(blocked.budgetCents, null)
  assert.deepEqual(blocked.orders, [])
})

await test('a mandate and a scheduled purchase do not override the customer budget', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await buying(resources, await selfHosted(resources))
  const p = await clients(t)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const keywordIds = await t.add(['blumen', 'rosen'])
  await p.customer(0)
  const offer = await t.preview(program, { keywordIds })
  assert.equal(offer.limit?.scope, 'customer')
  assert.equal(offer.limit?.raise, null)
  assert.equal(offer.state, 'limit_reached')
  const reply = await t.server.call(program, 'schedules_preview', {
    site: t.fixture.a,
    kind: 'rankings',
    rhythm: { frequency: 'weekly' },
    limits: { perMonthCents: 500 },
  })
  const schedule = t.data(PreviewedSchedule, reply)
  assert.equal(schedule.purchase?.limit?.scope, 'customer')
  assert.equal(schedule.purchase?.limit?.raise, null)
  assert.equal(schedule.purchase?.blocked, 'limit')
  assert.equal(t.requests.length, 0)
})

await test('the Connect receipt moves a check into the new budget month only once', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await checkShop(resources)
  const { admin } = t.own
  const price = await t.quoteCheck(true)
  await t.buyCheck(price)
  await t.runCheck()
  const month = Date.UTC(2026, 1, 1)
  const usage = (start: number) =>
    value<[number, number]>(
      admin,
      `jsonb_build_array(coalesce(sum(x.held),0),coalesce(sum(x.spent),0))
       FROM billing.budget b CROSS JOIN LATERAL billing.client_month($1::uuid,b.id,$2) x
       WHERE b.kind='organization' AND b.subject=$1::text AND b.unit='cents' AND b.period='monthly'`,
      [t.team, start],
    )
  await admin.query('UPDATE jobs.check_order SET settled_at=$2 WHERE id=$1', [price.id, month - 1])
  assert.deepEqual(await usage(month), [price.maximumCents, 0])
  await t.upkeep()
  await admin.query('UPDATE billing.connect_order SET settled_at=$2 WHERE id=$1', [price.id, month])
  assert.deepEqual(await usage(month), [0, price.maximumCents])
  assert.deepEqual(await usage(month + 1), [0, 0])
})

await test('Connect rechecks a website budget after a valid price and before dispatch', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await connectShop(resources, ['api', 'mcp'])
  const p = await clients(t)
  const buyer = await t.program('mcp')
  const ids = await t.add(['tulpen'])
  const offer = t.data(PurchasePreview, await t.figures(buyer, ids))
  assert.equal(offer.state, 'ready')
  await p.site(0)
  const late = await t.server.call(buyer, 'purchases_confirm', { previewId: offer.previewId })
  assert.notEqual(late.status, 200)
  assert.deepEqual(t.asked, [])
  assert.equal((await p.item(t.fixture.a)).reservedCents, 0)
})

await test('a single raise covers the purchase including outstanding holds and respects both ceilings', async () => {
  await using t = await setup({ price: 100 })
  const p = await clients(t)
  const { owner, customerA, org, a } = t.fixture
  const { preview } = p
  await p.change({ action: 'monthlyLimit', maximumCents: 500 })
  await p.customer(220)
  await p.site(120)
  await p.ceiling(200)
  await p.buy()
  const { revision, actor } = await p.session(owner)
  const raise = (await preview(100)).limit?.raise
  assert.deepEqual(raise, {
    budgetKind: 'workspace',
    target: a,
    revision,
    currentCents: 120,
    ceilingCents: 200,
    neededCents: 200,
  })
  assert.ok(raise)
  assert.equal((await preview(101)).limit?.raise, null)
  assert.equal((await preview(20)).limit?.raise, null)
  await p.service.change(actor, org, {
    revision: raise.revision,
    change: { action: 'siteBudget', workspaceId: a, maximumCents: raise.neededCents },
  })
  assert.equal((await preview(100)).blocked, false)
  await p.customer(150)
  assert.equal((await preview(101)).limit?.raise, null)
  assert.equal((await preview(100)).limit?.raise?.target, customerA)
})

await test('the funds view keeps a customer separate after the organization limit is lifted', async () => {
  await using t = await setup()
  const p = await clients(t)
  const { owner, org, customerA } = t.fixture
  await p.change({ action: 'monthlyLimit', maximumCents: null })
  assert.deepEqual(await p.preview(100), { limit: null, limits: [], blocked: false })
  await p.customer(135)
  assert.deepEqual((await p.preview(100)).limit, {
    scope: 'customer',
    period: 'monthly',
    remainingCents: 135,
    canRaise: true,
    raise: null,
  })
  const report = await p.service.funds((await p.session(owner)).actor, org)
  assert.partialDeepStrictEqual(report.customerLimits, [
    { customer: customerA, name: 'Garden', maximum: 135 },
  ])
  assert.ok(!report.limits.some((l) => !l.domain && l.period === 'monthly' && l.unit === 'cents'))
})

await test('concurrent Explorer orders share the site limit and a busy order prevents partial seeding', async () => {
  await using t = await setup()
  const p = await clients(t)
  const { owner, customerA, a } = t.fixture
  await p.site(5)
  const start = (text: string) =>
    moduleCommand('visibility', t.app, owner, a, (tx, s) =>
      visibilityRuns.startExploration(tx, s, {
        request: randomUUID(),
        text,
        brand: 'Garden',
        market: 'DE',
        language: 'de',
        selection: [
          {
            provider: 'openai',
            label: 'OpenAI',
            model: 'test-model',
            profile: 'a'.repeat(64),
            maximumCents: 0,
            maximumUsd: '0.05',
            externalMaximumCents: 5,
            eurPerUsd: '1',
          },
        ],
        maximumCents: 0,
        priceVersion: 1,
        eurPerUsd: '1',
      }),
    )
  const orders = await Promise.all([start('Welche Rosen?'), start('Welche Tulpen?')])
  assert.deepEqual(orders.map((order) => order?.status).sort(), ['limit', 'ok'])
  const open = orders.find((order) => order?.status === 'ok')
  assert.ok(open && open.status === 'ok')
  assert.partialDeepStrictEqual(await p.item(customerA), {
    maximumCents: null,
    usedCents: 5,
    reservedCents: 5,
  })
  await t.admin.query('BEGIN')
  try {
    await t.admin.query('SELECT id FROM data.visibility_exploration WHERE id=$1 FOR NO KEY UPDATE', [
      open.id,
    ])
    await assert.rejects(p.customer(10), { code: 'conflict' })
  } finally {
    await t.admin.query('ROLLBACK')
  }
  assert.equal((await p.item(customerA)).maximumCents, null)
  await p.customer(10)
  await t.admin.query('UPDATE data.visibility_exploration SET created_at=1 WHERE id=$1', [open.id])
  assert.equal(await t.app.entry(visibilityRuns.recover), 1)
  for (const id of [a, customerA])
    assert.partialDeepStrictEqual(await p.item(id), { usedCents: 0, reservedCents: 0 })
})
