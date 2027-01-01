// Market data of a website registered as www (market_domain_names.sql): scheduled backlink
// checks, agents and the action center find it under both names, and nobody else sees more.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import { marketDomain, marketNames, secondLevel } from '@crawlfoundry/contracts/market-domain'
import { sharedSuffixes } from '@crawlfoundry/contracts/site-hosts'
import { automationService, changeDataWork, createDataWork, dataWorkList } from '@crawlfoundry/core'
import { MarketSupplier, simulatedMarket, type SupplierScope } from '@crawlfoundry/core/market-supplier'
import type { Transport } from '@crawlfoundry/core/providers'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { z } from 'zod'
import { TaskSuggestion } from '@crawlfoundry/contracts/task-work'
import { moduleQuery } from '../../packages/core/src/modules.ts'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { storeDocument } from '@crawlfoundry/core'
import { taskWork, listScopes } from '@crawlfoundry/database'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { agreedCloud } from '../cloud-purchase.ts'
import { setup, type TestSystem } from '../setup.ts'
import { distantTime } from '../visibility-suppliers.ts'
import { market, marketSupplier } from './market-channel-fixture.ts'

const bare = 'garden.example'
const www = 'www.garden.example'
const day = 86_400_000
const date = (ago: number) => new Date(Date.now() - ago * day).toISOString().slice(0, 10)
// Stored history protects the name of a website, so the trigger rests meanwhile.
async function rename(t: Pick<TestSystem, 'admin'>, site: string, domain: string) {
  await t.admin.query('ALTER TABLE app.workspace DISABLE TRIGGER USER')
  await t.admin.query('UPDATE app.workspace SET domain=$2 WHERE id=$1', [site, domain])
  await t.admin.query('ALTER TABLE app.workspace ENABLE TRIGGER USER')
}

