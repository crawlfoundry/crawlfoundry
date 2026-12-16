import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import type { MarketSeries, QuoteMarketSeries } from '@crawlfoundry/contracts/market-series'
import type { OrderQuery } from '@crawlfoundry/contracts/orders'
import {
  admitMarketSeries,
  buyMarket,
  dashboard,
  marketSeriesService,
  ordersPage,
  policy,
  quoteMarket,
} from '@crawlfoundry/core'
import { MarketSupplier, simulatedMarket } from '@crawlfoundry/core/market-supplier'
import { openDatabase } from '@crawlfoundry/database'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { local } from '../../tools/local.ts'

const day = 86400000
function confirm(
  { id, version, totalCents, totalExternalUsd }: MarketSeries,
  action: 'start' | 'resume' = 'start',
) {
  return { action, id, version, confirmed: true as const, totalCents, totalExternalUsd }
}

await test('domain schedules need separate consent, issue one fresh order per slot and stop before dispatch', async () => {
  await using site = await local({ worker: false })
  const { a, b, owner, reader, other, org, customerA } = site.fixture
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  await db.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [org])
  const config = MarketSupplier.parse({
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    origin: 'https://supplier.example',
    bearer: randomUUID(),
    keepCopy: true,
    simulated: true,
    validUntil: Date.now() + 70 * day,
    dailyBudgetCents: 500,
    priceVersion: 1,
    domainSnapshot: { maximumCents: 17, rows: 20 },
  })
  const service = marketSeriesService(site.db, config)
  const date = new Date().toISOString().slice(0, 10)
  const request: QuoteMarketSeries = {
    selection: {
      domain: 'shop.example',
      kind: 'domainSnapshot',
      from: date,
      to: date,
      page: 1,
      market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
    },
    cadence: 'weekly',
    firstAt: null,
    maximumRuns: 3,
  }
  const list = async () => (await service.list(owner, a)).items
  const tick = () => admitMarketSeries(site.db, config)
  const wallet = async () =>
    (await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [org]))
      .rows[0] as unknown
  await assert.rejects(service.preview(reader, a, request))
  await assert.rejects(service.preview(owner, b, request))
  await assert.rejects(service.preview(owner, a, { ...request, maximumRuns: 12 }))
  const offer = await service.preview(owner, a, request)
  assert.equal(offer.totalCents, 51)
  assert.deepEqual(offer.slots, [offer.firstAt, offer.firstAt + 7 * day, offer.firstAt + 14 * day])
  assert.deepEqual(await list(), [])
  await assert.rejects(service.change(owner, a, { ...confirm(offer), totalCents: 50 }))
  assert.equal(await tick(), false)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  const active = await service.change(owner, a, confirm(offer))
  await assert.rejects(service.change(owner, b, confirm(offer)))
  await assert.rejects(service.preview(owner, a, request))
  assert.equal((await Promise.all([tick(), tick(), tick()])).filter(Boolean).length, 1)
  const [first] = await list()
  assert.ok(first)
  assert.equal(first.runs.length, 1)
  assert.equal(first.runs[0]?.order.state, 'queued')
  assert.equal(first.nextAt, offer.slots[1])
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 17 })
  await assert.rejects(
    service.change(owner, a, { action: 'pause', id: active.id, version: active.version }),
  )
  const paused = await service.change(owner, a, {
    action: 'pause',
    id: first.id,
    version: first.version,
  })
  assert.equal(paused.canResume, true)
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  resources.defer(() => worker.close())
  const calls: string[] = []
  const send = simulatedMarket(config)
  const processor = marketProcessor(worker, new AbortController().signal, {
    config,
    send: (req) => {
      calls.push(req.method ?? 'GET')
      return send(req)
    },
  })
  await processor.tick()
  assert.deepEqual(calls, [])
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  const resumed = await service.change(owner, a, confirm(paused, 'resume'))
  assert.equal(resumed.nextAt, offer.slots[1])
  assert.equal(await tick(), false)
  const replacement = await service.preview(owner, a, {
    ...request,
    cadence: 'monthly',
    firstAt: Date.now() + day,
    replace: { id: resumed.id, version: resumed.version },
  })
  assert.equal((await list())[0]?.state, 'active')
  const changed = await service.change(owner, a, confirm(replacement))
  assert.equal((await list()).find((s) => s.id === first.id)?.state, 'ended')
  await service.change(owner, a, { action: 'end', id: changed.id, version: changed.version })

  const start = async (domain: string) => {
    const quote = await service.preview(owner, a, {
      ...request,
      selection: { ...request.selection, domain },
    })
    return service.change(owner, a, confirm(quote))
  }
  const manual = await quoteMarket(
    site.db,
    owner,
    a,
    {
      selection: { ...request.selection, domain: 'fresh.example' },
      refresh: true,
    },
    config,
  )
  const paid = await start('fresh.example')
  assert.equal(await tick(), true)
  await assert.rejects(
    buyMarket(
      site.db,
      owner,
      a,
      {
        id: manual.id,
        maximumCents: manual.maximumCents,
        priceVersion: manual.priceVersion,
        confirmed: true,
      },
      config,
    ),
    { code: 'conflict' },
  )
  await Promise.all([processor.tick(), processor.tick()])
  const result = (await list()).find((s) => s.id === paid.id)
  assert.equal(result?.runs[0]?.order.state, 'complete')
  assert.ok(result?.runs[0]?.order.documentId)
  assert.equal(result?.runs[0]?.order.chargedCents, 17)
  assert.deepEqual(calls, ['POST'])
  assert.deepEqual(await wallet(), { balance: 983, reserved: 0 })
  assert.doesNotMatch(JSON.stringify(result), /sessionHash|grantId|actor|taskId|purchaseKey|consent/)

  // All orders keep the series, the UTC slot and the confirmed price of a scheduled query.
  const orders = async (actor: typeof owner, query: Omit<OrderQuery, 'view'>) => {
    const view = (await dashboard(site.db, actor)).view
    assert.ok(view)
    const page = await ordersPage(site.db, actor, { ...query, view })
    return page.rows.flatMap((row) =>
      row.kind === 'domainSnapshot' || row.kind === 'marketLinks' ? [row] : [],
    )
  }
  const scheduled = await orders(owner, { workspaceId: a, origin: 'schedule' })
  const run = scheduled.find((row) => row.detail.seriesId === paid.id)
  assert.ok(run)
  assert.equal(run.status, 'completed')
  assert.equal(run.detail.scheduledAt, result?.runs[0]?.scheduledAt)
  assert.deepEqual(
    [run.detail.domain, run.detail.maximumCents, run.detail.chargedCents, run.detail.rows],
    ['fresh.example', 17, 17, 20],
  )
  assert.ok(
    scheduled.every(
      (row) =>
        row.origin === 'schedule' &&
        row.detail.seriesId !== undefined &&
        row.detail.scheduledAt !== undefined,
    ),
  )
  for (const term of ['Planung', 'planning', 'Zeitplan', 'Schedule', paid.id])
    assert.ok(
      (await orders(owner, { workspaceId: a, term })).some((row) => row.operationId === run.operationId),
      term,
    )
  assert.ok(
    (await orders(owner, { workspaceId: a, origin: 'manual' })).every(
      (row) => !('seriesId' in row.detail) && !('scheduledAt' in row.detail),
    ),
  )
  // Another customer's workspace, a read-only member and another organization never see the slot.
  assert.ok((await orders(owner, { workspaceId: b })).every((row) => row.detail.seriesId === undefined))
  assert.deepEqual(await orders(reader, { workspaceId: a, origin: 'schedule' }), [])
  assert.ok((await orders(other, {})).every((row) => row.detail.seriesId !== paid.id))

  const missed = await start('missed.example')
  await db.query(
    `UPDATE jobs.market_series SET created_at=created_at-86400000,slots[1]=slots[1]-86400000,
    next_at=next_at-86400000 WHERE id=$1`,
    [missed.id],
  )
  assert.equal(await tick(), true)
  assert.equal((await list()).find((s) => s.id === missed.id)?.nextAt, missed.slots[1])
  assert.equal(await tick(), false)
  const stale = await start('restored.example')
  await db.query('UPDATE jobs.market_series SET epoch=gen_random_uuid() WHERE id=$1', [stale.id])
  assert.equal(await tick(), false)
  assert.ok(!(await list()).some((s) => s.id === stale.id))
  const repriced = await start('repriced.example')
  assert.equal(await admitMarketSeries(site.db, { ...config, priceVersion: 2 }), true)
  assert.equal((await list()).find((s) => s.id === repriced.id)?.reason, 'rates')
  const capped = await start('limit.example')
  await db.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
    VALUES(gen_random_uuid(),'organization',$1,'cents','daily',0)`,
    [org],
  )
  assert.equal(await tick(), true)
  assert.equal((await list()).find((s) => s.id === capped.id)?.reason, 'budget')
  assert.deepEqual(await wallet(), { balance: 983, reserved: 0 })
  await db.query(`UPDATE billing.budget SET maximum=500 WHERE subject=$1 AND unit='cents'`, [org])
  await start('revoked.example')
  assert.equal(await tick(), true)
  await db.query('UPDATE app.membership SET active=false WHERE organization_id=$1 AND user_id=$2', [
    org,
    owner.subject,
  ])
  await processor.tick()
  assert.deepEqual(calls, ['POST'])
  assert.deepEqual(await wallet(), { balance: 983, reserved: 0 })
})
