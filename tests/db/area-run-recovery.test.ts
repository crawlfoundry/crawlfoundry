// A sent batch is paid. It is collected whatever happened to its plan since,
// and nothing new is sent on another day or without the approval.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mock, test } from 'node:test'
import type { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AreaGridConfig } from '@crawlfoundry/contracts/documents'
import { areaScheduleService } from '@crawlfoundry/core'
import { cloudCard } from '@crawlfoundry/core/cloud-metrics'
import { cloudKeywordSource, keywordSource } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { processAreaSchedule } from '@crawlfoundry/core/worker'
import { areaDispatch, type Database } from '@crawlfoundry/database'
import { clockOf, tomorrow } from '../area-clock.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'

const day = 86400000
const hour = 3600000
const minute = 60000
const morning = tomorrow + 9 * hour
const validUntil = tomorrow + 90 * day

// Two groups of nine points, so two batches and two measurements.
const config = AreaGridConfig.parse({
  location: 'Berlin Mitte',
  market: 'DE',
  language: 'de',
  engine: 'google',
  center: { lat: 52.51, lon: 13.4 },
  radiusM: 2000,
  grid: 'ring9',
  keywords: ['garden'],
  devices: ['mobile', 'desktop'],
  depth: 10,
})
// One group of 121 points, so two batches and one measurement.
const oneGroup = { ...config, grid: '11x11' as const, devices: ['mobile' as const] }
const single = { ...config, devices: ['mobile' as const] }

// The supplier accepts, holds back or loses what it is sent.
function supplier() {
  const rows = new Map<string, { data: Record<string, unknown>; place: number; posted: string }>()
  // Of each batch, the first `found` points have results.
  const state = { posts: 0, ready: false, lost: false, receipts: false, found: Infinity }
  const stamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
  const envelope = (tasks: unknown[], cost: number) =>
    JSON.stringify({ tasks, tasks_count: tasks.length, tasks_error: 0, status_code: 20000, cost })
  function reply(req: ProviderRequest) {
    if (req.url.endsWith('appendix/user_data')) return priceReply()
    if (req.url.endsWith('id_list')) {
      if (!state.receipts) throw new Error('No receipt yet')
      const result = Array.from(rows, ([id, { data, posted }]) => ({
        id,
        metadata: data,
        status: '20000',
        cost: 0.0006,
        url: 'v3/serp/google/organic/task_post',
        datetime_posted: posted,
      }))
      const path = ['v3', 'serp', 'id_list']
      return envelope([{ status_code: 20000, cost: 0, path, result_count: result.length, result }], 0)
    }
    if (req.url.endsWith('task_post')) {
      state.posts++
      const payload = JSON.parse(req.body ?? '[]') as Record<string, unknown>[]
      const tasks = payload.map((row, place) => {
        const id = randomUUID()
        const data = { ...row, api: 'serp', function: 'task_post', se: 'google', se_type: 'organic' }
        rows.set(id, { data, place, posted: stamp() })
        return { id, status_code: 20100, cost: 0.0006, data, result_count: 0, result: null }
      })
      // The supplier has the order, only its answer never arrives.
      if (state.lost) throw new Error('Lost supplier response')
      return envelope(tasks, Number((tasks.length * 0.0006).toFixed(4)))
    }
    const id = req.url.split('/').at(-1) ?? ''
    const row = rows.get(id)
    assert.ok(row)
    const data = { ...row.data, function: 'task_get' }
    // 40602 is still in the queue, 40102 ended without results.
    const status_code = !state.ready ? 40602 : row.place < state.found ? 20000 : 40102
    if (status_code !== 20000)
      return envelope([{ id, status_code, cost: 0.0006, data, result_count: 0, result: null }], 0.0006)
    const items = Array.from({ length: 10 }, (_, i) => ({
      type: 'organic',
      rank_group: i + 1,
      page: 1,
      url: 'https://garten.example/' + i,
    }))
    const result = {
      type: 'organic',
      keyword: 'garden',
      language_code: 'de',
      pages_count: 1,
      items,
      items_count: items.length,
      datetime: stamp(),
    }
    return envelope([{ id, status_code, cost: 0.0006, data, result_count: 1, result: [result] }], 0.0006)
  }
  // An async wrapper turns every thrown error into a failed request.
  return { state, send: async (req: ProviderRequest) => Promise.resolve(reply(req)) }
}

