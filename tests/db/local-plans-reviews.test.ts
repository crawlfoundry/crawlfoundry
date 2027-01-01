import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { AreaGridConfig, DocumentId, type AreaMeasurement } from '@crawlfoundry/contracts/documents'
import { areaScheduleService, readLocalOverview, storeDocument } from '@crawlfoundry/core'
import { evaluationShop, read } from '../evaluations.ts'
import { webGrid } from '../local-fixture.ts'
import { buying } from '../purchases.ts'
import { setup, type TestSystem } from '../setup.ts'
import { hosted } from './area-run-fixture.ts'

const spot = { center: { lat: 52.52, lon: 13.405 }, grid: 'ring9', radiusM: 500 } as const
const place = { ...spot, location: 'Berlin', market: 'DE', language: 'de', depth: 20 }
function measurement(phrase: string, ago: number, device: 'mobile' | 'desktop' = 'mobile') {
  const options = { spot, location: place.location, device, depth: 20 }
  return { ...webGrid(phrase, Date.now() - ago, () => 1, options), rivals: [] }
}

async function keep({ app, fixture }: Pick<TestSystem, 'app' | 'fixture'>, body: AreaMeasurement) {
  const { owner, a } = fixture
  const id = DocumentId.parse(randomUUID())
  await storeDocument(app, owner, a, { id, title: 'Berlin', version: null, maximumCents: 0, body })
  return id
}

async function preview(second: string) {
  await using resources = new AsyncDisposableStack()
  const cloud = await hosted(resources, {
    uses: ['app', 'wallet', 'report', 'export', 'reuse', 'api', 'mcp'],
    products: ['area', 'areaMaps'],
  })
  const { app, worker, cash: admin, fixture, origin, tariff: cloudCard } = cloud
  const t = await buying(resources, {
    ...{ app, worker, admin, fixture, options: { origin, cloudCard } },
    source: () => assert.fail('Die Vorschau darf keinen Auftrag senden'),
  })
  const program = await t.server.connect('mcp')
  await t.agree(program)
  await keep(t, measurement('Cafe', 120_000))
  await keep(t, measurement(second, 60_000))
  const price = async (devices: string[]) => {
    const request = { action: 'grid', ...place, keywords: ['Cafe'], devices }
    return t.data(PurchasePreview, await t.server.call(program, 'local_preview', request))
  }
  const mobile = await price(['mobile'])
  const both = await price(['mobile', 'desktop'])
  assert.deepEqual(
    [mobile.state, mobile.reused.count, mobile.items.length, both.state],
    ['nothing_to_buy', 1, 0, 'ready'],
    'Mobil ist einmal abgedeckt, für Desktop fehlt die Messung weiterhin',
  )
}

await test('Zwei Schreibweisen ersetzen kein zweites Gerät', () => preview('CAFE'))
await test('Wiederholte Messung auf demselben Gerät', () => preview('Cafe'))

async function plan(t: TestSystem, changes: Partial<AreaGridConfig> = {}) {
  const { owner, a } = t.fixture
  const config = AreaGridConfig.parse({
    ...place,
    engine: 'google',
    devices: ['mobile'],
    keywords: ['Cafe'],
    ...changes,
  })
  const { item } = await areaScheduleService(t.app, () => undefined).change(owner, a, {
    ...{ action: 'save', config, cadence: 'weekly', maximumRuns: 12, firstAt: null },
    ...{ capPerRunCents: null, capTotalCents: null },
  })
  assert.ok(item)
  return item.id
}

async function cards(otherName: string) {
  await using t = await setup()
  const { a, owner } = t.fixture
  const other = await plan(t, {
    location: otherName,
    center: { lat: 52.54, lon: 13.45 },
    grid: '5x5',
  })
  const own = await plan(t)
  await keep(t, measurement('Cafe', 60_000))
  const overview = await readLocalOverview(t.app, owner, a, { surface: 'organic', place: other })
  assert.equal(overview.places.find((p) => p.key === own)?.measured, 1)
  const [row] = overview.rows.items
  const card = overview.places.find((p) => p.key === other)
  assert.deepEqual(
    [overview.chosen, card?.measured, row?.planned, row?.id],
    [other, 0, true, null],
    'Das ungemessene 5×5-Raster darf weder Treffer noch das Dokument des Neunerrasters zeigen',
  )
}

await test('Gleichnamige Raster mit verschiedenen Mittelpunkten', () => cards('Berlin'))
await test('Zwei Städte mit getrennten Rastern', () => cards('Potsdam'))

async function links(desktopWord: string) {
  await using t = await setup()
  const { a, owner } = t.fixture
  const mobile = await plan(t)
  const desktop = await plan(t, { devices: ['desktop'], keywords: [desktopWord] })
  const open = async (body: AreaMeasurement) => {
    const document = await keep(t, body)
    return (await readLocalOverview(t.app, owner, a, { surface: 'organic', document })).chosen
  }
  const first = await open(measurement('Cafe', 120_000))
  const second = await open(measurement(desktopWord, 60_000, 'desktop'))
  assert.deepEqual(
    [first, second],
    [mobile, desktop],
    'Der Direktlink muss für jedes Dokument das Raster seines Geräts öffnen',
  )
}

await test('Direktlinks bei gleichem Suchbegriff auf zwei Geräten', () => links('Cafe'))
await test('Direktlinks mit verschiedenen Suchbegriffen', () => links('Kuchen'))

async function reviews(fetched: boolean) {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources, { reviews: [] })
  const program = await t.server.connect('mcp')
  await t.agree(program)
  if (fetched) {
    await t.buy(program, 'reviews', t.wish('reviews'))
    const result = await t.admin.query<{ received: number }>(
      "SELECT received FROM data.business_measure WHERE workspace_id=$1 AND kind='reviews'",
      [t.fixture.a],
    )
    assert.deepEqual(result.rows, [{ received: 0 }], 'Die leere Lieferung muss gespeichert sein')
  }
  const reply = await t.server.call(program, 'local_businesses', { view: 'reviews' })
  assert.deepEqual(read<{ items: unknown[] }>(reply).items, [])
  const missing = reply.body.missing as { reason: string }[]
  assert.equal(
    missing.some(({ reason }) => reason === 'not_measured'),
    !fetched,
    'Nur vor dem ersten Abruf darf die leere Liste als noch nie abgerufen gelten',
  )
}

await test('Erfolgreicher Abruf ohne Rezensionen', () => reviews(true))
await test('Ohne bisherigen Abruf fehlen die Rezensionen', () => reviews(false))
