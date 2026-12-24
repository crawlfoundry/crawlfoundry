// Up to five batches of one map run are open at once. Each is sent once, collected
// at its approved price and given up only after an hour of tries.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaGridConfig, type AreaScheduleId } from '@crawlfoundry/contracts/documents'
import { areaDispatch } from '@crawlfoundry/database'
import { tomorrow } from '../area-clock.ts'
import { areaSpending, at, config, day, hour, minute, selfhost, single } from './area-run-fixture.ts'

const noon = tomorrow + 12 * hour
const words = ['one', 'two', 'three', 'four', 'five', 'six', 'seven']
const batches = (count: number) => AreaGridConfig.parse({ ...single, keywords: words.slice(0, count) })

type Installation = Awaited<ReturnType<typeof selfhost>>
const claim = (t: Installation, id: AreaScheduleId, rates = t.source.rates) =>
  areaDispatch.claim(t.worker, { id, workspaceId: t.a, organizationId: t.org }, rates)
const schedule = async (t: Installation, id: AreaScheduleId) =>
  (await t.service.list(t.owner, t.a, 1)).items.find((row) => row.id === id)

await test('five batches go out before the first is read and the sixth follows it', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  t.supplier.ready = true
  const id = await t.start(batches(7), 1)
  const steps: [number, number | undefined][] = []
  for (let i = 0; i < 14; i++) {
    await t.tick()
    steps.push([t.supplier.posts, (await t.run(id))[0]?.documents])
    const { rows } = await t.admin.query(
      'SELECT lease_until AS lease,sent_index-position_index<=45 AS bounded FROM jobs.area_run',
    )
    assert.deepEqual(rows, [{ lease: null, bounded: true }])
  }
  assert.deepEqual(steps, [
    ...[1, 2, 3, 4, 5].map((sent) => [sent, 0]),
    [5, 1],
    [6, 1],
    [6, 2],
    [7, 2],
    ...[3, 4, 5, 6, 7].map((read) => [7, read]),
  ])
  assert.deepEqual(await t.run(id), [
    { state: 'ready', cost: 4, maximum: 4, documents: 7, usd: '0.0378' },
  ])
})

await test('a lost answer between others is found by its receipt and never sent again', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start(batches(4), 1)
  await at(noon, t.setClock, async () => {
    await t.tick(2)
    t.supplier.lost = true
    await t.tick()
    Object.assign(t.supplier, { lost: false, receipts: true, ready: true })
    // The last batch goes out, two are read, one finds its receipt, two are read.
    await t.tick(6)
  })
  assert.equal(t.supplier.posts, 4)
  assert.deepEqual(await t.run(id), [
    { state: 'ready', cost: 3, maximum: 3, documents: 4, usd: '0.0216' },
  ])
})

await test('a pause collects the open batches and only then lets the schedule change', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start(batches(7))
  await t.tick(3)
  assert.deepEqual((await schedule(t, id))?.running, { collecting: false, until: null })
  await t.change('pause', id)
  await t.tick()
  const paused = await schedule(t, id)
  assert.deepEqual(
    [paused?.running, paused?.canEdit, paused?.canResume],
    [{ collecting: true, until: noon + day + 3 * hour }, false, false],
  )
  t.supplier.ready = true
  await t.tick(3)
  assert.deepEqual([t.supplier.posts, await t.sent(id)], [3, 3])
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 2, maximum: 4, documents: 3, usd: '0.0162' },
  ])
  const done = await schedule(t, id)
  assert.deepEqual([done?.running, done?.canEdit, done?.canResume], [null, true, true])
})

await test('a busy supplier delays sending, never collecting', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  // The last run of a schedule cannot be paused anymore, so this one has a second run.
  const id = await t.start(batches(3))
  // Nothing is open yet, so the run rests until it may send again.
  const first = await claim(t, id)
  assert.equal(first?.phase, 'send')
  assert.equal(await first.step('wait', { polled: [], next: 0 }), false)
  assert.equal(await first.step('wait'), true)
  await t.setClock(noon + 59000)
  assert.equal(await claim(t, id), null)
  await t.setClock(noon + minute)
  await t.tick()
  assert.equal(t.supplier.posts, 1)

  const second = await claim(t, id)
  assert.equal(second?.phase, 'send')
  assert.equal(await second.step('wait'), true)
  const open = await claim(t, id)
  assert.equal(open?.phase, 'collect')
  assert.equal(await open.step('wait'), true)
  // After a pause the check for an unsent batch fails.
  await t.setClock(noon + 2 * minute)
  const third = await claim(t, id)
  assert.equal(third?.phase, 'send')
  assert.equal(await third.step('check'), true)
  await t.change('pause', id)
  assert.equal(await third.step('check'), false)
  assert.equal(await third.step('intent', ['a'.repeat(64)]), false)
  assert.equal(t.supplier.posts, 1)
})

