import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ConnectProduct } from '@crawlfoundry/contracts/connect-installation'
import { AreaScheduleCommand, type AreaConfig } from '@crawlfoundry/contracts/documents'
import { areaScheduleService } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { processAreaSchedule } from '@crawlfoundry/core/worker'
import { clockOf } from '../area-clock.ts'
import { activate, morning, single, supplier } from './area-run-fixture.ts'
import { value } from './connect-link-fixture.ts'
import { garbled, linkedInstallation, linkedSale, straight } from './connect-linked-fixture.ts'
import { businessSearch, mapsGrid } from './maps-run-fixture.ts'

await test('Maps needs its own Connect offer and collects a lost reply once', async () => {
  await using stack = new AsyncDisposableStack()
  const remote = supplier()
  remote.state.ready = true
  const products = ['keywordMetrics', 'organic', 'area']
  const link = await linkedInstallation(stack, products, remote.send)
  const { own, worker, profile, wallet, held } = link
  const { a, c, owner } = own.fixture
  const source = keywordSource(profile)
  assert.ok(source)
  const areas = areaScheduleService(own.app, () => source.rates)
  await clockOf(own.admin)
  const tick = () =>
    processAreaSchedule(worker, () => Promise.resolve(source), new AbortController().signal)
  const plan = (config: AreaConfig) => ({
    config,
    cadence: 'daily' as const,
    maximumRuns: 1,
    capPerRunCents: null,
    capTotalCents: null,
    firstAt: morning,
  })
  const before = { wallet: await wallet(), held: await held() }
  const unchanged = async () => {
    assert.deepEqual({ wallet: await wallet(), held: await held() }, before)
    assert.equal(remote.state.posts, 0)
  }
  const grid = await mapsGrid(own.app, owner, a)

  assert.equal((await areas.preview(owner, a, plan(grid))).reason, 'rates')
  await own.admin.query(`UPDATE billing.connect_local SET status=jsonb_set(status,'{products}',
    (SELECT jsonb_agg(x) FROM jsonb_array_elements(status->'products') x WHERE x->>'product'<>'areaMaps'))`)
  for (const config of [grid, await businessSearch(own.admin)]) {
    const quote = await areas.preview(owner, a, plan(config))
    assert.deepEqual([quote.priced, quote.reason, quote.offerId], [false, 'rates', undefined])
    const { item } = await areas.change(owner, a, { action: 'save', ...plan(config) })
    assert.ok(item)
    await assert.rejects(
      areas.change(
        owner,
        a,
        AreaScheduleCommand.parse({
          action: 'activate',
          id: item.id,
          version: item.version,
          offerId: randomUUID(),
          confirmed: true,
          maximumRuns: 1,
          priceVersion: source.rates.priceVersion,
          maximumCents: 0,
          totalCents: 0,
          externalUsd: '0.0054',
          totalExternalUsd: '0.0054',
          firstAt: morning,
        }),
      ),
      { code: 'not_configured' },
    )
  }
  await tick()
  assert.equal(await value<number>(own.admin, 'count(*)::int FROM jobs.area_run'), 0)
  await unchanged()
  const organic = await areas.preview(owner, a, plan(single))
  assert.deepEqual([organic.priced, organic.reason], [true, null])
  await assert.rejects(areas.preview(owner, c, plan(grid)), { code: 'not_found' })
  for (const [role, may] of [
    ['cf_app', true],
    ['cf_worker', false],
  ] as const)
    assert.equal(
      await value<boolean>(
        own.admin,
        "has_function_privilege($1,'jobs.area_product_open(uuid,text)','EXECUTE')",
        [role],
      ),
      may,
    )

  await own.admin.query(`UPDATE billing.connect_local SET status=jsonb_set(status,'{products}',
    (SELECT jsonb_agg(x) FROM jsonb_array_elements(status->'products') x WHERE x->>'product'<>'area'))`)
  const missing = await areas.preview(owner, a, plan(single))
  assert.deepEqual([missing.priced, missing.reason, missing.offerId], [false, 'rates', undefined])
  products.push('areaMaps')
  await link.agree(['wallet', 'connect', 'app', 'export'])
  await link.refresh()
  assert.equal((await areas.preview(owner, a, plan(grid))).priced, true)
  await own.admin.query(
    "UPDATE billing.connect_local SET status=jsonb_set(status,'{sellableCents}','0')",
  )
  const empty = await areas.preview(owner, a, plan(grid))
  assert.deepEqual([empty.reason, empty.offerId], ['balance', undefined])
  const unfunded = await areas.preview(owner, a, plan(single))
  assert.deepEqual([unfunded.reason, unfunded.offerId], ['balance', undefined])
  await unchanged()
  await link.refresh()
  const id = await activate(areas, owner, a, grid, { maximumRuns: 1 })
  link.wire.line = async (action, forward) => {
    const reply = await forward()
    return action === 'send' ? garbled() : reply
  }
  await tick()
  link.wire.line = straight
  for (let i = 0; i < 3; i++) {
    await own.admin.query("UPDATE jobs.area_run SET next_check=0 WHERE state='running'")
    await tick()
  }
  await link.upkeep()
  assert.deepEqual(
    await value(
      own.admin,
      `jsonb_build_array(r.state,r.cost_cents,cardinality(r.documents),o.source,o.product,o.charged)
       FROM jobs.area_run r JOIN billing.connect_order o ON o.id=r.id WHERE r.schedule_id=$1`,
      [id],
    ),
    ['ready', 1, 1, 'area', 'areaMaps', 1],
  )
  assert.equal(remote.state.posts, 1)
  assert.deepEqual(await wallet(), { balance: before.wallet.balance - 1, reserved: 0 })
  assert.equal(await held(), before.held)
})

