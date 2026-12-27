import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AreaGridConfig } from '@crawlfoundry/contracts/documents'
import { areaScheduleService } from '@crawlfoundry/core'
import { cloudKeywordSource } from '@crawlfoundry/core/dataforseo'
import type { Transport } from '@crawlfoundry/core/providers'
import { cloudCard } from '@crawlfoundry/core/cloud-metrics'
import { processAreaSchedule } from '@crawlfoundry/core/worker'
import { noon, stopAtNoon } from '../area-clock.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { priceReply } from '../dataforseo-rates.ts'

const config = AreaGridConfig.parse({
  location: 'Berlin Mitte',
  market: 'DE',
  language: 'de',
  engine: 'google',
  center: { lat: 52.51, lon: 13.4 },
  radiusM: 2000,
  grid: 'ring9',
  keywords: ['garden'],
  devices: ['mobile'],
  depth: 10,
})

await test('the Cloud sells local checks from the balance', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  const { app, worker, owner, a, org, other, foreignOrg, cash, origin, epoch, wallet } = cloud
  // The prices of the fixture end before the hour this test runs at.
  const card = { ...cloud.secret.card, validUntil: noon + 86400000 }
  const rates = cloudCard(card, origin, epoch)
  const rows = new Map<string, Record<string, unknown>>()
  let posts = 0
  let unreadable = 0
  let answer: 'reply' | 'lost' = 'reply'
  const envelope = (tasks: unknown[], cost: number) =>
    JSON.stringify({ tasks, tasks_count: tasks.length, tasks_error: 0, status_code: 20000, cost })
  const send: Transport = (req) => {
    if (req.url.endsWith('appendix/user_data')) return Promise.resolve(priceReply())
    if (req.url.endsWith('/id_list')) return Promise.reject(new Error('No receipt yet'))
    if (req.url.endsWith('task_post')) {
      posts++
      if (answer === 'lost') return Promise.reject(new Error('Lost supplier response'))
      const payload = JSON.parse(req.body ?? '[]') as Record<string, unknown>[]
      return Promise.resolve(
        envelope(
          payload.map((row) => {
            const id = randomUUID()
            const data = { ...row, api: 'serp', function: 'task_post', se: 'google', se_type: 'organic' }
            rows.set(id, data)
            return { id, status_code: 20100, cost: 0.0006, data, result_count: 0, result: null }
          }),
          Number((payload.length * 0.0006).toFixed(4)),
        ),
      )
    }
    const id = req.url.split('/').at(-1) ?? ''
    const items = [
      {
        type: 'organic',
        rank_group: 1,
        page: 1,
        url: posts === 3 ? 'https://dritte.example/' : 'https://garten.example/',
      },
      ...Array.from({ length: 9 }, (_, i) => ({
        type: 'organic',
        rank_group: i + 2,
        page: 1,
        url: 'https://andere.example/' + i,
      })),
    ]
    const result = {
      type: 'organic',
      keyword: 'garden',
      language_code: 'de',
      pages_count: 1,
      items,
      items_count: unreadable > 0 ? items.length + 1 : items.length,
      datetime: new Date().toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
    }
    if (unreadable > 0) unreadable--
    return Promise.resolve(
      envelope(
        [
          {
            id,
            status_code: 20000,
            cost: 0.0006,
            data: { ...rows.get(id), function: 'task_get' },
            result_count: 1,
            result: [result],
          },
        ],
        0.0006,
      ),
    )
  }
  const source = cloudKeywordSource({ ...cloud.secret, card }, origin, epoch, send)
  const service = areaScheduleService(app, () => undefined, rates)
  const work = () =>
    processAreaSchedule(worker, () => Promise.resolve(source), new AbortController().signal)
  const request = {
    config,
    cadence: 'daily' as const,
    maximumRuns: 1,
    capPerRunCents: null,
    capTotalCents: null,
  }
  const save = async () => {
    const { item } = await service.change(owner, a, { action: 'save', firstAt: null, ...request })
    assert.ok(item)
    return item
  }
  const preview = () => service.preview(owner, a, request)
  const activate = async (override: object = {}, meanwhile?: () => Promise<unknown>) => {
    const item = await save()
    const quote = await preview()
    await meanwhile?.()
    return service.change(owner, a, {
      action: 'activate',
      id: item.id,
      version: item.version,
      offerId: quote.offerId!,
      confirmed: true,
      maximumRuns: 1,
      priceVersion: quote.priceVersion!,
      maximumCents: quote.maximumCents!,
      totalCents: quote.totalCents!,
      externalUsd: quote.externalUsd,
      totalExternalUsd: quote.totalExternalUsd,
      firstAt: null,
      ...override,
    })
  }
  const last = async () =>
    (
      await cash.query<{ id: string; state: string; maximum: number; cost: number | null }>(
        `SELECT id,state,maximum_cents AS maximum,cost_cents AS cost
         FROM jobs.area_run ORDER BY accepted_at DESC,id LIMIT 1`,
      )
    ).rows[0]

  assert.equal((await preview()).priced, false)
  await cloud.sell(true)
  assert.equal((await preview()).reason, 'rates')
  await cloud.agree()
  const move = await stopAtNoon(resources, cash)

  // 9 points × 0.0006 USD, 0.81 cents with the markup, rounded up once.
  const quote = await preview()
  assert.deepEqual(
    [quote.priced, quote.reason, quote.maximumCents, quote.totalCents, quote.externalUsd],
    [true, null, 1, 1, null],
  )
  await assert.rejects(activate({ maximumCents: 2, totalCents: 2 }), { code: 'conflict' })
  assert.equal((await activate()).item?.state, 'active')
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  await work()
  await work()
  assert.equal(posts, 1)
  const run = await last()
  assert.deepEqual([run?.state, run?.maximum, run?.cost], ['ready', 1, 1])
  assert.deepEqual(await wallet(), { balance: 999, reserved: 0 })
  assert.deepEqual(await cloud.spent(run!.id), [{ kind: 'paid', cents: 1 }])

  // The operator reconciles the supplier invoice with the balance of the customer.
  const period = {
    organization: org,
    workspace: a,
    fromMs: Date.now() - 600000,
    untilMs: Date.now() + 1000,
  }
  assert.partialDeepStrictEqual(
    await cloud.call({ action: 'check-invoice', email: 'owner@demo.example', ...period }),
    {
      wallet: true,
      orders: [{ valid: true, pending: false, reserved: 1, charged: 1, captured: 1, operator: 1 }],
    },
  )

  // Too little balance shows the price and accepts nothing.
  const spend = () =>
    cash.query("SELECT billing.purchase_reserve($1,'audit',$2,$3,999,2,$4)", [
      org,
      randomUUID(),
      owner.subject,
      Date.now(),
    ])
  // The balance can also run out between the price and the confirmation.
  await assert.rejects(activate({}, spend), { code: 'limit_reached' })
  const short = await preview()
  assert.deepEqual([short.maximumCents, short.reason], [1, 'balance'])
  await cash.query(
    `SELECT billing.purchase_settle($1,'audit',source_id,0,$2) FROM billing.ledger_event
     WHERE kind='reserve' AND cents=999`,
    [org, Date.now()],
  )

  // A lost answer is never sent twice and costs nothing after a day.
  answer = 'lost'
  await move(noon + 60000)
  await activate()
  await work()
  const lost = await last()
  assert.equal(posts, 2)
  assert.deepEqual(await wallet(), { balance: 999, reserved: 1 })
  await cash.query(
    `UPDATE jobs.area_run SET accepted_at=accepted_at-86400000,next_check=1,lease_until=NULL WHERE id=$1`,
    [lost!.id],
  )
  await cash.query('UPDATE jobs.area_batch SET sent_at=sent_at-86400001 WHERE run_id=$1', [lost!.id])
  await work()
  // The hour of tries that follows the day is over as well.
  await cash.query('UPDATE jobs.area_run SET late_at=late_at-3600000,next_check=1 WHERE id=$1', [
    lost!.id,
  ])
  await work()
  assert.equal(posts, 2)
  assert.deepEqual(await wallet(), { balance: 999, reserved: 0 })
  const {
    rows: [ended],
  } = await cash.query<{ state: string; cost: number }>(
    'SELECT state,cost_cents AS cost FROM jobs.area_run WHERE id=$1',
    [lost!.id],
  )
  assert.deepEqual(ended, { state: 'failed', cost: 0 })
  answer = 'reply'

  // Another organization finds nothing and pays nothing.
  await assert.rejects(service.preview(other, a, request), {
    code: 'not_found',
  })
  assert.deepEqual(await wallet(foreignOrg), { balance: 0, reserved: 0 })

  // 14 unreadable answers, 11 valid lists without this website. Round once after summing.
  request.config = AreaGridConfig.parse({ ...config, grid: '5x5' })
  await move(noon + 120000)
  unreadable = 14
  await activate()
  await work()
  assert.deepEqual(await wallet(), { balance: 999, reserved: 3 })
  await work()
  const partial = await last()
  assert.deepEqual([partial?.state, partial?.maximum, partial?.cost], ['partial', 3, 1])
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
  assert.deepEqual(await cloud.spent(partial!.id), [{ kind: 'paid', cents: 1 }])
  const invoice = await cash.query(
    'SELECT usd=0.015 AS supplier,jobs.area_delivered_usd(r,25)=0.0066 AS customer FROM jobs.area_run r WHERE id=$1',
    [partial!.id],
  )
  assert.deepEqual(invoice.rows, [{ supplier: true, customer: true }])
  assert.partialDeepStrictEqual(
    await cloud.call({
      action: 'check-invoice',
      email: 'owner@demo.example',
      ...period,
      fromMs: noon + 120000,
      untilMs: Date.now() + 1000,
    }),
    { orders: [{ valid: true, pending: false, reserved: 3, charged: 1, captured: 1, operator: 2 }] },
  )
  request.config = config

  // A closed switch stops the next run before it reserves anything.
  await activate()
  await cloud.sell(false)
  await work()
  assert.equal(posts, 3)
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
  assert.equal((await preview()).reason, 'rates')
})