await test('a missing receipt is given up after an hour and holds nothing else up', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start(batches(3), 1)
  const later = (time: number, count = 1) => at(noon + time, t.setClock, () => t.tick(count))
  t.supplier.dropped = true
  await later(0)
  t.supplier.dropped = false
  await later(0, 2)
  Object.assign(t.supplier, { receipts: true, ready: true })
  await later(59 * minute)
  assert.deepEqual([t.supplier.posts, (await t.run(id))[0]?.documents], [3, 0])

  // The pass before set the next look a minute later.
  await t.admin.query('UPDATE jobs.area_run SET next_check=0')
  await t.setClock(noon + 59 * minute)
  const early = await claim(t, id)
  assert.ok(early?.phase === 'collect')
  assert.deepEqual([early.aged, early.overdue, early.closable], [false, false, false])
  for (const result of ['missing', 'unread', 'unbought'])
    assert.equal(await early.step('skip', { result }), false)
  assert.equal(await early.step('wait'), true)

  await later(hour, 3)
  assert.equal(t.supplier.posts, 3)
  // The highest price stays with the operator, the points of the batch are empty.
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 2, maximum: 2, documents: 3, usd: '0.0162' },
  ])
  const invoice = await t.admin.query(
    `SELECT i.valid,i.total_usd FROM jobs.area_run r CROSS JOIN LATERAL jobs.area_effective_invoice(r) i
     WHERE r.schedule_id=$1`,
    [id],
  )
  assert.deepEqual(invoice.rows, [{ valid: true, total_usd: null }])
  // The operator sees what may still come. It is part of no sum.
  const { total, rows } = await areaSpending(t)
  assert.deepEqual(total, { jobs: 1, cents: 0, usd: '0.0108', undeliveredUsd: '0' })
  assert.partialDeepStrictEqual(rows, [{ result: 'partial', usd: '0.0108', openUsd: '0.0054' }])
})

await test('a worker that was off for a day gives nothing up on its first pass', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start(config, 1)
  await t.tick(2)
  await t.setClock(noon + 30 * hour)
  await t.tick()
  t.supplier.ready = true
  await t.setClock(noon + 30 * hour + minute)
  await t.tick(2)
  assert.deepEqual(await t.run(id), [
    { state: 'ready', cost: 2, maximum: 2, documents: 2, usd: '0.0108' },
  ])

  // The supplier never finishes. Each batch gets its own hour of tries.
  t.supplier.ready = false
  await t.setClock(noon)
  const stuck = await t.start(config, 1)
  await t.tick(2)
  const documents = async (time: number) => {
    await t.setClock(noon + time)
    await t.tick()
    return (await t.run(stuck))[0]?.documents
  }
  assert.equal(await documents(30 * hour), 0)
  assert.equal(await documents(30 * hour + 59 * minute), 0)
  assert.equal(await documents(31 * hour), 1)
  assert.equal(await documents(31 * hour), 1)
  assert.equal(await documents(31 * hour + 59 * minute), 1)
  assert.equal(await documents(32 * hour), 2)
  assert.equal((await t.run(stuck))[0]?.state, 'failed')
})

await test('an unfit batch stops the sending until it fits again', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start(batches(7), 1)
  await t.tick(5)
  const front = await claim(t, id)
  assert.equal(front?.phase, 'collect')
  assert.equal(await front.step('unfit'), true)
  assert.equal(await front.step('wait'), false)
  const unfit = async () =>
    (await t.admin.query<{ since: string | null }>('SELECT unfit_at AS since FROM jobs.area_run'))
      .rows[0]?.since
  assert.equal(Number(await unfit()), noon)
  t.supplier.ready = true
  await t.setClock(noon + minute)
  await t.tick()
  assert.equal(await unfit(), null)
  await t.tick()
  assert.equal(t.supplier.posts, 6)
})

await test('another price ends the sending and keeps what was sent', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start(batches(7))
  await t.tick(2)
  const changed = await claim(t, id, { ...t.source.rates, serp10: '0.0007' })
  assert.ok(changed?.phase === 'collect')
  assert.equal(changed.unitUsd, '0.0006')
  assert.equal(await changed.step('wait'), true)
  t.supplier.ready = true
  // The old price is back, but this run never sends again.
  await t.tick(2)
  assert.equal(t.supplier.posts, 2)
  assert.deepEqual(await t.run(id), [
    { state: 'partial', cost: 2, maximum: 4, documents: 2, usd: '0.0108' },
  ])
  const plan = await t.plan(id)
  assert.deepEqual([plan.state, plan.reason], ['blocked', 'rates'])
})

await test('the preview names the start with the rule that starts the run', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const preview = async (time: number, firstAt: number | null = null) => {
    await t.setClock(time)
    const request = { config, cadence: 'daily' as const, maximumRuns: 1, firstAt }
    return (await t.service.preview(t.owner, t.a, request)).start
  }
  const start = { startsAt: null, tight: false, batches: 2 }
  assert.deepEqual(await preview(tomorrow + 23 * hour + 53 * minute), start)
  const late = tomorrow + 23 * hour + 54 * minute
  assert.deepEqual(await preview(late), { ...start, startsAt: tomorrow + day })
  // A later date is kept as it is.
  assert.deepEqual(await preview(late, tomorrow + 9 * day), start)
})
