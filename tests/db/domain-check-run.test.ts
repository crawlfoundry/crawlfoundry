// A check from its price to its result: service, orders and runner with the played supplier.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { CheckRequest, LinkCheck } from '@crawlfoundry/contracts/domain-checks'
import { organizations, type Database, type Principal } from '@crawlfoundry/database'
import { checkRunner } from '../../packages/core/src/domain-check-runner.ts'
import { domainCheckService } from '../../packages/core/src/domain-checks.ts'
import { checkAccount, type CheckAccount } from '../../packages/core/src/providers/check-account.ts'
import { MarketSupplier } from '../../packages/core/src/providers/market-supplier.ts'
import { setup } from '../setup.ts'

function supplier(organizationId: string, lose?: string) {
  const paths: string[] = []
  const played = checkAccount(
    MarketSupplier.parse({
      organizationId,
      workspaceId: randomUUID(),
      customerId: randomUUID(),
      grantId: randomUUID(),
      keepCopy: true,
      origin: 'https://market.example.test',
      bearer: 'x'.repeat(40),
      simulated: true,
      validUntil: Date.now() + 3600000,
      priceVersion: 1,
      dailyBudgetCents: 500,
      domainSnapshot: { maximumCents: 10, rows: 100 },
      marketLinks: { maximumCents: 10, rows: 100 },
    }),
    false,
  )!
  const account: CheckAccount = {
    ...played,
    channel: 'cloud',
    // The request arrives and costs, but its answer is lost on the way.
    send: async (request) => {
      const paid = request.method === 'POST' && !request.url.endsWith('/id_list')
      if (paid) paths.push(request.url)
      const answer = await played.send!(request)
      if (lose && paid && request.url.includes(lose)) throw new Error('connection lost')
      return answer
    },
  }
  return { account, paths }
}
// A person as the page sends it, with the current stamp of the organization.
async function as(db: Database, who: Principal, org: OrganizationId): Promise<Principal> {
  const found = await db.read(who, (tx) => organizations.info(tx, org))
  assert.ok(who.kind === 'session' && found)
  return { ...who, expectedAccess: found.accessRevision }
}
async function work(db: Database, account: CheckAccount, done: () => Promise<boolean>) {
  // Every call is a worker that has just started and knows nothing of the one before.
  for (let turn = 0; turn < 12 && !(await done()); turn++)
    await checkRunner(db, () => account, new AbortController().signal)()
}

await test('any domain is priced, confirmed, delivered and billed once', async () => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup({ price: 1 }))
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const { org, foreignOrg } = t.fixture
  const owner = await as(t.app, t.fixture.owner, org)
  const reader = await as(t.app, t.fixture.reader, org)
  const other = await as(t.app, t.fixture.other, foreignOrg)
  const { account, paths } = supplier(org)
  const checks = domainCheckService(t.app, () => account)
  const wallet = async () =>
    (
      await t.admin.query<{ balance: number; reserved: number }>(
        'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows[0]!
  const before = await wallet()
  const request = {
    check: {
      kind: 'links' as const,
      domain: 'fremd.example',
      modules: [
        { module: 'linkTotals' as const, rows: 1 },
        { module: 'referrers' as const, rows: 2000 },
        { module: 'links' as const, rows: 1000 },
        { module: 'anchors' as const, rows: 1000 },
      ],
    },
  }
  const offer = await checks.quote(owner, org, request)
  assert.ok(offer.state === 'offer')
  // Neither the price nor the confirmation reaches the supplier.
  const { id, maximumCents, priceVersion } = offer.quote
  await assert.rejects(checks.buy(owner, org, { id, maximumCents: maximumCents - 1, priceVersion }))
  assert.deepEqual(await wallet(), before)
  const { number } = await checks.buy(owner, org, { id, maximumCents, priceVersion })
  assert.ok(number)
  assert.equal((await checks.buy(owner, org, { id, maximumCents, priceVersion })).number, number)
  assert.deepEqual(paths, [])
  assert.deepEqual(await wallet(), { ...before, reserved: before.reserved + maximumCents })

  const entry = () => checks.entry(owner, org, { number, site: null })
  await work(worker, account, async () => (await entry()).state !== 'running')
  const found = await entry()
  assert.equal(found.state, 'complete')
  assert.ok(found.cost && found.cost.spentCents > 0 && found.cost.spentCents <= maximumCents)
  assert.deepEqual(await wallet(), {
    balance: before.balance - found.cost.spentCents,
    reserved: before.reserved,
  })
  const first = await checks.page(owner, org, { number, module: 'referrers', page: 1 })
  assert.equal(first.body?.domain, 'fremd.example')

  // The same question again costs nothing and opens what is there.
  assert.deepEqual(await checks.quote(owner, org, request), { state: 'current', number, day: first.day })
  // The bought pages move to a website as they are, the domains took two. A second time
  // changes nothing.
  const { rows } = await t.admin.query<{ id: WorkspaceId }>(
    'SELECT id FROM app.workspace WHERE organization_id=$1 ORDER BY id LIMIT 1',
    [org],
  )
  assert.ok(rows[0])
  assert.equal((await checks.adopt(t.fixture.owner, rows[0].id, number)).copied, 5)
  assert.equal((await checks.adopt(t.fixture.owner, rows[0].id, number)).copied, 0)
  // Other people see neither the check nor its rows, and may not buy.
  await assert.rejects(checks.entry(other, org, { number, site: null }))
  await assert.rejects(checks.entry(other, foreignOrg, { number, site: null }))
  await assert.rejects(checks.page(other, foreignOrg, { number, module: 'referrers', page: 1 }))
  await assert.rejects(checks.quote(reader, org, request))
})

