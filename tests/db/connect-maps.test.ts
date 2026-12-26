// An installation that buys through Crawl Foundry. Google Maps rankings are not sold there
// yet, whatever the supplier agreement says, and organic checks stay open.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AreaScheduleCommand, type AreaConfig } from '@crawlfoundry/contracts/documents'
import { areaScheduleService } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { processAreaSchedule } from '@crawlfoundry/core/worker'
import { clockOf } from '../area-clock.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { activate, morning, single } from './area-run-fixture.ts'
import { value } from './connect-link-fixture.ts'
import { linkedInstallation } from './connect-linked-fixture.ts'
import { businessSearch, mapsGrid } from './maps-run-fixture.ts'

await test('a connected installation buys no Google Maps rankings from Crawl Foundry', async () => {
  await using stack = new AsyncDisposableStack()
  let orders = 0
  const link = await linkedInstallation(
    stack,
    ['keywordMetrics', 'organic', 'area', 'areaMaps'],
    (req) => {
      if (req.url.endsWith('user_data')) return Promise.resolve(priceReply(1000))
      orders++
      return Promise.reject(new Error('Nothing may be ordered here'))
    },
  )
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
    assert.equal(orders, 0)
  }
  const grid = await mapsGrid(own.app, owner, a)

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

  // As soon as Crawl Foundry offers the product, the order names it. The relay of today
  // still refuses it before anything is reserved or ordered.
  await own.admin.query(
    `UPDATE billing.connect_local SET status=status||jsonb_build_object(
       'products',status->'products'||(SELECT jsonb_agg(p||'{"product":"areaMaps","blocked":false}')
         FROM jsonb_array_elements(status->'products') p WHERE p->>'product'='area'),
       'rights',status->'rights'||(SELECT jsonb_agg(jsonb_set(r,'{right,product}','"areaMaps"'))
         FROM jsonb_array_elements(status->'rights') r WHERE r#>>'{right,product}'='area'))`,
  )
  const id = await activate(areas, owner, a, grid, { maximumRuns: 1 })
  await tick()
  await own.admin.query("UPDATE jobs.area_run SET next_check=0 WHERE state='running'")
  await tick()
  assert.deepEqual(
    await value(
      own.admin,
      `jsonb_build_array(r.state,r.cost_cents,cardinality(r.documents),o.source,o.product)
       FROM jobs.area_run r JOIN billing.connect_order o ON o.id=r.id WHERE r.schedule_id=$1`,
      [id],
    ),
    ['failed', 0, 0, 'area', 'areaMaps'],
  )
  await unchanged()
})
