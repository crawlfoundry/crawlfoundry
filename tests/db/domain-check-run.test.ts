// A check from its price to its result: service, orders and runner with the played supplier.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { json } from 'node:stream/consumers'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { changeModule, saveOwnBrand, storeDocument } from '@crawlfoundry/core'
import { aiCheckExports } from '../../packages/core/src/ai-check-report.ts'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { CheckRequest, LinkCheck } from '@crawlfoundry/contracts/domain-checks'
import { organizations, type Database, type Principal } from '@crawlfoundry/database'
import { checkRunner } from '../../packages/core/src/domain-check-runner.ts'
import { domainCheckService } from '../../packages/core/src/domain-checks.ts'
import { checkAccount, type CheckAccount } from '../../packages/core/src/providers/check-account.ts'
import { MarketSupplier } from '../../packages/core/src/providers/market-supplier.ts'
import { aiCheck } from '../capabilities/ai-visibility.ts'
import { setup } from '../setup.ts'

function supplier(organizationId: string, lose?: string) {
  const paths: string[] = []
  const linkOrders: unknown[] = []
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
      if (paid && request.url.endsWith('/backlinks/backlinks/live')) {
        const [body] = JSON.parse(String(request.body)) as { order_by?: string[] }[]
        linkOrders.push(body?.order_by)
      }
      const answer = await played.send!(request)
      if (lose && paid && request.url.includes(lose)) throw new Error('connection lost')
      return answer
    },
  }
  return { account, paths, linkOrders }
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

await test('topic checks respect the customer and a disabled comparison', async () => {
  await using t = await setup()
  const { owner, org, a, customerA, customerB } = t.fixture
  await saveOwnBrand(t.app, owner, a, { version: null, names: ['GartenHaus'], excludes: [] })
  await storeDocument(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    title: 'Rosen',
    version: null,
    maximumCents: 0,
    body: {
      kind: 'competitor',
      domain: 'rosen.example',
      market: 'DE',
      note: null,
      brand: 'Wildrosen',
    },
  })
  // Both customers checked the same domain and received the same answer.
  const prepared = { admin: t.admin, owner, org, site: a }
  await aiCheck({ ...prepared, customer: customerA }, { number: 1, mentions: true })
  await aiCheck({ ...prepared, customer: customerB }, { number: 2, mentions: true })
  const checks = domainCheckService(t.app, () => assert.fail('Unexpected account lookup'))
  const findings = async (number: number) => {
    const actor = await as(t.app, owner, org)
    return (await checks.page(actor, org, { number, module: 'storedAnswers', page: 1 })).findings
  }
  const own = { brandStatus: 'not_mentioned', brandReason: null, mentioned: false }
  assert.deepEqual(await findings(1), [{ ...own, competitors: ['rosen.example'] }])
  assert.deepEqual(await findings(2), [
    { brandStatus: 'unknown', brandReason: 'no_site', mentioned: null, competitors: null },
  ])
  await changeModule(t.app, owner, a, {
    feature: 'competition',
    level: 'organization',
    version: 0,
    enabled: false,
  })
  assert.deepEqual(await findings(1), [{ ...own, competitors: null }])
  const { body } = await aiCheckExports(t.app)[0]!.open(
    {
      actor: await as(t.app, owner, org),
      owner: { org },
      locale: 'en',
      filter: { check: 1, competitor: 'rosen.example' },
    },
    'json',
  )
  assert.deepEqual(await json(body), [])
})

