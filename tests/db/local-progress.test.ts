// What a running grid shows point by point, and what a purchase of a part of it costs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaScheduleId, type AreaGridConfig, type DocumentId } from '@crawlfoundry/contracts/documents'
import { areaNowService, readLocalMeasurement } from '@crawlfoundry/core'
import { activate, at, hosted, listing, minute, morning, selfhost, single } from './area-run-fixture.ts'
import { mapsGrid } from './maps-run-fixture.ts'

type Points = NonNullable<
  NonNullable<Awaited<ReturnType<ReturnType<typeof areaNowService>['read']>>['run']>['points']
>
// Follows a run to its end. A point never changes once it is shown, and in the end every point
// says what the stored measurement of its keyword and device says.
async function followed(t: Awaited<ReturnType<typeof selfhost>>, config: AreaGridConfig) {
  const grid = await t.start(config, 1)
  const now = areaNowService(t.app, t.service)
  const seen = new Map<string, Points[number]>()
  const partial = new Set<number>()
  let measurements: readonly DocumentId[] = []
  for (let pass = 0; pass < 40 && !measurements.length; pass++) {
    await at(morning + (pass + 1) * minute, t.setClock, () => t.tick(1))
    const { run } = await now.read(t.owner, t.a, { grid: AreaScheduleId.parse(grid) })
    // A finished run of the schedule is part of its history.
    if (!run) measurements = (await t.service.runs(t.owner, t.a, grid)).items[0]?.measurements ?? []
    const points = run?.points ?? []
    if (points.length) {
      assert.equal(points.length, run?.units)
      const known = points.filter((point) => point.state !== 'pending')
      assert.equal(known.length, run?.done)
      partial.add(known.length)
      for (const point of known) {
        const key = [point.keyword, point.device, point.index].join()
        assert.deepEqual(point, seen.get(key) ?? point)
        seen.set(key, point)
      }
    }
  }
  assert.equal(measurements.length, config.keywords.length * config.devices.length)
  const stored = new Map<string, { checked: number | null; rank: number | null }>()
  for (const id of measurements) {
    const { measurement, points } = await readLocalMeasurement(t.app, t.owner, t.a, { id })
    const keyword = config.keywords.indexOf(measurement.phrase)
    const device = config.devices.findIndex((device) => device === measurement.device)
    for (const { index, checked, rank } of points)
      stored.set([keyword, device, index].join(), { checked, rank })
  }
  assert.ok(seen.size > 0)
  for (const [key, { checked, rank }] of seen)
    assert.deepEqual(
      [key, checked || null, rank],
      [key, stored.get(key)?.checked ?? null, stored.get(key)?.rank],
    )
  return { seen, partial }
}

await test('points of several batches, devices and keywords match the stored measurements', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  t.supplier.ready = true
  // The first 60 points of each batch have results, the others end without one.
  t.supplier.found = 60
  const config = { ...single, grid: '11x11' as const, keywords: ['garden', 'roses'] }
  const { seen, partial } = await followed(t, { ...config, devices: ['mobile', 'desktop'] })
  const states = new Set([...seen.values()].map((point) => point.state))
  assert.ok(states.has('found') && states.size === 2, [...states].join())
  assert.ok(
    [...partial].some((done) => done % 121 !== 0),
    [...partial].join(),
  )
})

await test('points on Google Maps match the stored measurement', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  t.supplier.ready = true
  // The own place, ID 1001, is second at the first point, third at the next and so on.
  t.supplier.listings = (place) =>
    Array.from({ length: 8 }, (_, i) =>
      listing(i + 1, i === place + 1 ? { cid: '1001' } : { cid: '2' + i }),
    )
  const config = await mapsGrid(t.app, t.owner, t.a)
  const { seen, partial } = await followed(t, {
    ...config,
    grid: '11x11',
    keywords: ['garden', 'roses'],
  })
  const states = new Set([...seen.values()].map((point) => point.state))
  assert.deepEqual([...states].sort(), ['found', 'outside'])
  assert.ok(
    [...partial].some((done) => done % 121 !== 0),
    [...partial].join(),
  )
})

await test('a part of a grid costs its own points and is bought once', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  t.supplier.ready = true
  const config = { ...single, grid: '15x15' as const, keywords: ['garden', 'roses'] }
  const id = await activate(t.service, t.owner, t.a, config, { maximumRuns: 1 })
  const { item } = await t.service.read(t.owner, t.a, id)
  // 450 points × 0.0006 USD with the markup of a half.
  assert.deepEqual([item.unitsPerRun, item.quotedPerRunCents], [450, 41])
  const now = areaNowService(t.app, t.service)
  const choice = { id, version: item.version, keywords: ['roses'], devices: single.devices }
  const quote = await now.preview(t.owner, t.a, { ...choice, centerConfirmed: true })
  assert.deepEqual([quote.unitCount, quote.maximumCents, quote.totalCents], [225, 21, 21])
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  const offer = {
    ...choice,
    confirmed: true as const,
    offerId: quote.offerId!,
    priceVersion: quote.priceVersion!,
    maximumCents: quote.maximumCents!,
    totalCents: quote.totalCents!,
    externalUsd: quote.externalUsd,
    totalExternalUsd: quote.totalExternalUsd,
  }
  const answers = await Promise.allSettled([1, 2, 3].map(() => now.measure(t.owner, t.a, offer)))
  assert.deepEqual(answers.map(({ status }) => status).sort(), ['fulfilled', 'rejected', 'rejected'])
  await assert.rejects(now.measure(t.owner, t.a, offer), { code: 'conflict' })
  await at(morning - 60 * minute, t.setClock, () => t.tick(1))
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 21 })
  await at(morning - 50 * minute, t.setClock, () => t.tick(12))
  const { run } = await now.read(t.owner, t.a, { grid: AreaScheduleId.parse(id) })
  assert.partialDeepStrictEqual(run, { once: true, open: false, state: 'ready', units: 225, done: 225 })
  assert.deepEqual([run?.keywords, run?.measurements.length, run?.chargedCents], [['roses'], 1, 21])
  assert.deepEqual(await t.wallet(), { balance: 979, reserved: 0 })
  assert.equal(t.supplier.posts, 3)
  // A settled run does not make the old offer good again.
  await assert.rejects(now.measure(t.owner, t.a, offer), { code: 'conflict' })
  // Once a date of the schedule has come, nothing else of this grid is sold until its run is over.
  const ask = { ...choice, centerConfirmed: true as const }
  assert.equal((await now.preview(t.owner, t.a, ask)).reason, null)
  const next = (when: number) =>
    t.cash.query('UPDATE jobs.area_schedule SET next_at=$2 WHERE id=$1', [id, when])
  const come = Date.now() - minute
  await next(come)
  const due = (await now.read(t.owner, t.a, { grid: AreaScheduleId.parse(id) })).run
  assert.partialDeepStrictEqual(due, { once: false, open: true, state: 'waiting', done: 0, units: 450 })
  assert.deepEqual([due?.startsAt, due?.chargedCents], [come, null])
  assert.ok(due?.points?.every(({ state }) => state === 'pending'))
  await assert.rejects(now.preview(t.owner, t.a, ask), { code: 'conflict' })
  await next(morning)
  await at(morning + minute, t.setClock, () => t.tick(40))
  const scheduled = (await t.service.runs(t.owner, t.a, id)).items.find((row) => !row.once)
  assert.deepEqual([scheduled?.units, scheduled?.measurements.length], [450, 2])
  assert.deepEqual(await t.wallet(), { balance: 938, reserved: 0 })
})