// Runs a step at a fixed time for the worker as well as for the database.
async function at(
  now: number,
  setClock: (at: number) => Promise<unknown>,
  step: () => Promise<unknown>,
) {
  await setClock(now)
  mock.timers.enable({ apis: ['Date'], now })
  try {
    await step()
  } finally {
    mock.timers.reset()
  }
}

type Service = ReturnType<typeof areaScheduleService>
type Person = Parameters<Service['change']>[0]
async function activate(
  service: Service,
  who: Person,
  site: WorkspaceId,
  selection = config,
  { maximumRuns = 2, firstAt = morning } = {},
) {
  const request = {
    config: selection,
    cadence: 'daily' as const,
    maximumRuns,
    capPerRunCents: null,
    capTotalCents: null,
  }
  const { item } = await service.change(who, site, { action: 'save', firstAt, ...request })
  assert.ok(item)
  const quote = await service.preview(who, site, { ...request, firstAt })
  assert.ok(quote.offerId)
  const result = await service.change(who, site, {
    action: 'activate',
    id: item.id,
    version: item.version,
    offerId: quote.offerId,
    confirmed: true,
    maximumRuns,
    priceVersion: quote.priceVersion!,
    maximumCents: quote.maximumCents!,
    totalCents: quote.totalCents!,
    externalUsd: quote.externalUsd,
    totalExternalUsd: quote.totalExternalUsd,
    firstAt,
  })
  assert.equal(result.item?.state, 'active')
  return item.id
}

type Run = { state: string; cost: number | null; maximum: number; documents: number; usd: string }
const reader = (db: Client) => ({
  run: async (id: string) =>
    (
      await db.query<Run>(
        `SELECT state,cost_cents AS cost,maximum_cents AS maximum,cardinality(documents) AS documents,
           trim_scale(usd)::text AS usd FROM jobs.area_run WHERE schedule_id=$1`,
        [id],
      )
    ).rows,
  plan: async (id: string) =>
    (
      await db.query<{
        state: string
        reason: string | null
        admitted: number
        next: string | null
        version: number
      }>('SELECT state,reason,admitted,next_at AS next,version FROM jobs.area_schedule WHERE id=$1', [
        id,
      ])
    ).rows[0]!,
  sent: async (id: string) =>
    (
      await db.query(
        'SELECT FROM jobs.area_batch b JOIN jobs.area_run r ON r.id=b.run_id WHERE r.schedule_id=$1',
        [id],
      )
    ).rowCount,
})

// One pass per tick. A waiting run is due again at once, as after its pause.
const passes =
  (db: Client, worker: Database, source: () => ReturnType<typeof keywordSource>) =>
  async (count = 1) => {
    for (let i = 0; i < count; i++) {
      await db.query("UPDATE jobs.area_run SET next_check=0 WHERE state='running'")
      await processAreaSchedule(worker, () => Promise.resolve(source()), new AbortController().signal)
    }
  }