await test('another account never pays an older offer, whoever clicks twice keeps the check', async () => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup({ price: 1 }))
  const { org } = t.fixture
  const owner = await as(t.app, t.fixture.owner, org)
  const { account } = supplier(org)
  const changed = supplier(org).account
  assert.notEqual(changed.scope, account.scope)
  let current: CheckAccount | undefined = account
  const checks = domainCheckService(t.app, () => current)
  const state = async (id: string) =>
    (
      await t.admin.query<{ state: string; holds: number; reserved: number }>(
        `SELECT o.state,(SELECT count(*)::int FROM billing.check_hold h WHERE h.order_id=o.id) AS holds,
          w.reserved FROM jobs.check_order o JOIN billing.wallet w USING(organization_id) WHERE o.id=$1`,
        [id],
      )
    ).rows[0]
  const offer = await checks.quote(owner, org, {
    check: { kind: 'links', domain: 'fremd.example', modules: [{ module: 'linkTotals', rows: 1 }] },
  })
  assert.ok(offer.state === 'offer')
  const { id, maximumCents, priceVersion } = offer.quote
  const buy = () => checks.buy(owner, org, { id, maximumCents, priceVersion })
  const untouched = await state(id)
  assert.ok(untouched)
  assert.deepEqual([untouched.state, untouched.holds], ['quoted', 0])
  for (const other of [changed, undefined]) {
    current = other
    await assert.rejects(buy(), { code: 'conflict' })
    assert.deepEqual(await state(id), untouched)
  }
  current = account
  const { number } = await buy()
  const bought = await state(id)
  assert.ok(number && bought)
  assert.deepEqual([bought.state, bought.reserved], ['accepted', untouched.reserved + maximumCents])
  for (const other of [changed, undefined]) {
    current = other
    assert.equal((await buy()).number, number)
    assert.deepEqual(await state(id), bought)
  }
})

await test('a lost answer is never asked again and never billed', async () => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup({ price: 1 }))
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const { org } = t.fixture
  const owner = await as(t.app, t.fixture.owner, org)
  const { account, paths } = supplier(org, 'backlinks/anchors')
  const checks = domainCheckService(t.app, () => account)
  const offer = await checks.quote(owner, org, {
    check: {
      kind: 'links',
      domain: 'fremd.example',
      modules: [
        { module: 'linkTotals', rows: 1 },
        { module: 'anchors', rows: 1000 },
      ],
    },
  })
  assert.ok(offer.state === 'offer')
  const { id, maximumCents, priceVersion } = offer.quote
  const { number } = await checks.buy(owner, org, { id, maximumCents, priceVersion })
  assert.ok(number)
  const entry = () => checks.entry(owner, org, { number, site: null })
  await work(worker, account, async () => (await entry()).state !== 'running')
  assert.equal((await entry()).state, 'running')
  assert.equal(paths.filter((path) => path.includes('anchors')).length, 1)
  // A day later nobody can prove its cost. What arrived stays and is all that is paid.
  await t.admin.query('UPDATE jobs.check_call SET sent_at=sent_at-86400001')
  await t.admin.query(
    'UPDATE jobs.check_order SET created_at=created_at-86400001,accepted_at=accepted_at-86400001',
  )
  await work(worker, account, async () => (await entry()).state !== 'running')
  const found = await entry()
  assert.equal(found.state, 'partial')
  assert.deepEqual(Object.keys(found.modules ?? {}), ['linkTotals'])
  assert.equal(paths.filter((path) => path.includes('anchors')).length, 1)
  const [wallet] = (
    await t.admin.query<{ reserved: number }>(
      'SELECT reserved FROM billing.wallet WHERE organization_id=$1',
      [org],
    )
  ).rows
  assert.equal(wallet!.reserved, 0)
  assert.ok(found.cost!.spentCents < maximumCents)
})

