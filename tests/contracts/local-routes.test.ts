// The ways of the local rankings over HTTP: another customer of the same team, another team and a
// member who only reads get nothing they may not have.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  AreaGridConfig,
  AreaScheduleResult,
  LocalDays,
  LocalOverview,
  LocalRivals,
  LocalSuggestions,
} from '@crawlfoundry/contracts/documents'
import { local } from '../../tools/local.ts'
import { areaFixture } from '../area-fixture.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'

const config = AreaGridConfig.parse({
  location: 'Berlin Mitte',
  market: 'DE',
  language: 'de',
  engine: 'google',
  center: { lat: 52.51, lon: 13.4 },
  radiusM: 2000,
  grid: 'ring9',
  keywords: ['garten'],
  devices: ['mobile'],
  depth: 10,
})
const days = { from: '2025-11-01', to: '2025-11-30', surface: 'organic' }

await test('local rankings answer foreign, unknown and reading callers alike', async () => {
  await using t = await local({ worker: false })
  const { a, b, c } = t.fixture
  const owner = await featureClient(t, 'owner')
  const reader = await featureClient(t, 'reader')
  const other = await featureClient(t, 'other')
  const id = randomUUID()
  const body = areaFixture()
  await ok(
    await owner.call('documents/save', { id, title: 'Mitte', version: null, maximumCents: 0, body }),
  )
  const { item } = AreaScheduleResult.parse(
    await ok(
      await owner.call('documents/change-area-schedule', {
        ...{ action: 'save', config, cadence: 'weekly', maximumRuns: 1, firstAt: null },
        ...{ capPerRunCents: null, capTotalCents: null, centerConfirmed: true },
      }),
    ),
  )
  assert.ok(item)
  const grid = {
    version: item.version,
    keywords: ['garten'],
    devices: ['mobile'],
    centerConfirmed: true,
  }
  const named: [string, (id: string) => object, string][] = [
    ['documents/local-task', (measurementId) => ({ measurementId }), id],
    ['documents/local-rivals', (measurement) => ({ id: measurement, band: 'all' }), id],
    ['documents/preview-area-now', (schedule) => ({ id: schedule, ...grid }), item.id],
    ['documents/area-now', (schedule) => ({ grid: schedule }), item.id],
  ]
  for (const [path, input, own] of named) {
    // An ID of this website is unknown on every other one, like one nobody has.
    for (const site of [b, a]) {
      const response = await owner.call(path, input(site === a ? randomUUID() : own), site)
      await expectProblem(response, 404, 'not_found')
    }
    await expectProblem(await other.call(path, input(own), c), 404, 'not_found')
  }
  const open: [string, object][] = [
    ['documents/local-days', days],
    ['documents/local-overview', { surface: 'organic' }],
    ['documents/local-suggestions', {}],
    ['sources/local-clicks', {}],
    ...named.map(([path, input, own]): [string, object] => [path, input(own)]),
  ]
  for (const [path, input] of open) {
    const [foreign, unknown] = [
      await other.call(path, input, a),
      await other.call(path, input, randomUUID()),
    ]
    assert.deepEqual([path, foreign.status], [path, unknown.status])
    assert.ok([401, 403, 404, 409].includes(foreign.status), path + ' ' + foreign.status)
  }

  // Whoever only reads sees the results, but opens no task, loads nothing and gets no price.
  assert.equal(
    LocalDays.parse(await ok(await reader.call('documents/local-days', days))).items.length,
    1,
  )
  assert.equal(
    LocalDays.parse(await ok(await owner.call('documents/local-days', days, b))).items.length,
    0,
  )
  // The schedule belongs to those who manage the website.
  const overview = async (who: typeof owner, site?: string) =>
    LocalOverview.parse(
      await ok(await who.call('documents/local-overview', { surface: 'organic' }, site)),
    ).places.map(({ location, schedule }) => [location, schedule?.id])
  assert.deepEqual(await overview(owner), [
    ['Berlin Mitte', item.id],
    ['Mitte', undefined],
  ])
  assert.deepEqual(await overview(reader), [['Mitte', undefined]])
  assert.deepEqual(await overview(owner, b), [])
  LocalSuggestions.parse(await ok(await reader.call('documents/local-suggestions', {})))
  LocalRivals.parse(await ok(await reader.call('documents/local-rivals', { id, band: 'all' })))
  for (const [path, input] of open.filter(([path]) => !/days|overview|suggestions|rivals/.test(path)))
    await expectProblem(await reader.call(path, input), 403)
})