async function selfhost(resources: AsyncDisposableStack) {
  const t = resources.use(await setup())
  const { a, org, customerA, owner } = t.fixture
  const remote = supplier()
  const profile = productionSupplier.parse({
    provider: 'dataforseo',
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    validUntil,
    priceVersion: 1,
    dailyBudgetCents: 50,
    eurPerUsd: '1',
    login: 'test@example.org',
    password: 'simulation-only',
    keywords: true,
  })
  const source = keywordSource(profile, remote.send)
  assert.ok(source)
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const service = areaScheduleService(t.app, () => source.rates)
  const setClock = await clockOf(t.admin)
  let account: typeof source | undefined = source
  return {
    ...t.fixture,
    ...reader(t.admin),
    admin: t.admin,
    worker,
    service,
    setClock,
    supplier: remote.state,
    connect: (on: boolean) => {
      account = on ? source : undefined
    },
    tick: passes(t.admin, worker, () => account),
    start: (selection = config, maximumRuns = 2) =>
      activate(service, owner, a, selection, { maximumRuns }),
    change: async (action: 'pause' | 'end', id: string) => {
      const item = (await service.list(owner, a, 1)).items.find((row) => row.id === id)
      assert.ok(item)
      await service.change(owner, a, { action, id: item.id, version: item.version })
    },
  }
}

await test('a run over midnight collects what it sent and keeps the next date', async (suite) => {
  for (const [name, selection, state, documents, cost] of [
    ['a finished group is delivered', config, 'partial', 1, 1],
    ['an unfinished group is not', oneGroup, 'failed', 0, 6],
  ] as const)
    await suite.test(name, async () => {
      await using resources = new AsyncDisposableStack()
      const t = await selfhost(resources)
      const id = await t.start(AreaGridConfig.parse(selection))
      await t.setClock(tomorrow + 23 * hour)
      await t.tick()
      const before = await t.plan(id)
      assert.deepEqual([before.state, before.admitted], ['active', 1])
      assert.equal(t.supplier.posts, 1)

      await t.setClock(tomorrow + day + 5 * minute)
      t.supplier.ready = true
      // Four passes read a batch of a hundred, the fifth ends the run.
      await t.tick(5)
      assert.equal(t.supplier.posts, 1)
      const [run, ...more] = await t.run(id)
      assert.deepEqual([run?.state, run?.documents, run?.cost, more.length], [state, documents, cost, 0])
      assert.deepEqual(await t.plan(id), before)
    })
})

await test('a run waits for midnight when the rest of the day is too short', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const pair = await t.start()
  const one = await t.start(AreaGridConfig.parse(single))
  const due = async (at: number) => {
    await t.setClock(at)
    return (await areaDispatch.due(t.worker)).map((row) => String(row.id)).sort()
  }
  // The second batch leaves up to 45 minutes after the first.
  assert.deepEqual(await due(tomorrow + 23 * hour + 10 * minute), [pair, one].sort())
  assert.deepEqual(await due(tomorrow + 23 * hour + 11 * minute), [one])
  assert.deepEqual(await due(tomorrow + 23 * hour + 56 * minute), [])

  // A claim that was already on its way starts nothing either.
  const target = { id: pair, workspaceId: t.a, organizationId: t.org }
  assert.equal(await areaDispatch.claim(t.worker, target, undefined), null)
  assert.deepEqual([(await t.plan(pair)).state, t.supplier.posts], ['active', 0])
  assert.deepEqual(await due(tomorrow + day), [pair, one].sort())

  // The largest grid needs days in the worst case. It starts after midnight.
  const fits = async (units: number, points: number, at: number) =>
    (
      await t.admin.query<{ ok: boolean }>(
        `SELECT jobs.area_fits_day(jsonb_populate_record(NULL::jobs.area_schedule,
           jsonb_build_object('units_per_run',$1::int,'points_count',$2::int)),$3) AS ok`,
        [units, points, at],
      )
    ).rows[0]?.ok
  assert.equal(await fits(9000, 225, tomorrow), true)
  assert.equal(await fits(9000, 225, tomorrow + hour), true)
  assert.equal(await fits(9000, 225, tomorrow + hour + 1), false)
  assert.equal(await fits(9, 9, tomorrow + 23 * hour + 55 * minute), true)
})

