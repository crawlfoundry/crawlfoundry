// A stored grid is measured right away without using up its schedule, and lists all of its runs.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Cents } from '@crawlfoundry/contracts/access'
import type { PreparedMeasurement } from '@crawlfoundry/contracts/documents'
import { areaNowService } from '@crawlfoundry/core'
import {
  changeBusiness,
  editBusiness,
  readBusinesses,
  saveBusinessReference,
} from '@crawlfoundry/core/local-businesses'
import { measurementMeasures } from '../../packages/core/src/measurement-alerts.ts'
import { bind, listScopes } from '../../packages/database/src/access.ts'
import { listUnifiedSchedules } from '../../packages/database/src/automation.ts'
import * as measurementAlerts from '../../packages/database/src/measurement-alerts.ts'
import { at, config, minute, morning, selfhost } from './area-run-fixture.ts'
import { mapsGrid } from './maps-run-fixture.ts'

type Installation = Awaited<ReturnType<typeof selfhost>>
const confirm = (t: Installation, { id, version, quote }: PreparedMeasurement) =>
  t.service.change(t.owner, t.a, {
    action: 'activate',
    id,
    version,
    offerId: quote.offerId!,
    confirmed: true,
    maximumRuns: 1,
    priceVersion: quote.priceVersion!,
    maximumCents: quote.maximumCents!,
    totalCents: quote.totalCents!,
    externalUsd: quote.externalUsd,
    totalExternalUsd: quote.totalExternalUsd,
    firstAt: null,
  })
const listed = async (t: Installation) => (await t.service.list(t.owner, t.a, 1)).items

await test('a grid is measured at once and keeps its schedule', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const id = await t.start(config, 2)
  const before = await t.plan(id)
  const plan = (await listed(t))[0]!
  const target = { id: plan.id, version: plan.version }

  await assert.rejects(t.service.measureNow(t.reader, t.a, target))
  await assert.rejects(t.service.measureNow(t.owner, t.b, target), { code: 'not_found' })
  await assert.rejects(t.service.measureNow(t.owner, t.a, { ...target, version: 99 }), {
    code: 'conflict',
  })
  const foreign = { ...target, keywords: ['something else'] }
  await assert.rejects(t.service.measureNow(t.owner, t.a, foreign), { code: 'invalid_request' })

  await t.service.measureNow(t.owner, t.a, target)
  const now = await t.service.measureNow(t.owner, t.a, { ...target, devices: ['mobile'] })
  assert.deepEqual([now.quote.unitCount, now.quote.maximumRuns, now.quote.priced], [9, 1, true])
  // Only the last preparation is left, and no list shows it.
  const { rows } = await t.admin.query('SELECT id FROM jobs.area_schedule WHERE source=$1', [id])
  assert.deepEqual(rows, [{ id: now.id }])
  assert.deepEqual(
    (await listed(t)).map((row) => row.id),
    [id],
  )
  t.supplier.ready = true
  assert.equal((await confirm(t, now)).item?.state, 'active')
  await assert.rejects(confirm(t, now), { code: 'conflict' })
  const calendar = await t.app.read(t.owner, async (tx) => {
    const [scope] = await listScopes(tx, t.a)
    assert.ok(scope)
    await bind(tx, scope, 'read')
    return listUnifiedSchedules(tx, scope, 0, 1)
  })
  assert.equal(calendar.length, 1)
  // Three hours before the schedule is due.
  const early = (count: number) => at(morning - 180 * minute, t.setClock, () => t.tick(count))
  await early(1)
  const running = await t.service.runs(t.owner, t.a, plan.id)
  assert.deepEqual(
    running.items.map((row) => [row.once, row.state, row.units]),
    [[true, 'running', 9]],
  )
  await assert.rejects(t.service.measureNow(t.owner, t.a, target), { code: 'conflict' })
  await early(6)

  const done = (await t.service.runs(t.owner, t.a, plan.id)).items[0]!
  assert.deepEqual([done.state, done.missing, done.measurements.length], ['ready', 0, 1])
  assert.ok(done.finishedAt && done.chargedUsd)
  assert.deepEqual(await t.plan(id), before)
  assert.equal((await t.service.read(t.owner, t.a, plan.id)).run.state, 'waiting')

  // The schedule still runs at its own time.
  await at(morning + minute, t.setClock, () => t.tick(8))
  const all = await t.service.runs(t.owner, t.a, plan.id)
  assert.deepEqual(
    all.items.map((row) => row.once),
    [false, true],
  )
  assert.equal((await t.plan(id)).admitted, 1)
  // The run against the one before it, the way a limit compares them.
  const facts = () => t.worker.process((tx) => measurementAlerts.local(tx, all.items[0]!.id))
  const same = await facts()
  assert.ok(same?.length)
  assert.ok(same.every(({ found }) => found.eligible === 9 && found.now === 9 && found.before === 9))
  await t.admin.query(
    `UPDATE data.document SET body=replace(body::text,'//garten.example','//andere.example')::jsonb WHERE id=ANY($1)`,
    [all.items[0]!.measurements],
  )
  const less = await facts()
  assert.deepEqual(
    [
      measurementMeasures.local_found_drop(less, 100)?.before,
      measurementMeasures.local_found_drop(same, 1),
    ],
    [100, null],
  )
  await assert.rejects(t.service.runs(t.owner, t.b, plan.id), { code: 'not_found' })
})

