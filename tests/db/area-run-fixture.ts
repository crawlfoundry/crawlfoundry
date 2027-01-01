// The supplier, the clock and both kinds of account for tests of local checks.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mock } from 'node:test'
import type { Client } from 'pg'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AreaGridConfig, type AreaConfig } from '@crawlfoundry/contracts/documents'
import { SpendingJobsRequest } from '@crawlfoundry/contracts/spending-report'
import { areaScheduleService } from '@crawlfoundry/core'
import { cloudCard } from '@crawlfoundry/core/cloud-metrics'
import { cloudKeywordSource, keywordSource } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { processAreaSchedule } from '@crawlfoundry/core/worker'
import { readSpendingJobs, type Database } from '@crawlfoundry/database'
import type { SupplierAgreement } from '../../packages/database/src/purchase-channel.ts'
import { clockOf, tomorrow } from '../area-clock.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'

export const day = 86400000
export const hour = 3600000
export const minute = 60000
export const morning = tomorrow + 9 * hour
export const validUntil = tomorrow + 90 * day

// Two groups of nine points, so two batches and two measurements.
export const config = AreaGridConfig.parse({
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
export const oneGroup = { ...config, grid: '11x11' as const, devices: ['mobile' as const] }
export const single = { ...config, devices: ['mobile' as const] }

// One listing of a Maps result.
export const listing = (rank: number, more: object = {}) => ({
  type: 'maps_search',
  rank_group: rank,
  title: 'Example ' + rank,
  address: 'Example Road ' + rank + ', 10115 Berlin',
  domain: 'shop' + rank + '.example',
  category: 'Garden centre',
  cid: String(1000 + rank),
  place_id: 'ChIJexample' + rank,
  latitude: 52.51,
  longitude: 13.4,
  rating: { value: 4.5, votes_count: rank },
  ...more,
})

// Every task of the supplier names its state in words as well. Maps reads them.
const messages = {
  20000: 'Ok.',
  20100: 'Task Created.',
  40102: 'No Search Results.',
  40602: 'Task In Queue.',
}
const status = (status_code: keyof typeof messages) => ({
  status_code,
  status_message: messages[status_code],
})

// The supplier accepts, holds back or loses what it is sent.
export function supplier() {
  type Row = { data: Record<string, unknown>; place: number; posted: string; maps: boolean }
  const rows = new Map<string, Row>()
  // Of each batch, the first `found` points have results.
  const state = {
    posts: 0,
    ready: false,
    lost: false,
    receipts: false,
    dropped: false,
    found: Infinity,
    // What Google Maps lists at the point with this number in its batch.
    listings: [listing(1), listing(2)] as object[] | ((place: number) => object[]),
  }
  const stamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
  const envelope = (tasks: unknown[], cost: number) =>
    JSON.stringify({ tasks, tasks_count: tasks.length, tasks_error: 0, status_code: 20000, cost })
  function reply(req: ProviderRequest) {
    if (req.url.endsWith('appendix/user_data')) return priceReply()
    if (req.url.endsWith('id_list')) {
      if (!state.receipts) throw new Error('No receipt yet')
      const result = Array.from(rows, ([id, { data, posted, maps }]) => ({
        id,
        metadata: data,
        status: '20000',
        cost: 0.0006,
        url: `v3/serp/google/${maps ? 'maps' : 'organic'}/task_post`,
        datetime_posted: posted,
      }))
      const path = ['v3', 'serp', 'id_list']
      return envelope([{ status_code: 20000, cost: 0, path, result_count: result.length, result }], 0)
    }
    if (req.url.endsWith('task_post')) {
      state.posts++
      const maps = req.url.includes('/google/maps/')
      const payload = JSON.parse(req.body ?? '[]') as Record<string, unknown>[]
      // The request never arrived, although it counts as sent.
      if (state.dropped) throw new Error('No connection')
      const tasks = payload.map((row, place) => {
        const id = randomUUID()
        const data = {
          ...row,
          api: 'serp',
          function: 'task_post',
          se: 'google',
          se_type: maps ? 'maps' : 'organic',
        }
        rows.set(id, { data, place, posted: stamp(), maps })
        return { id, ...status(20100), cost: 0.0006, data, result_count: 0, result: null }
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
      return envelope(
        [{ id, ...status(status_code), cost: 0.0006, data, result_count: 0, result: null }],
        0.0006,
      )
    const items = row.maps
      ? typeof state.listings === 'function'
        ? state.listings(row.place)
        : state.listings
      : Array.from({ length: 10 }, (_, i) => ({
          type: 'organic',
          rank_group: i + 1,
          page: 1,
          url: 'https://garten.example/' + i,
        }))
    const result = {
      type: row.maps ? 'maps' : 'organic',
      keyword: row.data.keyword,
      language_code: 'de',
      ...(!row.maps && { pages_count: 1 }),
      items,
      items_count: items.length,
      datetime: stamp(),
    }
    return envelope(
      [{ id, ...status(status_code), cost: 0.0006, data, result_count: 1, result: [result] }],
      0.0006,
    )
  }
  // An async wrapper turns every thrown error into a failed request.
  return { state, send: async (req: ProviderRequest) => Promise.resolve(reply(req)) }
}

// Runs a step at a fixed time for the worker as well as for the database.
export async function at(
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
export async function activate(
  service: Service,
  who: Person,
  site: WorkspaceId,
  selection: AreaConfig = config,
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

export async function selfhost(resources: AsyncDisposableStack) {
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
    fixture: t.fixture,
    epoch: t.epoch,
    ...reader(t.admin),
    admin: t.admin,
    app: t.app,
    worker,
    service,
    setClock,
    supplier: remote.state,
    source,
    connect: (on: boolean) => {
      account = on ? source : undefined
    },
    tick: passes(t.admin, worker, () => account),
    start: (selection: AreaConfig = config, maximumRuns = 2) =>
      activate(service, owner, a, selection, { maximumRuns }),
    change: async (action: 'pause' | 'end', id: string) => {
      const item = (await service.list(owner, a, 1)).items.find((row) => row.id === id)
      assert.ok(item)
      await service.change(owner, a, { action, id: item.id, version: item.version })
    },
  }
}

// The report as the operator reads it. It ends at the real time, so the runs of the
// simulated day move back to now.
export async function areaSpending(t: Awaited<ReturnType<typeof selfhost>>) {
  const now = Date.now()
  await t.admin.query('UPDATE jobs.area_run SET accepted_at=$1', [now - minute])
  const request = SpendingJobsRequest.parse({
    zone: 'Europe/Berlin',
    asOf: now,
    tool: 'area',
    sort: 'time',
    descending: true,
    page: 1,
    size: 10,
  })
  return t.app.read(t.owner, (tx) => readSpendingJobs(tx, t.org, request))
}

export async function hosted(
  resources: AsyncDisposableStack,
  agreement: Partial<SupplierAgreement> = {},
) {
  const cloud = await agreedCloud(resources)
  await cloud.sell(true)
  await cloud.agree(agreement)
  const remote = supplier()
  const card = { ...cloud.secret.card, validUntil }
  const rates = cloudCard(card, cloud.origin, cloud.epoch)
  const source = cloudKeywordSource({ ...cloud.secret, card }, cloud.origin, cloud.epoch, remote.send)
  const service = areaScheduleService(cloud.app, () => undefined, rates)
  const setClock = await clockOf(cloud.cash)
  let connected = true
  return {
    ...cloud,
    ...reader(cloud.cash),
    // The tariff of the simulated day, for a server that sells at it.
    tariff: rates,
    service,
    setClock,
    supplier: remote.state,
    connect: (on: boolean) => {
      connected = on
    },
    tick: passes(cloud.cash, cloud.worker, () => (connected ? source : undefined)),
    pause: async (id: string) => {
      const item = (await service.list(cloud.owner, cloud.a, 1)).items.find((row) => row.id === id)
      assert.ok(item)
      await service.change(cloud.owner, cloud.a, { action: 'pause', id: item.id, version: item.version })
    },
  }
}