await test('any domain is priced, confirmed, delivered and billed once', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup({ price: 1 }))
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const { org, foreignOrg } = t.fixture
  const owner = await as(t.app, t.fixture.owner, org)
  const reader = await as(t.app, t.fixture.reader, org)
  const other = await as(t.app, t.fixture.other, foreignOrg)
  const { account, paths, linkOrders } = supplier(org)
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
  assert.deepEqual(linkOrders, [['rank,desc']])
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
  await suite.test('a visible adopted check still opens without naming its customer', async () => {
    assert.ok((await entry()).customer)
    assert.deepEqual(await checks.quote(owner, org, request), {
      state: 'current',
      number,
      day: first.day,
    })
  })
  // Extension requires every part to be fresh, even if the totals still are.
  await t.admin.query(
    "UPDATE data.domain_check_page SET observed_day='2020-01-01' WHERE check_id=(SELECT check_id FROM jobs.check_order WHERE id=$1) AND module='links'",
    [id],
  )
  await assert.rejects(
    checks.quote(owner, org, {
      check: { kind: 'links', domain: 'fremd.example', modules: [{ module: 'lostLinks', rows: 1000 }] },
      extends: number,
    }),
    { code: 'conflict' },
  )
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
  type Refusal = { status: number; cost: number; only?: string; result?: unknown[] }
  const playedReply = (refusal?: Refusal) => {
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
        const tasks = answer.tasks.map((task) => ({
          ...task,
          status_code: status,
          cost,
          result: refusal.result ?? null,
        }))
        return JSON.stringify({ ...answer, cost, tasks })
      },
    }
    return { refusing, paths }
  }
  const buy = async (request: CheckRequest, refusal?: Refusal) => {
    const { refusing, paths } = playedReply(refusal)
    const checks = domainCheckService(t.app, () => refusing)
    const before = await wallet()
    const offer = await checks.quote(owner, org, request)
    assert.ok(offer.state === 'offer')
    const { id, maximumCents, priceVersion } = offer.quote
    assert.ok(maximumCents > 0)
    const { number } = await checks.buy(owner, org, { id, maximumCents, priceVersion })
    assert.ok(number)
    assert.deepEqual(await wallet(), { ...before, reserved: before.reserved + maximumCents })

    const entry = () => checks.entry(owner, org, { number, site: request.site ?? null })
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
    assert.deepEqual(await wallet(), { ...before, balance: before.balance - cost.spentCents })
    return {
      state,
      reason,
      paths,
      number,
      checks,
      cost,
      charged: order.charged,
      usd: order.usd,
      parts: Object.keys(modules ?? {}),
    }
  }
  await suite.test(
    'filtered checks reuse empty results, reject unusable rows and respect the cap',
    async () => {
      const site = t.fixture.a
      const domain = (
        await t.admin.query<{ domain: string }>('SELECT domain FROM app.workspace WHERE id=$1', [site])
      ).rows[0]!.domain
      const ask = (topic: string): CheckRequest => ({
        site,
        place: { market: 'DE', language: 'de' },
        check: { kind: 'mentions', domain, topic, rows: 1, engine: 'chatgpt' },
      })
      const empty = ask('Kakteen')
      const result = await buy(empty, {
        status: 20000,
        cost: 0.1,
        result: [{ total_count: 0, items: [] }],
      })
      assert.equal(result.state, 'complete')
      assert.ok(result.charged > 0)
      assert.equal((await result.checks.quote(owner, org, empty)).state, 'current')
      assert.equal(result.paths.length, 1)
      const row = {
        platform: 'chat_gpt',
        question: 'Was kostet das?',
        answer: 'Antwort',
        ai_search_volume: 12,
      }
      for (const [topic, cost, item] of [
        ['Efeu', 0.102, row],
        ['Lilien', 0.101, {}],
        ['Moos', 0.101, { ...row, platform: 'google' }],
      ] as const) {
        const failed = await buy(ask(topic), {
          status: 20000,
          cost,
          result: [{ total_count: 1, items: [item] }],
        })
        assert.equal(failed.state, 'failed')
        assert.equal(failed.charged, 0)
        assert.equal(failed.paths.length, 1)
      }
      const reader = await as(t.app, t.fixture.reader, org)
      await assert.rejects(result.checks.quote(reader, org, empty))
      await assert.rejects(result.checks.quote(owner, org, { ...empty, site: t.fixture.c }))
      await assert.rejects(
        result.checks.quote(owner, org, { ...empty, place: { market: 'AT', language: 'de' } }),
      )
      assert.equal(result.paths.length, 1)
    },
  )
  await suite.test(
    'stored topic checks compare the current site names without another purchase',
    async () => {
      const site = t.fixture.a
      const domain = (
        await t.admin.query<{ domain: string }>('SELECT domain FROM app.workspace WHERE id=$1', [site])
      ).rows[0]!.domain
      const item = {
        platform: 'chat_gpt',
        question: 'Welche Blumen?',
        answer: 'Gärtnerei Nord und Beet & Blatt.',
        ai_search_volume: 12,
        sources: [{ domain: 'quelle.example' }],
      }
      const { checks, number, paths } = await buy(
        {
          site,
          place: { market: 'DE', language: 'de' },
          check: { kind: 'mentions', domain, topic: 'Blumen', rows: 1, engine: 'chatgpt' },
        },
        { status: 20000, cost: 0.101, result: [{ total_count: 1, items: [item] }] },
      )
      const page = { number, module: 'storedAnswers', page: 1 }
      const before = await wallet()
      await saveOwnBrand(t.app, t.fixture.owner, site, {
        version: null,
        names: ['Nord', 'Gärtnerei Nord'],
        excludes: [],
      })
      await storeDocument(t.app, t.fixture.owner, site, {
        ...{ id: DocumentId.parse(randomUUID()), title: 'Beet', version: null, maximumCents: 0 },
        body: {
          kind: 'competitor',
          domain: 'beet.example',
          market: 'DE',
          note: null,
          brand: 'Beet & Blatt',
        },
      })
      const found = await checks.page(owner, org, page)
      assert.deepEqual(found.findings, [
        {
          brandStatus: 'without_link',
          brandReason: null,
          mentioned: true,
          competitors: ['beet.example'],
        },
      ])
      const other = await as(t.app, t.fixture.other, t.fixture.foreignOrg)
      await assert.rejects(checks.page(other, org, page))
      const { body } = await aiCheckExports(t.app)[0]!.open(
        {
          actor: owner,
          owner: { org },
          locale: 'en',
          filter: { check: number, brandStatus: 'without_link', competitor: 'beet.example' },
        },
        'json',
      )
      assert.partialDeepStrictEqual(await json(body), [
        {
          question: item.question,
          brand_status: 'without_link',
          competitors: 'beet.example',
          searches: null,
          ai_requests: 12,
          cited: 'no',
        },
      ])
      assert.equal(paths.length, 1)
      assert.deepEqual(await wallet(), before)
    },
  )
  const refused = async (request: CheckRequest, refusal: Refusal) => {
    const { state, reason, paths, charged, usd, parts } = await buy(request, refusal)
    return { state, reason, charged, usd, parts, sent: paths.length }
  }
  const failed = { state: 'failed', reason: 'rejected', charged: 0, parts: [] }
  const free = { status: 50000, cost: 0 }
  const paid = { status: 40501, cost: 0.004 }

  await suite.test('a topic without a research run or engine stops at 100 rows', async () => {
    const checks = domainCheckService(t.app, () => assert.fail('Unexpected account lookup'))
    for (const rows of [101, 250]) {
      const check = { kind: 'mentions', domain: 'pflanzen.example', topic: 'Moose', rows } as const
      const place = { market: 'DE', language: 'de' } as const
      await assert.rejects(checks.quote(owner, org, { check, place }), { code: 'invalid_request' })
    }
  })

  await suite.test('stored answer months survive the year boundary and a gap', async () => {
    const row = { platform: 'google', answer: 'Eine Antwort', sources: null }
    const provided = [
      { year: 2026, month: 1, search_volume: 23 },
      { year: 2025, month: 12, search_volume: 10 },
    ]
    const items = [
      { ...row, question: 'Wann säen?', monthly_searches: provided },
      {
        ...row,
        question: 'Wann pflanzen?',
        monthly_searches: [...provided, { year: 2026, month: 3, search_volume: 0 }],
      },
    ]
    const { checks, number } = await buy(
      {
        check: { kind: 'mentions', domain: 'pflanzen.example', topic: 'Aussaat', rows: 100 },
        place: { market: 'DE', language: 'de' },
      },
      { status: 20000, cost: 0.102, result: [{ total_count: 2, items }] },
    )
    const page = await checks.page(owner, org, { number, module: 'storedAnswers', page: 1 })
    assert.partialDeepStrictEqual(page.body?.stored, {
      rows: [
        { months: [10, 23], monthKeys: ['2025-12', '2026-01'] },
        { months: [10, 23, 0], monthKeys: ['2025-12', '2026-01', '2026-03'] },
      ],
    })
  })

  await suite.test('a confirmed zero counts as one paid, reusable check', async () => {
    const request: CheckRequest = {
      check: { kind: 'mentions', domain: 'pflanzen.example', topic: 'Moose', rows: 100 },
      place: { market: 'DE', language: 'de' },
    }
    const result = await buy(request, {
      status: 20000,
      cost: 0.1,
      result: [{ total_count: 0, items: null }],
    })
    const { checks, number } = result
    assert.equal(result.state, 'complete')
    assert.equal(result.usd, 0.1)
    assert.ok(result.charged > 0)
    const page = await checks.page(owner, org, { number, module: 'storedAnswers', page: 1 })
    assert.deepEqual(page.body?.stored, { type: 'storedAnswers', total: 0, rows: [] })
    const after = await wallet()
    assert.deepEqual(await checks.quote(owner, org, request), {
      state: 'current',
      number,
      day: page.day,
    })
    assert.deepEqual(await wallet(), after)
    assert.equal(result.paths.length, 1)
  })
  await suite.test(
    'unreadable stored answers keep a single supplier receipt and release the hold',
    async () => {
      const result = await buy(
        {
          check: { kind: 'mentions', domain: 'pflanzen.example', topic: 'Stauden', rows: 100 },
          place: { market: 'DE', language: 'de' },
        },
        { status: 20000, cost: 0.1, result: [{ total_count: 2, items: [7, {}] }] },
      )
      assert.equal(result.state, 'failed')
      assert.equal(result.paths.length, 1)
      assert.equal(result.usd, 0.1)
      assert.equal(result.charged, 0)
      assert.deepEqual(result.parts, [])
    },
  )
  await suite.test('unreadable rows and a missing list each invalidate an empty result', async () => {
    for (const [topic, reply] of [
      ['Gräser', { total_count: 0, items: [7] }],
      ['Kräuter', { total_count: 1, items: [] }],
    ] as const) {
      const result = await buy(
        {
          check: { kind: 'mentions', domain: 'pflanzen.example', topic, rows: 100 },
          place: { market: 'DE', language: 'de' },
        },
        { status: 20000, cost: 0.1, result: [reply] },
      )
      assert.equal(result.state, 'failed')
      assert.equal(result.charged, 0)
      assert.equal(result.paths.length, 1)
    }
  })
  await suite.test('an empty judgement is not a delivered part', async () => {
    const result = await buy(
      {
        check: {
          kind: 'brand',
          brand: 'Gartenwerk',
          domain: 'gartenwerk.example',
          facts: [],
          engines: ['gemini'],
          mood: false,
          questions: {
            known: 'Wer ist Gartenwerk?',
            facts: 'Was bietet Gartenwerk?',
            tone: 'Wie ist Gartenwerk?',
            advice: 'Wer verkauft Stauden?',
          },
        },
        place: { market: 'DE', language: 'de' },
      },
      {
        only: 'chat_gpt/llm_responses',
        status: 20000,
        cost: 0.02,
        result: [{ items: [{ type: 'message', sections: [{ text: '{}' }] }] }],
      },
    )
    assert.equal(result.state, 'partial')
    assert.equal(result.paths.filter((path) => path.includes('chat_gpt/llm_responses')).length, 1)
    assert.equal(result.cost.missingUncharged, true)
    assert.ok(!result.parts.includes('brandJudgement'))
    assert.ok(result.parts.includes('brandKnown'))
  })

  await suite.test('direct supplier billing never confirms a wallet release', async () => {
    const { refusing } = playedReply({ ...paid, only: 'chat_gpt/llm_responses' })
    const direct: CheckAccount = { ...refusing, channel: 'selfhost' }
    const checks = domainCheckService(t.app, () => direct)
    const before = await wallet()
    const offer = await checks.quote(owner, org, {
      check: {
        kind: 'brand',
        brand: 'Gartenland',
        domain: null,
        facts: [],
        engines: ['gemini'],
        mood: false,
        questions: { known: 'Wer?', facts: 'Was?', tone: 'Wie?', advice: 'Wo?' },
      },
      place: { market: 'DE', language: 'de' },
    })
    assert.ok(offer.state === 'offer' && offer.payer === 'operator')
    const { id, maximumCents, priceVersion } = offer.quote
    const { number } = await checks.buy(owner, org, { id, maximumCents, priceVersion })
    assert.ok(number)
    const entry = () => checks.entry(owner, org, { number, site: null })
    await work(worker, direct, async () => (await entry()).state !== 'running')
    const { state, cost } = await entry()
    assert.equal(state, 'partial')
    assert.ok(cost && cost.spentCents > 0)
    assert.equal(cost.missingUncharged, undefined)
    assert.deepEqual(await wallet(), before)
  })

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

