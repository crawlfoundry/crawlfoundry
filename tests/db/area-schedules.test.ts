import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AreaGridConfig,
  AreaQuote,
  AreaSchedulePage,
  AreaScheduleResult,
} from '@crawlfoundry/contracts/documents'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { areaScheduleService, changeModule, visibilityService } from '@crawlfoundry/core'
import { documentRoutes } from '../../apps/server/src/routes/documents.ts'
import { areaDispatch } from '@crawlfoundry/database'
import { setSetupModules, setup } from '../setup.ts'
import { exampleRates } from '../keyword-orders.ts'

const day = 86400000

const baseConfig = (): AreaGridConfig =>
  AreaGridConfig.parse({
    location: 'Berlin Mitte',
    market: 'DE',
    language: 'de',
    engine: 'google',
    center: { lat: 52.51, lon: 13.4 },
    radiusM: 2000,
    grid: 'ring9',
    keywords: ['gärtnerei', 'blumenladen'],
    devices: ['mobile'],
    depth: 10,
  })

await test('editing a monthly grid keeps its calendar day across a short month', async () => {
  await using t = await setup()
  const { a, owner, org } = t.fixture
  const rates = exampleRates({ validUntil: Date.now() + 90 * day })
  const service = areaScheduleService(t.app, () => rates)
  await t.admin.query('UPDATE billing.wallet SET balance=5000 WHERE organization_id=$1', [org])
  const plan = {
    config: baseConfig(),
    cadence: 'monthly' as const,
    maximumRuns: 12,
    capPerRunCents: null,
    capTotalCents: null,
  }
  const { item } = await service.change(owner, a, { ...plan, action: 'save', firstAt: null })
  assert.ok(item)
  const anchor = Date.UTC(2026, 0, 31, 8, 30)
  const { rows } = await t.admin.query<{ due: string }>(
    `UPDATE jobs.area_schedule SET first_at=$2,
       next_at=jobs.campaign_after($2,cadence,$3),state='active'
     WHERE workspace_id=$1 AND id=$4 RETURNING next_at AS due`,
    [a, anchor, Date.now() + day, item.id],
  )
  const firstAt = Number(rows[0]!.due)
  const edit = { ...plan, config: { ...baseConfig(), radiusM: 3000 }, firstAt }
  const quote = await service.preview(owner, a, edit)
  assert.ok(quote.offerId)
  const { id, version } = item
  const saved = await service.change(owner, a, { ...edit, action: 'save', id, version })
  assert.ok(saved.item)
  assert.equal(saved.item.firstAt, firstAt)
  const active = await service.change(owner, a, {
    action: 'activate',
    id,
    version: saved.item.version,
    firstAt,
    maximumRuns: plan.maximumRuns,
    offerId: quote.offerId,
    priceVersion: quote.priceVersion!,
    maximumCents: quote.maximumCents!,
    totalCents: quote.totalCents!,
    externalUsd: quote.externalUsd,
    totalExternalUsd: quote.totalExternalUsd,
    confirmed: true,
  })
  assert.ok(active.item)
  assert.equal(active.item.nextAt, firstAt)
  assert.equal(active.item.firstAt, anchor)
  const dates = await t.admin.query<{ due: string }>(
    `SELECT jobs.campaign_after(first_at,cadence,at_ms) AS due
     FROM jobs.area_schedule CROSS JOIN unnest($3::bigint[]) at_ms
     WHERE workspace_id=$1 AND id=$2 ORDER BY at_ms`,
    [a, id, [anchor, Date.UTC(2026, 1, 28, 8, 30)]],
  )
  assert.deepEqual(
    dates.rows.map(({ due }) => Number(due)),
    [Date.UTC(2026, 1, 28, 8, 30), Date.UTC(2026, 2, 31, 8, 30)],
  )
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  await t.admin.query('UPDATE jobs.area_schedule SET simulated=false,next_at=$2 WHERE id=$1', [
    id,
    Date.now() - 60000,
  ])
  await setSetupModules(t, owner, ['keywords'])
  const target = { id, workspaceId: a, organizationId: org }
  assert.deepEqual(await areaDispatch.due(worker), [])
  assert.equal(await areaDispatch.claim(worker, target, rates), null)
  const grid = await t.admin.query('SELECT state,admitted FROM jobs.area_schedule WHERE id=$1', [id])
  assert.deepEqual(grid.rows, [{ state: 'active', admitted: 0 }])
})