await test('0.0.5 and 0.0.6 can ignore the new catalogue entries and buy organic results', async () => {
  await using stack = new AsyncDisposableStack()
  const remote = supplier()
  const added = ['localKeywordMetrics', 'businessProfiles', 'areaMaps', 'visibility_app'] as const
  const link = await linkedSale(stack, ['organic', 'keywordMetrics', ...added], remote.send)
  const client = await link.service.textClient(link.link)
  assert.ok(client)
  const status = await client.status()
  for (const product of added)
    assert.ok(status.products.some((p) => p.product === product && !p.blocked))
  assert.equal(ConnectProduct.safeParse('futureProduct').success, false)
  const before = await link.wallet()
  for (const release of ['0.0.5', '0.0.6']) {
    const known = new Set([
      'organic',
      'keywordMetrics',
      'area',
      'domainSnapshot',
      'marketLinks',
      'keywordDiscovery',
      'visibility',
    ])
    if (release === '0.0.6') known.add('text')
    const visible = status.products.filter((p) => known.has(p.product) && !p.blocked)
    assert.deepEqual(visible.map((p) => p.product).sort(), ['keywordMetrics', 'organic'])
    const usd = '0.0006'
    const price: Awaited<ReturnType<typeof client.price>> = await client.price([usd])
    assert.ok('maximumCents' in price)
    const operation = randomUUID()
    const order: Parameters<typeof client.open>[0] = {
      operation,
      product: 'organic',
      supplier: 'dataforseo' as const,
      usd,
      priceVersion: price.priceVersion,
      maximumCents: price.maximumCents[0]!,
    }
    assert.equal((await client.open(order)).state, 'open')
    const call = {
      action: 'send' as const,
      operation,
      part: 1,
      path: 'serp/google/organic/task_post',
      body: [
        {
          tag: randomUUID(),
          keyword: 'gartenhaus',
          location_code: 2276,
          language_code: 'de',
          device: 'desktop',
          depth: 10,
          max_crawl_pages: 1,
          priority: 1,
          resolve_poisoned_results: false,
          load_async_ai_overview: false,
        },
      ],
    }
    assert.equal((await client.part(call)).state, 'answered')
    assert.equal((await client.part(call)).state, 'answered')
    assert.equal((await client.close(operation)).state, 'completed')
  }
  assert.equal(remote.state.posts, 2)
  assert.deepEqual(await link.wallet(), { balance: before.balance - 2, reserved: 0 })
})

await test('a Maps sale revoked between approval and dispatch buys nothing', async () => {
  await using stack = new AsyncDisposableStack()
  const remote = supplier()
  const link = await linkedSale(stack, ['keywordMetrics', 'organic', 'area', 'areaMaps'], remote.send)
  const { own, profile, worker, wallet, held } = link
  const { owner, a } = own.fixture
  const source = keywordSource(profile)
  assert.ok(source)
  await clockOf(own.admin)
  const areas = areaScheduleService(own.app, () => source.rates)
  const before = { wallet: await wallet(), held: await held() }
  const id = await activate(areas, owner, a, await mapsGrid(own.app, owner, a), { maximumRuns: 1 })
  await link.revoke()
  for (let n = 0; n < 2; n++) {
    await own.admin.query("UPDATE jobs.area_run SET next_check=0 WHERE state='running'")
    await processAreaSchedule(worker, () => Promise.resolve(source), new AbortController().signal)
  }
  await link.upkeep()
  assert.deepEqual(
    await value(
      own.admin,
      `jsonb_build_array(r.state,r.cost_cents,cardinality(r.documents),o.source,o.product,o.state,o.charged)
     FROM jobs.area_run r JOIN billing.connect_order o ON o.id=r.id WHERE r.schedule_id=$1`,
      [id],
    ),
    ['failed', 0, 0, 'area', 'areaMaps', 'failed', 0],
  )
  assert.equal(remote.state.posts, 0)
  assert.deepEqual({ wallet: await wallet(), held: await held() }, before)
})