async function linkShop(resources: AsyncDisposableStack) {
  const t = resources.use(await setup({ price: 1 }))
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const { org } = t.fixture
  const owner = await as(t.app, t.fixture.owner, org)
  const { account, linkOrders } = supplier(org)
  const checks = domainCheckService(t.app, () => account)
  const quote = (modules: LinkCheck['modules'], extend?: number) =>
    checks.quote(owner, org, {
      check: { kind: 'links', domain: 'fremd.example', modules },
      ...(extend && { extends: extend }),
    })
  const complete = async (modules: LinkCheck['modules'], extend?: number) => {
    const offer = await quote(modules, extend)
    assert.ok(offer.state === 'offer')
    const { id, maximumCents, priceVersion } = offer.quote
    const { number } = await checks.buy(owner, org, { id, maximumCents, priceVersion })
    assert.ok(number)
    const entry = () => checks.entry(owner, org, { number, site: null })
    await work(worker, account, async () => (await entry()).state !== 'running')
    assert.equal((await entry()).state, 'complete')
    return number
  }
  return { admin: t.admin, linkOrders, quote, complete }
}

await test('link continuations keep the first order, including old unordered pages', async () => {
  await using resources = new AsyncDisposableStack()
  const { admin, linkOrders, complete } = await linkShop(resources)
  const links = (rows: number): LinkCheck['modules'] => [{ module: 'links', rows }]
  const number = await complete(links(1000))
  assert.equal(await complete(links(2000), number), number)
  assert.deepEqual(linkOrders, [['rank,desc'], ['rank,desc']])
  // An older first page has no record of an order.
  await admin.query("UPDATE data.domain_check_page SET figures=NULL WHERE module='links' AND page=1")
  assert.equal(await complete(links(3000), number), number)
  assert.deepEqual(linkOrders, [['rank,desc'], ['rank,desc'], undefined])
})