await test('the map shows its grid and measures it at the price it showed', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const now = areaNowService(t.app, t.service)
  t.supplier.ready = true
  await t.start(config, 2)
  await at(morning + minute, t.setClock, () => t.tick(8))
  const plan = (await listed(t))[0]!
  const [first] = (await t.service.runs(t.owner, t.a, plan.id)).items
  const shown = first!.measurements[0]!
  assert.deepEqual([first!.state, first!.done], ['ready', first!.units])

  const before = await now.read(t.owner, t.a, shown)
  assert.deepEqual([before.grid?.id, before.run], [plan.id, null])
  await assert.rejects(now.read(t.reader, t.a, shown), { code: 'forbidden' })
  const none = { grid: null, run: null }
  const other = await now.read(t.owner, t.b, shown)
  assert.deepEqual([other.grid, other.run], [none.grid, none.run])
  const absent = await now.read(t.owner, t.a, randomUUID() as typeof shown)
  assert.deepEqual([absent.grid, absent.run], [none.grid, none.run])

  const choice = { keywords: plan.config.keywords.slice(0, 1), devices: ['mobile' as const] }
  const priced = async (chosen = choice) => {
    const quote = await t.service.preview(t.owner, t.a, {
      ...{ config: { ...plan.config, ...chosen }, cadence: plan.cadence, maximumRuns: 1 },
      ...{ firstAt: null, capPerRunCents: null, capTotalCents: null },
    })
    return {
      ...{ id: plan.id, version: before.grid!.version, ...choice, confirmed: true as const },
      ...{ offerId: quote.offerId!, priceVersion: quote.priceVersion! },
      ...{ maximumCents: quote.maximumCents!, totalCents: quote.totalCents! },
      ...{ externalUsd: quote.externalUsd, totalExternalUsd: quote.totalExternalUsd },
    }
  }
  const offer = await priced()
  await assert.rejects(now.measure(t.reader, t.a, offer))
  await assert.rejects(now.measure(t.owner, t.b, offer), { code: 'not_found' })
  await assert.rejects(now.measure(t.owner, t.a, { ...offer, offerId: randomUUID() }), {
    code: 'conflict',
  })
  await assert.rejects(
    now.measure(t.owner, t.a, { ...offer, maximumCents: (offer.maximumCents + 1) as Cents }),
    {
      code: 'conflict',
    },
  )
  // The price of one choice never buys another one.
  if (plan.config.devices.length > 1)
    await assert.rejects(
      now.measure(t.owner, t.a, { ...offer, devices: plan.config.devices, version: offer.version }),
      { code: 'conflict' },
    )
  assert.equal((await now.read(t.owner, t.a, shown)).run, null)

  const { item } = await now.measure(t.owner, t.a, offer)
  const waiting = (await now.read(t.owner, t.a, shown)).run
  assert.deepEqual(
    [waiting?.scheduleId, waiting?.once, waiting?.open, waiting?.state, waiting?.units, waiting?.done],
    [item?.id, true, true, 'waiting', 9, 0],
  )
  assert.equal(waiting?.quotedExternalUsd, offer.externalUsd)
  // Nobody buys the same grid a second time meanwhile, not even with a fresh price.
  await assert.rejects(now.measure(t.owner, t.a, offer), { code: 'conflict' })
  await assert.rejects(
    priced().then((again) => now.measure(t.owner, t.a, again)),
    { code: 'conflict' },
  )

  await at(morning + 30 * minute, t.setClock, () => t.tick(1))
  const running = (await now.read(t.owner, t.a, shown)).run
  assert.deepEqual([running?.state, running?.open, running?.finishedAt], ['running', true, null])
  await at(morning + 40 * minute, t.setClock, () => t.tick(6))
  const done = (await now.read(t.owner, t.a, shown)).run
  assert.deepEqual(
    [done?.state, done?.open, done?.done, done?.measurements.length],
    ['ready', false, 9, 1],
  )
  assert.ok(done?.finishedAt && done.chargedUsd)
  // The new measurement leads to the same grid.
  assert.equal((await now.read(t.owner, t.a, done.measurements[0]!)).grid?.id, plan.id)
  assert.equal((await t.service.read(t.owner, t.a, plan.id)).item.admitted, 1)
})