await test('a sent batch is delivered after pause, end and lost access', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const revoke = () =>
    t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['keywords'] WHERE id=$1", [t.org])
  const cases = [
    ['paused', null, (id: string) => t.change('pause', id)],
    ['ended', null, (id: string) => t.change('end', id)],
    ['blocked', 'permission', revoke],
  ] as const
  for (const [i, [state, reason, stop]] of cases.entries()) {
    const id = await t.start()
    t.supplier.ready = false
    await t.tick()
    assert.equal(t.supplier.posts, i + 1)
    await stop(id)
    await t.tick()
    assert.equal((await t.run(id))[0]?.state, 'running')
    t.supplier.ready = true
    await t.tick(3)
    assert.equal(t.supplier.posts, i + 1)
    assert.equal(await t.sent(id), 1)
    assert.deepEqual(await t.run(id), [
      { state: 'partial', cost: 1, maximum: 2, documents: 1, usd: '0.0054' },
    ])
    const plan = await t.plan(id)
    assert.deepEqual([plan.state, plan.reason], [state, reason])
  }
})

await test('a batch whose answer was lost is found and delivered after a pause', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start()
  const noon = tomorrow + 12 * hour
  t.supplier.lost = true
  await at(noon, t.setClock, () => t.tick())
  assert.deepEqual([t.supplier.posts, await t.sent(id)], [1, 1])
  await t.change('pause', id)
  Object.assign(t.supplier, { lost: false, receipts: true, ready: true })
  // The first pass finds the receipt and reads the batch, the second closes.
  await at(noon + 5 * minute, t.setClock, () => t.tick(2))
  assert.deepEqual([t.supplier.posts, await t.sent(id)], [1, 1])
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 1, maximum: 2, documents: 1, usd: '0.0054' },
  ])
  assert.equal((await t.plan(id)).state, 'paused')
})

await test('a run ends with its sent batch when the website changes the customer', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start()
  await t.tick()
  await t.admin.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [t.customerB, t.a])
  assert.equal((await t.plan(id)).state, 'ended')
  t.supplier.ready = true
  await t.tick(2)
  assert.deepEqual([t.supplier.posts, await t.sent(id)], [1, 1])
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 1, maximum: 2, documents: 1, usd: '0.0054' },
  ])
  assert.equal((await t.plan(id)).state, 'ended')
})

await test('a sent batch waits one day for the account that bought it', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start()
  await t.tick()
  t.connect(false)
  await t.tick(2)
  assert.equal((await t.run(id))[0]?.state, 'running')
  assert.equal((await t.plan(id)).state, 'active')
  // No lease was taken, so the account can go on in the next pass.
  t.connect(true)
  t.supplier.ready = true
  await t.tick()
  assert.equal((await t.run(id))[0]?.documents, 1)
  assert.equal(t.supplier.posts, 1)

  t.supplier.ready = false
  await t.tick()
  assert.equal(t.supplier.posts, 2)
  t.connect(false)
  await t.setClock(tomorrow + day + 13 * hour)
  await t.tick()
  assert.equal((await t.run(id))[0]?.state, 'partial')
  assert.deepEqual([(await t.plan(id)).state, (await t.plan(id)).reason], ['blocked', 'rates'])
})

await test('an unknown receipt counts on its own day and in its own month only', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start(AreaGridConfig.parse(single), 1)
  t.supplier.lost = true
  const accepted = tomorrow + 12 * hour
  await t.tick()
  const month = (offset: number) => {
    const at = new Date(accepted)
    return Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + offset, 1)
  }
  const spent = async (from: number) =>
    Number(
      (
        await t.admin.query<{ cents: string }>('SELECT billing.installation_direct_spent($1) AS cents', [
          from,
        ])
      ).rows[0]?.cents,
    )
  const left = async (at: number) =>
    Number(
      (
        await t.admin.query<{ cents: string }>(
          'SELECT billing.direct_remaining_workspace($1,$2,$3,50,$4) AS cents',
          [t.a, t.org, t.customerA, at],
        )
      ).rows[0]?.cents,
    )
  // While it runs it can still cost something, so it counts everywhere.
  assert.deepEqual([await spent(tomorrow + day), await left(accepted + day)], [1, 49])

  await at(accepted + day + hour, t.setClock, () => t.tick())
  assert.equal(t.supplier.posts, 1)
  const [run] = await t.run(id)
  assert.deepEqual([run?.state, run?.cost, run?.maximum], ['unresolved', null, 1])
  assert.deepEqual([await spent(tomorrow), await left(accepted)], [1, 49])
  assert.deepEqual([await spent(tomorrow + day), await left(accepted + day)], [0, 50])
  assert.deepEqual([await spent(month(0)), await spent(month(1))], [1, 0])
})