await test('a check still covers its history just after the month changes', async (context) => {
  await using resources = new AsyncDisposableStack()
  const { admin, quote, complete } = await linkShop(resources)
  const modules: LinkCheck['modules'] = [
    { module: 'linkTotals', rows: 1 },
    { module: 'linkHistory', rows: 12 },
  ]
  const number = await complete(modules)
  const first = new Date()
  first.setUTCDate(1)
  const day = new Date(first.getTime() - 86400000).toISOString().slice(0, 10)
  await admin.query("UPDATE data.domain_check_page SET observed_day=$1 WHERE module='linkHistory'", [
    day,
  ])
  context.mock.method(Date, 'now', () => first.getTime())
  assert.deepEqual(await quote(modules), { state: 'current', number, day })
  assert.deepEqual(await quote(modules, number), { state: 'current', number, day })
})

await test('a smaller running check cannot replace a larger offer', async () => {
  await using t = await setup({ price: 1 })
  const { org } = t.fixture
  const owner = await as(t.app, t.fixture.owner, org)
  const { account } = supplier(org)
  const checks = domainCheckService(t.app, () => account)
  const quote = (modules: LinkCheck['modules']) =>
    checks.quote(owner, org, { check: { kind: 'links', domain: 'fremd.example', modules } })
  const price = async (rows: number) => {
    const offer = await quote([{ module: 'links', rows }])
    assert.ok(offer.state === 'offer')
    const { id, maximumCents, priceVersion } = offer.quote
    return { id, maximumCents, priceVersion }
  }
  const larger = await price(2000)
  const { number } = await checks.buy(owner, org, await price(1000))
  const conflict = { code: 'conflict', details: { reason: 'already_running' } }
  await assert.rejects(checks.buy(owner, org, larger), conflict)
  await assert.rejects(quote([{ module: 'anchors', rows: 1 }]), conflict)
  assert.partialDeepStrictEqual(await quote([{ module: 'links', rows: 500 }]), {
    state: 'current',
    running: true,
    number,
  })
})