async function save(t: TestSystem, site: string, kind: string, ago: number, body: object) {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES ($1,$2,$3,'Fixture',$4,$5,$6,$6)`,
    [
      site,
      id,
      kind,
      JSON.stringify({ kind, date: date(ago), market, partial: false, source: 'Fixture', ...body }),
      randomUUID().replaceAll('-', '').repeat(2),
      Date.now() - ago * day,
    ],
  )
  return id
}

type Checks = Pick<TestSystem, 'app' | 'admin'> & {
  owner: TestSystem['fixture']['owner']
  worker: Awaited<ReturnType<TestSystem['worker']>>
  site: string
  getMarket: (s: SupplierScope) => MarketSupplier | undefined
}
// One weekly backlink schedule of a website. start() makes its next date due and plans it.
async function linkChecks({ app, admin, owner, worker, site, getMarket }: Checks) {
  const [scope] = await app.read(owner, (tx) => listScopes(tx, site as WorkspaceId))
  const manager = { ...owner, expectedAccess: scope!.stamp }
  const service = automationService(app, undefined, undefined, getMarket)
  const plan = await service.createSchedule(manager, site as WorkspaceId, {
    toolKind: 'links',
    name: 'Backlinks',
    scope: { kind: 'links' },
    rhythm: {
      frequency: 'weekly',
      weekdays: [1],
      timeOfDay: distantTime(),
      timezone: 'Europe/Berlin',
      startDate: date(0),
    },
    capPerRunCents: Cents.parse(50),
    capPerMonthCents: Cents.parse(1000),
    rules: [],
  })
  let slot = Date.now() - 600_000
  const start = async () => {
    slot += 1000
    await admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [plan.id, slot])
    const tick = () => runAutomationPlannerTick(worker, undefined, Date.now, getMarket)
    await Promise.all([tick(), tick()])
    await tick()
    const { rows } = await admin.query<{ id: string; market_order_id: string | null }>(
      `SELECT id,status,reason,cost_cents,market_order_id FROM jobs.automation_run
       WHERE schedule_id=$1 AND slot_at=$2`,
      [plan.id, slot],
    )
    assert.equal(rows.length, 1)
    return rows[0]!
  }
  const orders = async () =>
    (
      await admin.query<{ id: string; domain: string }>(
        "SELECT id,plan#>>'{selection,domain}' AS domain FROM jobs.market_order ORDER BY created_at,id",
      )
    ).rows
  const silently = async (table: string, sql: string, values: unknown[]) => {
    await admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    const { rowCount } = await admin.query(sql, values)
    assert.equal(rowCount, 1)
    await admin.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
  }
  // The order stays open, its run no longer waits for it.
  const release = (id: string) =>
    silently(
      'jobs.automation_run',
      "UPDATE jobs.automation_run SET status='failed',market_order_id=NULL,finished_at=1 WHERE id=$1",
      [id],
    )
  return { start, orders, silently, release }
}
const simulation = (t: TestSystem) =>
  MarketSupplier.parse({
    organizationId: t.fixture.org,
    workspaceId: t.fixture.a,
    customerId: t.fixture.customerA,
    grantId: randomUUID(),
    keepCopy: true,
    priceVersion: 1,
    origin: 'https://supplier.example',
    bearer: 'simulated-only-'.repeat(4),
    simulated: true,
    validUntil: Date.now() + 90 * day,
    dailyBudgetCents: 100_000,
    marketLinks: { maximumCents: 7, rows: 1000 },
  })

await test('both names in SQL follow the same rule as marketNames', async () => {
  await using t = await setup()
  const shared = [...secondLevel, ...sharedSuffixes]
  const hosts = [
    bare,
    'shop.' + bare,
    'xn--bcher-kva.example',
    'www2.shop.example',
    'wwwshop.example',
    'a.b',
    'www.www',
    'www.de',
  ]
    .concat(shared, 'shop.co.uk', 'user.github.io')
    .flatMap((host) => ['', 'www.', 'www.www.', 'shop.', 'www.shop.'].map((prefix) => prefix + host))
  const { rows } = await t.admin.query<{ host: string; names: string[] }>(
    'SELECT host,data.market_names(host) AS names FROM unnest($1::text[]) host',
    [hosts],
  )
  assert.equal(rows.length, hosts.length)
  for (const { host, names } of rows) {
    assert.deepEqual(names, marketNames(host), host)
    assert.equal(names[0], marketDomain(host), host)
  }
  const access = await t.admin.query(
    `SELECT rolname FROM pg_roles WHERE rolname IN ('cf_app','cf_worker','cf_agent')
       AND has_function_privilege(oid,'data.market_names(text)','EXECUTE')`,
  )
  assert.deepEqual(access.rows, [])
})

await test('agents read the domain profile of a www website under both names', async () => {
  await using t = await setup()
  const { a, b, c } = t.fixture
  type Profile = {
    domain: string
    metrics: { metric: string; day: string; value: number }[]
    entities: Record<string, number>
    top: { kind: string; key: string }[]
  }
  const read = async (site: string) =>
    (
      await t.admin.query<{ profile: Profile | null }>(
        "SELECT data.evidence_domain($1,50)->'profile' AS profile",
        [site],
      )
    ).rows[0]!.profile
  const words = (phrase: string, traffic: number) => ({
    origin: 'snapshot',
    depth: 100,
    total: 1,
    traffic,
    rows: [{ phrase, organic: [{ position: 5, url: 'https://www.garden.example/' }], traffic }],
  })
  const links = { origin: 'snapshot', links: [], total: 0, totals: { links: 9, domains: 4 } }
  for (const [site, domain] of [
    [a, www],
    [b, bare],
    [c, www],
  ] as const)
    await rename(t, site, domain)
  assert.equal(await read(a), null)

  // Data under the earlier name only, as an import still saves it.
  await save(t, a, 'domainSnapshot', 9, { domain: www, ...words('roses', 10) })
  const earlier = await read(a)
  assert.deepEqual([earlier?.domain, earlier?.entities.keyword], [www, 1])

  // The current name adds what it has. What only the earlier name holds stays visible.
  await save(t, a, 'marketLinks', 1, { domain: bare, ...links })
  const joined = await read(a)
  assert.deepEqual([joined?.domain, joined?.entities.keyword], [bare, 1])
  assert.ok(joined!.metrics.length > 0)

  // With keywords under both names the current list counts, once, with its newer figures.
  await save(t, a, 'domainSnapshot', 1, { domain: bare, ...words('tulips', 77) })
  const current = await read(a)
  assert.equal(current?.entities.keyword, 1)
  assert.deepEqual(
    current.top.filter((row) => row.kind === 'keyword').map((row) => row.key),
    ['tulips'],
  )
  const traffic = current.metrics.filter((m) => m.value === 77 || m.value === 10)
  assert.ok(traffic.length > 0 && traffic.every((m) => m.value === 77 && m.day === date(1)))

  // A second client and another organization with the same website name see nothing of it.
  assert.equal(await read(b), null)
  assert.equal(await read(c), null)
  await rename(t, b, 'other.example')
  await rename(t, a, bare)
  assert.deepEqual(await read(a), current)
  for (const domain of ['shop.garden.example', 'www.shop.garden.example', 'third.example']) {
    await rename(t, a, domain)
    assert.equal(await read(a), null, domain)
  }
  // A shared suffix is never the website behind www.
  await save(t, a, 'domainSnapshot', 1, { domain: 'github.io', ...words('pages', 5) })
  await rename(t, a, 'www.github.io')
  assert.equal(await read(a), null)
})

await test('gaps and linked pages of a www website become work under both names', async () => {
  await using t = await setup()
  const { a, b, c, owner, other } = t.fixture
  // Only the worker stores purchased reports. Simulate stored deliveries directly.
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  const row = (position: number) => ({
    phrase: 'Kletterrosen düngen',
    stats: { volume: 70 },
    position,
    url: 'https://rival.example/roses',
  })
  const gap = (domain: string, ago: number, rows: object[] = [row(3)]) =>
    save(t, a, 'domainReport', ago, {
      domain,
      delivery: 'purchase',
      report: { type: 'gap', rival: 'rival.example', rows },
    })
  const pages = (domain: string, ago: number, status: number) =>
    save(t, a, 'linkReport', ago, {
      domain,
      delivery: 'purchase',
      report: {
        type: 'linkPages',
        rows: [{ url: 'https://www.garden.example/old', status, links: 12 }],
      },
    })
  const sources = async () => {
    const preview = await createDataWork(t.app, owner, a, {})
    const refs = preview.suggestions?.map((item) => item.ref)
    if (!refs?.length) return []
    return (await createDataWork(t.app, owner, a, { refs })).packages.map((task) => task.source).sort()
  }
  await rename(t, a, www)
  await storeDocument(t.app, owner, a, {
    id: DocumentId.parse(randomUUID()),
    version: null,
    title: 'Profil',
    maximumCents: 0,
    body: {
      kind: 'profile',
      brand: 'Garten Beispiel',
      audience: 'Gärtner',
      tone: null,
      offer: 'Wir zeigen dir, wie du Kletterrosen düngen kannst.',
      words: [],
    },
  })
  await t.admin.query(
    "INSERT INTO data.competitor(workspace_id,host,state,sources,created_at,updated_at,confirmed_at) VALUES($1,'rival.example','confirmed',ARRAY['manual'],1,1,1)",
    [a],
  )
  await gap('other.example', 6)
  await pages('shop.garden.example', 6, 404)
  assert.deepEqual(await sources(), [])
  await gap(www, 5)
  await pages(bare, 5, 404)
  assert.deepEqual(await sources(), ['gap', 'link'])
  assert.equal((await createDataWork(t.app, owner, a, {})).created, 0)

  // Work from the earlier name is measured with the list bought under the current one.
  for (const task of (await dataWorkList(t.app, owner, a)).packages) {
    const target = { workspaceId: a, packageId: task.packageId }
    const revision = async () => (await dataWorkList(t.app, owner, a)).revision
    await changeDataWork(t.app, owner, target, { action: 'applied', revision: await revision() })
    await t.admin.query('UPDATE data.work_package SET decided_at=decided_at-$2 WHERE id=$1', [
      task.packageId,
      3 * day,
    ])
    await assert.rejects(
      changeDataWork(t.app, owner, target, { action: 'measure', revision: await revision() }),
      { code: 'conflict' },
    )
    if (task.source === 'gap') await gap(bare, 0, [])
    else await pages(www, 0, 200)
    const measure = { action: 'measure', revision: await revision() } as const
    assert.equal((await changeDataWork(t.app, owner, target, measure)).state, 'improved')
  }
  for (const [actor, site, domain] of [
    [owner, b, bare],
    [other, c, www],
  ] as const) {
    await rename(t, site, domain)
    assert.deepEqual((await createDataWork(t.app, actor, site, {})).packages, [])
  }
})

await test('market signals and spam of a www website come from its newest list', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  // Only the worker stores purchased reports. Simulate stored deliveries directly.
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER market_report_guard')
  const words = (domain: string, ago: number, positions: Record<string, number>, traffic = 10) =>
    save(t, a, 'domainSnapshot', ago, {
      domain,
      origin: 'snapshot',
      depth: 100,
      total: Object.keys(positions).length,
      rows: Object.entries(positions).map(([phrase, position]) => ({
        phrase,
        organic: [{ position, url: 'https://www.garden.example/' + phrase }],
        traffic,
      })),
    })
  const spam = (domain: string, ago: number, source: string) =>
    save(t, a, 'linkReport', ago, {
      domain,
      total: 1,
      report: { type: 'referrers', rows: [{ domain: source, links: 4, spam: 80 }] },
    })
  const signals = async (site = a) =>
    (await moduleQuery('agents', t.app, owner, site, z.array(TaskSuggestion), taskWork.suggestions))
      .map(({ finding }) => finding)
      .flatMap((s) =>
        s.source === 'market'
          ? [`${s.signal} ${s.keyword} ${s.position}`]
          : s.source === 'spam'
            ? ['spam ' + s.domain]
            : [],
      )
      .sort()
  await rename(t, a, www)

  // A list under the www name recognizes the results of its own website.
  await words(www, 9, { roses: 5 })
  await spam(www, 9, 'old-spam.example')
  assert.deepEqual(await signals(), ['spam old-spam.example', 'striking roses 5'])
  assert.deepEqual((await createDataWork(t.app, owner, a, {})).suggestions, [])

  // Five strong but older keywords neither return nor take the five places of a signal.
  await words(www, 3, { s1: 5, s2: 5, s3: 5, s4: 5, s5: 5 }, 900)
  await spam(www, 3, 'older-spam.example')
  await words(bare, 1, { roses: 14, tulips: 4 })
  await spam(bare, 1, 'new-spam.example')
  // Nothing was adopted, so only what the newest lists say remains.
  assert.deepEqual(await signals(), ['pageTwo roses 14', 'spam new-spam.example', 'striking tulips 4'])

  // An import still saves the own website under www. When it is newer, it counts.
  await words(www, 0, { lilies: 7 })
  assert.deepEqual(await signals(), ['spam new-spam.example', 'striking lilies 7'])

  // Lists merged before this change miss their positions until the upkeep rebuilds them.
  const position = async () =>
    (
      await t.admin.query<{ position: number | null }>(
        `SELECT (e.value->>'position')::int AS position FROM data.domain_entity e
         JOIN data.domain_profile p ON p.id=e.profile_id WHERE p.domain=$1 AND e.key='lilies'`,
        [www],
      )
    ).rows
  await t.admin.query("UPDATE data.domain_entity SET value=value-'position' WHERE key='lilies'")
  await t.admin.query('UPDATE data.domain_profile SET stale=true WHERE domain=$1', [www])
  assert.deepEqual(await position(), [{ position: null }])
  await t.admin.query('SELECT data.domain_maintain()')
  assert.deepEqual(await position(), [{ position: 7 }])

  // Another client with the same website name gets none of it.
  await rename(t, b, bare)
  assert.deepEqual(await signals(b), [])
})

await test('a scheduled check of a www website buys once under the shared name', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  await rename(t, a, www)
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const supplier = simulation(t)
  const { start, orders, silently, release } = await linkChecks({
    app: t.app,
    admin: t.admin,
    owner,
    worker,
    site: a,
    getMarket: (s) => (s.site === a ? supplier : undefined),
  })
  let sent = 0
  const base = simulatedMarket(supplier, () => 'complete')
  const send: Transport = async (request) => {
    if (request.method === 'POST') sent++
    const reply = JSON.parse(await base(request)) as { body?: object }
    if (reply.body)
      Object.assign(reply.body, {
        report: { type: 'referrers', rows: [{ domain: 'paper.example', links: 4, rank: 620 }] },
        partial: false,
        total: 1,
      })
    return JSON.stringify(reply)
  }
  const first = await start()
  assert.partialDeepStrictEqual(first, { status: 'started', cost_cents: 7 })
  assert.deepEqual(await orders(), [{ id: first.market_order_id, domain: bare }])

  // The same purchase as it was stored before the names were joined, still open or unclear.
  const moved = `UPDATE jobs.market_order SET plan=jsonb_set(plan,'{selection,domain}',to_jsonb($2::text)),
    purchase_key=CASE WHEN $2=plan#>>'{selection,domain}' THEN purchase_key ELSE $3 END WHERE id=$1`
  const key = (
    await t.admin.query<{ purchase_key: string }>('SELECT purchase_key FROM jobs.market_order')
  ).rows[0]!.purchase_key
  await silently('jobs.market_order', moved, [first.market_order_id, www, 'e'.repeat(64)])
  await release(first.id)
  assert.partialDeepStrictEqual(await start(), { status: 'skipped', reason: 'order_open' })
  const settle = `UPDATE jobs.market_order SET state=$2,
    charged=CASE WHEN $2='queued' THEN NULL ELSE 0 END,
    sent_at=CASE WHEN $2='queued' THEN NULL ELSE accepted_at END,
    settled_at=CASE WHEN $2='queued' THEN NULL ELSE accepted_at END,
    next_check_at=CASE WHEN $2='queued' THEN accepted_at END WHERE id=$1`
  await silently('jobs.market_order', settle, [first.market_order_id, 'unresolved'])
  assert.partialDeepStrictEqual(await start(), { status: 'failed', reason: 'order_unresolved' })
  await silently('jobs.market_order', settle, [first.market_order_id, 'queued'])
  assert.equal((await orders()).length, 1)
  await silently('jobs.market_order', moved, [first.market_order_id, bare, key])
  await silently(
    'jobs.automation_run',
    "UPDATE jobs.automation_run SET status='started',market_order_id=$2,finished_at=NULL WHERE id=$1",
    [first.id, first.market_order_id],
  )

  await marketProcessor(worker, new AbortController().signal, { config: supplier, send }).tick()
  await reconcileAutomationCompletions(worker)
  await reconcileAutomationCompletions(worker)
  assert.equal(sent, 1)
  const run = await t.admin.query('SELECT status FROM jobs.automation_run WHERE id=$1', [first.id])
  assert.deepEqual(run.rows, [{ status: 'completed' }])

  // The list of today is reused, also when it lies under the earlier name.
  const reused = { status: 'started', cost_cents: 0, market_order_id: null }
  assert.partialDeepStrictEqual(await start(), reused)
  await reconcileAutomationCompletions(worker)
  await silently('data.domain_profile', 'UPDATE data.domain_profile SET domain=$2 WHERE domain=$1', [
    bare,
    www,
  ])
  assert.partialDeepStrictEqual(await start(), reused)
  assert.equal((await orders()).length, 1)
  assert.equal(sent, 1)
})