await test('a business is read from its address and changed under its version', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const reference =
    'https://www.google.com/maps/place/G%C3%A4rtnerei+Beispiel/@52.51,13.4,17z/data=!4m6!3m5!1s0x47a84e373f035901:0xaba4a75d7f4ae0ca!8m2!3d52.51!4d13.4!16s'
  const saved = await saveBusinessReference(t.app, t.owner, t.a, { reference })
  assert.deepEqual(
    [saved.name, saved.cid, saved.position],
    ['Gärtnerei Beispiel', '12368194496675635402', { lat: 52.51, lon: 13.4 }],
  )
  const again = await saveBusinessReference(t.app, t.owner, t.a, {
    reference: saved.cid!,
    name: 'Neuer Name',
  })
  assert.deepEqual([again.id, again.name, again.version], [saved.id, 'Neuer Name', 2])
  const nameless = { reference: '1234' }
  await assert.rejects(async () => saveBusinessReference(t.app, t.owner, t.a, nameless), {
    code: 'invalid_request',
  })
  const wrong = { reference: 'https://example.org/maps/place/X' }
  await assert.rejects(async () => saveBusinessReference(t.app, t.owner, t.a, wrong), {
    code: 'invalid_request',
  })
  const edit = { id: saved.id, version: 2, address: 'Weg 1' }
  const edited = await editBusiness(t.app, t.owner, t.a, edit)
  assert.deepEqual([edited.name, edited.address, edited.version], ['Neuer Name', 'Weg 1', 3])
  await assert.rejects(editBusiness(t.app, t.owner, t.a, edit), { code: 'conflict' })
  await assert.rejects(editBusiness(t.app, t.owner, t.b, edit), { code: 'not_found' })
  await assert.rejects(editBusiness(t.app, t.reader, t.a, { ...edit, version: 3 }))
  assert.equal((await readBusinesses(t.app, t.owner, t.a)).items.length, 1)
})

await test('a grid on Google Maps takes the stored place, and a removed one stops it', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const grid = await mapsGrid(t.app, t.owner, t.a)
  const { item } = await t.service.change(t.owner, t.a, {
    ...{ action: 'save', config: grid, cadence: 'weekly', maximumRuns: 4, firstAt: null },
    ...{ capPerRunCents: null, capTotalCents: null },
  })
  assert.ok(item)
  const now = await t.service.measureNow(t.owner, t.a, { id: item.id, version: item.version })
  assert.equal((await confirm(t, now)).item?.maximumRuns, 1)
  const [place] = (await readBusinesses(t.app, t.owner, t.a)).items
  const remove = { action: 'remove', id: place!.id, version: place!.version } as const
  await assert.rejects(changeBusiness(t.app, t.owner, t.a, remove), { code: 'conflict' })
})