async function hosted(resources: AsyncDisposableStack) {
  const cloud = await agreedCloud(resources)
  await cloud.sell(true)
  await cloud.agree()
  const remote = supplier()
  const card = { ...cloud.secret.card, validUntil }
  const rates = cloudCard(card, cloud.origin, cloud.epoch)
  const source = cloudKeywordSource({ ...cloud.secret, card }, cloud.origin, cloud.epoch, remote.send)
  const service = areaScheduleService(cloud.app, () => undefined, rates)
  const setClock = await clockOf(cloud.cash)
  return {
    ...cloud,
    ...reader(cloud.cash),
    service,
    setClock,
    supplier: remote.state,
    tick: passes(cloud.cash, cloud.worker, () => source),
    pause: async (id: string) => {
      const item = (await service.list(cloud.owner, cloud.a, 1)).items.find((row) => row.id === id)
      assert.ok(item)
      await service.change(cloud.owner, cloud.a, { action: 'pause', id: item.id, version: item.version })
    },
  }
}

await test('the Cloud charges stored measurements and carries the rest itself', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  t.supplier.ready = true
  // Two groups of 121 points, so batches of 100, 21, 100 and 21.
  const id = await activate(t.service, t.owner, t.a, AreaGridConfig.parse({ ...config, grid: '11x11' }))
  // Four passes, one pass, four passes. The last group lacks its second batch.
  await t.tick(9)
  assert.equal(t.supplier.posts, 3)
  await t.pause(id)
  await t.tick()
  assert.equal(t.supplier.posts, 3)
  // 121 points cost 0.0726 USD, 10.89 cents with the markup. All 221 sent
  // points would have been 20 cents.
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 11, maximum: 22, documents: 1, usd: '0.1326' },
  ])
  assert.deepEqual(await t.wallet(), { balance: 989, reserved: 0 })
  // Needs maintenance-invoice.patch. The supplier billed 13.26 cents.
  assert.partialDeepStrictEqual(
    await t.call({
      action: 'check-invoice',
      email: 'owner@demo.example',
      organization: t.org,
      workspace: t.a,
      fromMs: tomorrow,
      untilMs: tomorrow + day,
    }),
    { orders: [{ valid: true, reserved: 22, charged: 11, captured: 11, operator: 14 }] },
  )
})

await test('a group without a single result costs nothing however its run ends', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  t.supplier.ready = true
  const erase = (id: string) =>
    t.cash.query(
      'DELETE FROM data.document d USING jobs.area_run r WHERE r.schedule_id=$1 AND d.id=ANY(r.documents)',
      [id],
    )
  const midnight = () => t.setClock(tomorrow + day + 5 * minute)
  const cases = [
    { found: 0, stop: [t.pause], plan: 'paused', state: 'failed', cost: 0, balance: 1000 },
    { found: 1, stop: [t.pause], plan: 'paused', state: 'partial', cost: 1, balance: 999 },
    // A deleted measurement was delivered, whatever it showed.
    { found: 0, stop: [erase, t.pause], plan: 'paused', state: 'partial', cost: 1, balance: 998 },
    { found: 0, stop: [midnight], plan: 'active', state: 'failed', cost: 0, balance: 998 },
  ] as const
  for (const [i, { found, stop, plan, state, cost, balance }] of cases.entries()) {
    t.supplier.found = found
    const id = await activate(t.service, t.owner, t.a)
    await t.tick()
    assert.deepEqual(await t.wallet(), { balance: i ? cases[i - 1]!.balance : 1000, reserved: 2 })
    for (const step of stop) await step(id)
    await t.tick()
    assert.equal(t.supplier.posts, i + 1)
    assert.deepEqual(await t.run(id), [{ state, cost, maximum: 2, documents: 1, usd: '0.0054' }])
    assert.deepEqual(await t.wallet(), { balance, reserved: 0 })
    assert.equal((await t.plan(id)).state, plan)
  }
})

