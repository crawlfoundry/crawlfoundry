import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  AreaChangeInput,
  AreaPreviewInput,
  AreaGridConfig,
  AreaMeasurement,
  AreaQuoteRequest,
  AreaScheduleCommand,
  AreaScheduleId,
  areaCheckUnits,
  areaGridSizes,
  areaMaxKeywords,
  areaMaxLat,
  areaMaxRadiusM,
  areaMaxRuns,
  areaMinRadiusM,
  areaScheduleBudget,
  buildAreaPoints,
  coordinateKey,
  gridPointCount,
  projectPoint,
} from '@crawlfoundry/contracts/documents'

await test('area grid coordinate generator fits every preset inside radius and antimeridian bounds', () => {
  const centers = [
    { lat: 0, lon: 0 },
    { lat: 52.51, lon: 13.4 },
    { lat: areaMaxLat, lon: 10 },
    { lat: -areaMaxLat, lon: -10 },
    { lat: 15, lon: 179.99 },
    { lat: -15, lon: -179.99 },
  ]
  for (const center of centers) {
    for (const radiusM of [areaMinRadiusM, 5000, areaMaxRadiusM]) {
      for (const grid of areaGridSizes) {
        const points = buildAreaPoints(center, radiusM, grid)
        assert.equal(points.length, gridPointCount(grid))
        assert.equal(new Set(points.map(coordinateKey)).size, points.length)
        for (const pt of points) {
          assert.ok(Math.abs(pt.lat) <= 90)
          assert.ok(pt.lon >= -180 && pt.lon < 180)
          assert.ok(projectPoint(center, pt).metres <= radiusM)
        }
        const doc = AreaMeasurement.parse({
          kind: 'areaMeasurement',
          domain: 'garten.example',
          rivals: [],
          phrase: 'Gärtnerei',
          market: {
            engine: 'google',
            market: 'DE',
            language: 'de',
            device: 'mobile',
            location: 'Berlin',
          },
          observedAt: Date.parse('2025-11-02T18:00:00Z'),
          source: 'Test',
          sourceVersion: '1',
          center,
          radiusM,
          depth: 10,
          points: points.map((p) => ({ ...p, urls: null })),
        })
        assert.equal(doc.points.length, points.length)
      }
    }
  }
})

await test('area location, keyword limits, units and schedule budget enforce legacy product caps', () => {
  const baseConfig = {
    location: 'Berlin Mitte',
    market: 'DE' as const,
    language: 'de' as const,
    engine: 'google' as const,
    center: { lat: 52.51, lon: 13.4 },
    radiusM: 2000,
    grid: '5x5' as const,
    keywords: ['gärtnerei', 'blumenladen'],
    devices: ['mobile' as const, 'desktop' as const],
    depth: 10 as const,
  }
  const parsed = AreaGridConfig.parse(baseConfig)
  assert.equal(areaCheckUnits(parsed), 25 * 2 * 2)

  // Rejects legacy boundary violations
  assert.throws(() => AreaGridConfig.parse({ ...baseConfig, location: 'A' }))
  assert.throws(() => AreaGridConfig.parse({ ...baseConfig, radiusM: areaMinRadiusM - 1 }))
  assert.throws(() => AreaGridConfig.parse({ ...baseConfig, radiusM: areaMaxRadiusM + 1 }))
  assert.throws(() => AreaGridConfig.parse({ ...baseConfig, center: { lat: 80.1, lon: 13.4 } }))
  assert.throws(() => AreaGridConfig.parse({ ...baseConfig, devices: [] }))
  assert.throws(() => AreaGridConfig.parse({ ...baseConfig, devices: ['mobile', 'mobile'] }))
  assert.throws(() =>
    AreaGridConfig.parse({
      ...baseConfig,
      keywords: ['Blumen', 'blumen '],
    }),
  )
  assert.throws(() =>
    AreaGridConfig.parse({
      ...baseConfig,
      keywords: Array.from({ length: areaMaxKeywords + 1 }, (_, i) => `keyword ${i + 1}`),
    }),
  )

  // Budget & schedule contracts enforce total >= per-run cap and exact USD arithmetic
  const budget = areaScheduleBudget({ maximumCents: 150 as never, externalUsd: '0.125' }, 12)
  assert.equal(budget.maximumRuns, 12)
  assert.equal(budget.totalCents, 1800)
  assert.equal(budget.totalExternalUsd, '1.5')

  assert.throws(() =>
    AreaQuoteRequest.parse({
      config: baseConfig,
      cadence: 'weekly',
      maximumRuns: areaMaxRuns + 1,
    }),
  )

  assert.throws(() =>
    AreaScheduleCommand.parse({
      action: 'save',
      config: baseConfig,
      cadence: 'weekly',
      maximumRuns: 4,
      firstAt: null,
      capPerRunCents: 500,
      capTotalCents: 400,
    }),
  )

  const validSave = AreaScheduleCommand.parse({
    action: 'save',
    id: AreaScheduleId.parse(randomUUID()),
    version: 2,
    config: baseConfig,
    cadence: 'monthly',
    maximumRuns: 6,
    firstAt: null,
    capPerRunCents: 500,
    capTotalCents: 3000,
  })
  assert.equal(validSave.action, 'save')
  const preview = { config: baseConfig, cadence: 'weekly', maximumRuns: 1 }
  assert.equal(AreaPreviewInput.safeParse(preview).success, false)
  assert.equal(AreaChangeInput.safeParse(validSave).success, false)
  assert.deepEqual(AreaPreviewInput.parse({ ...preview, centerConfirmed: true }), preview)
  assert.deepEqual(AreaChangeInput.parse({ ...validSave, centerConfirmed: true }), validSave)
})