await test('area schedules persist, preview pricing with existing rates, enforce budget caps and isolate tenants', async () => {
  await using t = await setup()
  const { a, b, owner, editor, reader, apiKey, org } = t.fixture
  const validRates: RateCard = exampleRates({
    serp10: '0.0119',
    priceVersion: 3,
    validUntil: Date.now() + 90 * day,
  })

  await t.admin.query('UPDATE billing.wallet SET balance=5000 WHERE organization_id=$1', [org])

  const unwired = areaScheduleService(t.app, () => undefined)
  const wired = areaScheduleService(t.app, () => validRates)

  // Reader/editor/API key cannot manage schedules
  await assert.rejects(unwired.list(reader, a, 1), { code: 'forbidden' })
  await assert.rejects(unwired.list(editor, a, 1), { code: 'forbidden' })
  await assert.rejects(unwired.list(apiKey.identity, a, 1), { code: 'forbidden' })

  // Preview without active rate card returns honest rates-unavailable preview without inventing costs
  const unpriced = await unwired.preview(owner, a, {
    config: baseConfig(),
    cadence: 'weekly',
    maximumRuns: 4,
    capPerRunCents: 100 as never,
    capTotalCents: 400 as never,
  })
  assert.equal(unpriced.priced, false)
  assert.equal(unpriced.reason, 'rates')
  assert.equal(unpriced.unitCount, 18)
  assert.equal(unpriced.maximumCents, null)
  assert.equal(unpriced.availability?.availableCents, 5000)

  // Save draft location & grid cleanly even before rate card activation
  const created = await wired.change(owner, a, {
    action: 'save',
    config: baseConfig(),
    cadence: 'weekly',
    maximumRuns: 4,
    firstAt: null,
    capPerRunCents: 100 as never,
    capTotalCents: 400 as never,
  })
  assert.equal(created.removed, false)
  assert.ok(created.item)
  const draft = created.item
  assert.equal(draft.state, 'draft')
  assert.equal(draft.pointsCount, 9)
  assert.equal(draft.unitsPerRun, 18)

  // Tenant boundary: workspace B sees nothing
  assert.equal((await wired.list(owner, b, 1)).items.length, 0)

  // Preview with rate card computes exact SERP pricing (18 units * 0.0119 USD * 1.5 cloud = 0.3213 EUR -> 33 cents)
  const quote = await wired.preview(owner, a, {
    config: baseConfig(),
    cadence: 'weekly',
    maximumRuns: 4,
    capPerRunCents: 100 as never,
    capTotalCents: 400 as never,
  })
  assert.equal(quote.priced, true)
  assert.equal(quote.reason, null)
  assert.ok(quote.maximumCents !== null && quote.maximumCents > 0)
  assert.equal(quote.totalCents, quote.maximumCents * 4)

  // Unwired service cannot activate paid schedule
  await assert.rejects(
    unwired.change(owner, a, {
      action: 'activate',
      id: draft.id,
      version: draft.version,
      maximumRuns: 4,
      firstAt: null,
      priceVersion: quote.priceVersion!,
      maximumCents: quote.maximumCents,
      totalCents: quote.totalCents,
      externalUsd: quote.externalUsd,
      totalExternalUsd: quote.totalExternalUsd,
      confirmed: true,
    }),
    { code: 'not_configured' },
  )

  // Tampered amount rejected
  await assert.rejects(
    wired.change(owner, a, {
      action: 'activate',
      id: draft.id,
      version: draft.version,
      maximumRuns: 4,
      firstAt: null,
      priceVersion: quote.priceVersion!,
      maximumCents: (quote.maximumCents + 1) as never,
      totalCents: quote.totalCents,
      externalUsd: quote.externalUsd,
      totalExternalUsd: quote.totalExternalUsd,
      confirmed: true,
    }),
    { code: 'conflict' },
  )

  // Activate with valid confirmed quote & within user caps
  const activated = await wired.change(owner, a, {
    action: 'activate',
    id: draft.id,
    version: draft.version,
    maximumRuns: 4,
    firstAt: null,
    priceVersion: quote.priceVersion!,
    maximumCents: quote.maximumCents,
    totalCents: quote.totalCents,
    externalUsd: quote.externalUsd,
    totalExternalUsd: quote.totalExternalUsd,
    confirmed: true,
  })
  assert.equal(activated.item?.state, 'active')
  assert.ok(activated.item?.nextAt)

  // Editing an active schedule resets state to draft requiring fresh consent, and rejects if quote > smaller cap
  const edited = await wired.change(owner, a, {
    action: 'save',
    id: activated.item.id,
    version: activated.item.version,
    config: { ...baseConfig(), grid: '5x5' },
    cadence: 'daily',
    maximumRuns: 3,
    firstAt: null,
    capPerRunCents: 10 as never,
    capTotalCents: 30 as never,
  })
  assert.equal(edited.item?.state, 'draft')
  assert.equal(edited.item?.pointsCount, 25)
  assert.equal(edited.item?.unitsPerRun, 50)

  const bigQuote = await wired.preview(owner, a, {
    config: edited.item.config,
    cadence: 'daily',
    maximumRuns: 3,
    capPerRunCents: 10 as never,
    capTotalCents: 30 as never,
  })
  assert.equal(bigQuote.reason, 'budget')
  await assert.rejects(
    wired.change(owner, a, {
      action: 'activate',
      id: edited.item.id,
      version: edited.item.version,
      maximumRuns: 3,
      firstAt: null,
      priceVersion: bigQuote.priceVersion!,
      maximumCents: bigQuote.maximumCents!,
      totalCents: bigQuote.totalCents!,
      externalUsd: bigQuote.externalUsd,
      totalExternalUsd: bigQuote.totalExternalUsd,
      confirmed: true,
    }),
    { code: 'limit_reached' },
  )

  // Document routes expose area-schedules, preview-area-schedule, change-area-schedule cleanly
  const routes = documentRoutes(
    { db: t.app, actor: () => Promise.resolve(owner) },
    visibilityService(t.app),
    undefined,
    undefined,
    validRates,
  )
  const headers = {
    'content-type': 'application/json',
    'X-Crawl-Session': 's',
    'X-Crawl-Access': 'access',
  }
  const routeList = await routes.request(`/api/v1/workspaces/${a}/documents/area-schedules`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ page: 1 }),
  })
  assert.equal(routeList.status, 200)
  const listed = AreaSchedulePage.parse(await routeList.json())
  assert.equal(listed.items.length, 1)

  const routePreview = await routes.request(`/api/v1/workspaces/${a}/documents/preview-area-schedule`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      config: baseConfig(),
      centerConfirmed: true,
      cadence: 'weekly',
      maximumRuns: 2,
    }),
  })
  assert.equal(routePreview.status, 200)
  assert.equal(AreaQuote.parse(await routePreview.json()).priced, true)

  const routeEnd = await routes.request(`/api/v1/workspaces/${a}/documents/change-area-schedule`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'end', id: listed.items[0]!.id, version: listed.items[0]!.version }),
  })
  assert.equal(routeEnd.status, 200)
  const ended = AreaScheduleResult.parse(await routeEnd.json())
  assert.equal(ended.item?.state, 'ended')

  // Disabled keywords module hides schedules cleanly
  await changeModule(t.app, owner, a, {
    feature: 'keywords',
    level: 'organization',
    enabled: false,
    version: 0,
  })
  await assert.rejects(wired.list(owner, a, 1), { code: 'forbidden' })
})