await test('the Cloud charges the finished group when a later receipt stays unknown', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  t.supplier.ready = true
  const id = await activate(t.service, t.owner, t.a, AreaGridConfig.parse({ ...config, grid: '11x11' }))
  await t.tick(9)
  t.supplier.lost = true
  await t.tick()
  assert.equal(t.supplier.posts, 4)
  assert.equal((await t.run(id))[0]?.state, 'running')
  await at(tomorrow + day + 13 * hour, t.setClock, () => t.tick())
  assert.equal(t.supplier.posts, 4)
  // Only the first group was stored. All 221 confirmed points would cost 20.
  assert.deepEqual(await t.run(id), [
    { state: 'unresolved', cost: 11, maximum: 22, documents: 1, usd: '0.1326' },
  ])
  assert.deepEqual(await t.wallet(), { balance: 989, reserved: 0 })
})

await test('a closed sale ends a running check with the finished group', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  t.supplier.ready = true
  const id = await activate(t.service, t.owner, t.a)
  await t.tick()
  assert.equal((await t.run(id))[0]?.state, 'running')
  await t.sell(false)
  await t.tick()
  assert.equal(t.supplier.posts, 1)
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 1, maximum: 2, documents: 1, usd: '0.0054' },
  ])
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
  const plan = await t.plan(id)
  assert.deepEqual([plan.state, plan.reason], ['blocked', 'rates'])
})

await test('a refused reservation stops one plan and lets the next customer run', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  const {
    rows: [other],
  } = await t.cash.query<{ id: WorkspaceId }>(
    'SELECT id FROM app.workspace WHERE organization_id=$1 AND customer_id<>$2',
    [t.org, t.scope.customer],
  )
  assert.ok(other)
  const first = await activate(t.service, t.owner, t.a, AreaGridConfig.parse(single))
  const second = await activate(t.service, t.owner, other.id, AreaGridConfig.parse(single), {
    firstAt: morning + hour,
  })
  // Refuse the first customer the way the sales rule does.
  const refuse = (raise: string) =>
    t.cash.query(`CREATE OR REPLACE FUNCTION billing.guard_purchase_reservation() RETURNS trigger
      LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
      BEGIN
       IF EXISTS(SELECT FROM jobs.area_run r WHERE r.id=NEW.source_id AND r.workspace_id='${t.a}') THEN ${raise}; END IF;
       RETURN NEW;
      END $$`)

  // A privilege that is really missing is a defect and stays loud.
  await refuse("RAISE insufficient_privilege USING MESSAGE='permission denied for table ledger_event'")
  await assert.rejects(t.tick(), { code: 'forbidden' })
  assert.deepEqual([(await t.plan(first)).state, (await t.run(first)).length], ['active', 0])

  await refuse('RAISE insufficient_privilege')
  await t.tick()
  const refused = await t.plan(first)
  assert.deepEqual([refused.state, refused.reason, refused.admitted], ['blocked', 'rates', 0])
  assert.deepEqual(await t.run(first), [])
  assert.equal((await t.run(second))[0]?.state, 'running')
  assert.equal(t.supplier.posts, 1)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 1 })
})