await test('a running prompt opens for free until a new check is explicitly chosen', async () => {
  await using t = await setup({ price: 1 })
  const { org } = t.fixture
  const owner = await as(t.app, t.fixture.owner, org)
  const { account } = supplier(org)
  const checks = domainCheckService(t.app, () => account)
  const ask = (question: string, fresh = false) =>
    checks.quote(owner, org, {
      check: { kind: 'prompt', question, domain: null, brand: null, engines: ['gemini'] },
      place: { market: 'DE', language: 'de' },
      fresh,
    })
  const offer = await ask('Wer liefert?')
  assert.ok(offer.state === 'offer')
  const { id, maximumCents, priceVersion } = offer.quote
  const { number } = await checks.buy(owner, org, { id, maximumCents, priceVersion })
  const same = await ask('Wer liefert?')
  assert.ok(same.state === 'current' && same.running)
  assert.equal(same.number, number)
  assert.equal((await ask('Wer liefert?', true)).state, 'offer')
  assert.equal((await ask('Wer pflanzt?')).state, 'offer')
})

await test('fresh web mood cannot keep old brand answers current', async () => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup({ price: 1 }))
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const { org } = t.fixture
  const owner = await as(t.app, t.fixture.owner, org)
  const { account } = supplier(org)
  const checks = domainCheckService(t.app, () => account)
  const request: CheckRequest = {
    check: {
      kind: 'brand',
      brand: 'Garten',
      domain: null,
      engines: ['chatgpt'],
      facts: [],
      mood: true,
      questions: { known: 'Wer?', facts: 'Was?', tone: 'Wie?', advice: 'Wo?' },
    },
    place: { market: 'DE', language: 'de' },
  }
  const offer = await checks.quote(owner, org, request)
  assert.ok(offer.state === 'offer')
  const { id, maximumCents, priceVersion } = offer.quote
  const { number } = await checks.buy(owner, org, { id, maximumCents, priceVersion })
  assert.ok(number)
  await work(
    worker,
    account,
    async () => (await checks.entry(owner, org, { number, site: null })).state !== 'running',
  )
  assert.equal((await checks.quote(owner, org, request)).state, 'current')
  await t.admin.query(
    "UPDATE data.domain_check_page SET observed_day=to_char(now()-interval '10 days','YYYY-MM-DD') WHERE check_id=(SELECT check_id FROM jobs.check_order WHERE id=$1)",
    [id],
  )
  assert.equal((await checks.quote(owner, org, request)).state, 'offer')
})