// The same purchase as stored under the earlier name, with the market and report it covers.
async function openUnderWww(checks: Checks, paid: { wallet: boolean; worldwide: boolean }) {
  await rename(checks, checks.site, www)
  const { start, orders, silently, release } = await linkChecks(checks)
  const first = await start()
  assert.partialDeepStrictEqual(first, { status: 'started' })
  const { rows } = await checks.admin.query(
    "SELECT plan ? 'pricing' AS priced,plan ? 'wallet' AS wallet FROM jobs.market_order",
  )
  assert.deepEqual(rows, [{ priced: paid.worldwide, wallet: paid.wallet }])
  await release(first.id)
  const store = (path: string, value: unknown) =>
    silently(
      'jobs.market_order',
      `UPDATE jobs.market_order SET purchase_key=repeat('e',64),plan=jsonb_set(
         jsonb_set(plan,'{selection,domain}',to_jsonb($2::text)),$3::text[],$4::jsonb) WHERE id=$1`,
      [first.market_order_id, www, path, JSON.stringify(value)],
    )
  const open = { status: 'skipped', reason: 'order_open' }
  await store('{selection,market}', market)
  assert.partialDeepStrictEqual(await start(), open)
  // A paid backlink list is worldwide, whatever market the website had. A regional one is not.
  await store('{selection,market}', { ...market, market: 'AT' })
  if (paid.worldwide) {
    assert.partialDeepStrictEqual(await start(), open)
    assert.equal((await orders()).length, 1)
    // Another report is another purchase.
    await store('{report}', { type: 'anchors' })
  }
  assert.partialDeepStrictEqual(await start(), { status: 'started' })
  assert.deepEqual((await orders()).map((order) => order.domain).sort(), [bare, www])
}

await test('an open www purchase of a regional offer stops only its own market', async () => {
  await using t = await setup()
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [
    t.fixture.org,
  ])
  const supplier = simulation(t)
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  await openUnderWww(
    {
      app: t.app,
      admin: t.admin,
      owner: t.fixture.owner,
      worker,
      site: t.fixture.a,
      getMarket: () => supplier,
    },
    { wallet: false, worldwide: false },
  )
})

await test('an open www purchase of the own supplier account is never bought again', async () => {
  await using t = await setup()
  const supplier = marketSupplier(t, t.fixture.a)
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  await openUnderWww(
    {
      app: t.app,
      admin: t.admin,
      owner: t.fixture.owner,
      worker,
      site: t.fixture.a,
      getMarket: () => supplier,
    },
    { wallet: false, worldwide: true },
  )
})

await test('an open www purchase from the balance is never bought again', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  await cloud.sell(true)
  await cloud.agree()
  await openUnderWww(
    {
      app: cloud.app,
      admin: cloud.cash,
      owner: cloud.owner,
      worker: cloud.worker,
      site: cloud.a,
      getMarket: cloud.paid,
    },
    { wallet: true, worldwide: true },
  )
})