// The organization pays what was delivered (docs/adr/0002-keyword-orders.md). What a refusal
// cost at the supplier stays on the order and is borne by the operator.
await test('a refusal is never billed and repeated only when it cost nothing', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup({ price: 1 }))
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const { org } = t.fixture
  const owner = await as(t.app, t.fixture.owner, org)
  const wallet = async () =>
    (
      await t.admin.query<{ balance: number; reserved: number }>(
        'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows[0]!
  // `only` names the one path that is refused. Everything else is delivered.
  type Refusal = { status: number; cost: number; only?: string }
  const buy = async (request: CheckRequest, refusal?: Refusal) => {
    const { account, paths } = supplier(org)
    const { send } = account
    const refusing: CheckAccount = {
      ...account,
      send: async (request) => {
        const raw = await send!(request)
        if (!refusal || request.method !== 'POST' || !request.url.includes(refusal.only ?? ''))
          return raw
        const { status, cost } = refusal
        const answer = JSON.parse(raw) as { tasks: Record<string, unknown>[] }
        const tasks = answer.tasks.map((task) => ({ ...task, status_code: status, cost, result: null }))
        return JSON.stringify({ ...answer, cost, tasks })
      },
    }
    const checks = domainCheckService(t.app, () => refusing)
    const before = await wallet()
    const offer = await checks.quote(owner, org, request)
    assert.ok(offer.state === 'offer')
    const { id, maximumCents, priceVersion } = offer.quote
    assert.ok(maximumCents > 0)
    const { number } = await checks.buy(owner, org, { id, maximumCents, priceVersion })
    assert.ok(number)
    assert.deepEqual(await wallet(), { ...before, reserved: before.reserved + maximumCents })

    const entry = () => checks.entry(owner, org, { number, site: null })
    await work(worker, refusing, async () => (await entry()).state !== 'running')
    const { state, reason, cost, modules } = await entry()
    const { rows } = await t.admin.query<{ state: string; charged: number; usd: number }>(
      'SELECT state,charged_cents charged,supplier_usd::float8 usd FROM jobs.check_order WHERE id=$1',
      [id],
    )
    const order = rows[0]
    assert.ok(order && cost)
    assert.equal(order.state, 'settled')
    assert.equal(order.charged, cost.spentCents)
    assert.deepEqual(await wallet(), { ...before, balance: before.balance - cost.spentCents })
    // Another worker finds nothing left to do.
    const sent = paths.length
    await checkRunner(worker, () => refusing, new AbortController().signal)()
    assert.equal(paths.length, sent)
    return {
      state,
      reason,
      paths,
      charged: order.charged,
      usd: order.usd,
      parts: Object.keys(modules ?? {}),
    }
  }
  const refused = async (request: CheckRequest, refusal: Refusal) => {
    const { paths, ...found } = await buy(request, refusal)
    return { ...found, sent: paths.length }
  }
  const failed = { state: 'failed', reason: 'rejected', charged: 0, parts: [] }
  const free = { status: 50000, cost: 0 }
  const paid = { status: 40501, cost: 0.004 }

  const question = (text: string): CheckRequest => ({
    check: {
      kind: 'prompt',
      domain: null,
      brand: null,
      question: text,
      engines: ['chatgpt', 'gemini'],
    },
    place: { market: 'DE', language: 'de' },
  })
  await suite.test('a question ends after three free tries per system or one with a cost', async () => {
    assert.deepEqual(await refused(question('Wer liefert Pflanzen?'), free), {
      ...failed,
      usd: 0,
      sent: 6,
    })
    assert.deepEqual(await refused(question('Wer liefert Erde?'), paid), {
      ...failed,
      usd: 0.008,
      sent: 2,
    })
  })

  const links = (domain: string, ...modules: LinkCheck['modules']): CheckRequest => ({
    check: { kind: 'links', domain, modules },
  })
  const totals = { module: 'linkTotals', rows: 1 } as const
  await suite.test('backlinks follow the same rule on their own way to the supplier', async () => {
    assert.deepEqual(await refused(links('gratis.example', totals), free), {
      ...failed,
      usd: 0,
      sent: 3,
    })
    assert.deepEqual(await refused(links('teuer.example', totals), paid), {
      ...failed,
      usd: 0.004,
      sent: 1,
    })
  })
  await suite.test('a check with a refused part costs as much as the delivered part alone', async () => {
    const alone = await buy(links('allein.example', totals))
    assert.equal(alone.state, 'complete')
    assert.ok(alone.charged > 0)
    const both = await buy(links('teil.example', totals, { module: 'anchors', rows: 1000 }), {
      ...paid,
      cost: 0.05,
      only: 'backlinks/anchors',
    })
    assert.equal(both.state, 'partial')
    assert.deepEqual(both.parts, ['linkTotals'])
    assert.equal(both.charged, alone.charged)
    assert.ok(both.usd >= alone.usd + 0.05 - 1e-9)
    assert.equal(both.paths.filter((path) => path.includes('anchors')).length, 1)
  })
})
