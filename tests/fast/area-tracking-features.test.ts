import assert from 'node:assert/strict'
import { test } from 'node:test'
import { areaCompetitorLimit, areaInfo, type AreaMeasurement } from '@crawlfoundry/contracts/documents'
import {
  areaStats,
  averageRank,
  compareAreaMeasurements,
  extractedCompetitors,
  formatAverage,
  parseAreaKeywords,
} from '../../apps/web/src/area-data.ts'
import { areaCsvFileName, areaCsvRows } from '../../apps/web/src/area-export-data.ts'
import { csvCell } from '../../apps/web/src/delimited.ts'
import { areaFixture } from '../area-fixture.ts'

await test('average rank, free competitor extraction and legacy competitor count work without extra purchase', () => {
  const base = areaFixture(Date.parse('2025-11-02T18:00:00Z'))
  // Build points containing > 20 distinct third-party domains plus own subdomains & declared rival subdomains
  const rich: AreaMeasurement = {
    ...base,
    rivals: ['beet.example'],
    points: base.points.map((pt, idx) => {
      if (idx >= 8) return { ...pt, urls: null }
      const urls = [
        idx === 0 ? 'https://shop.garten.example/blumen/' : 'https://www.beet.example/p',
        ...Array.from({ length: 9 }, (_, slot) => {
          const domIdx = (idx * 3 + slot) % 24
          return `https://comp-${domIdx}.example/page-${slot}`
        }),
      ]
      return { ...pt, urls }
    }),
  }

  const info = areaInfo(rich)
  const ownStats = areaStats(info, 'garten.example', 'all', rich)
  assert.ok(ownStats)
  assert.equal(ownStats.average, 1)
  assert.equal(formatAverage(ownStats.average, 'de'), '1,0')
  assert.equal(
    averageRank([
      { checked: 0, rank: null },
      { checked: 10, rank: null },
    ]),
    null,
  )
  assert.equal(formatAverage(null, 'en'), '–')

  // Competitor extraction excludes own domain/subdomains, merges www/declared rivals, caps at legacy 20
  const competitors = extractedCompetitors(rich)
  assert.ok(!competitors.includes('garten.example'))
  assert.ok(!competitors.includes('shop.garten.example'))
  assert.ok(competitors.includes('beet.example'))
  assert.ok(!competitors.includes('www.beet.example'))
  assert.equal(competitors.length, areaCompetitorLimit)

  // Every extracted competitor yields per-point ranks from the exact same stored URLs
  const compStats = areaStats(info, competitors[1]!, 'all', rich)
  assert.ok(compStats)
  assert.equal(compStats.complete, 8)
  assert.equal(compStats.missing, 2)
})

await test('comparing arbitrary two measurements preserves missing or shallow checks as explicit gaps', () => {
  const t1 = areaFixture(Date.parse('2025-11-01T18:00:00Z'))
  const t2 = areaFixture(Date.parse('2025-11-10T18:00:00Z'))
  // Point 0: rank 1 -> rank 3 (-2 decline)
  // Point 1: rank 2 -> rank 1 (+1 improved)
  // Point 2: rank 3 -> shallow depth 2 not_found -> MUST BE GAP (never loss!)
  t2.points[0] = {
    ...t2.points[0]!,
    urls: [
      'https://beet.example/1',
      'https://other.example/2',
      'https://shop.garten.example/blumen/',
      ...t2.points[0]!.urls!.slice(3),
    ],
  }
  t2.points[1] = {
    ...t2.points[1]!,
    urls: [
      'https://garten.example/top',
      ...t2.points[1]!.urls!.slice(0, 9).map((u, i) => `https://other.example/x-${i}-${u.length}`),
    ],
  }
  t2.points[2] = {
    ...t2.points[2]!,
    urls: ['https://beet.example/1', 'https://other.example/2'],
  }

  const diff = compareAreaMeasurements(areaInfo(t2), areaInfo(t1), 'garten.example', 'all', t2, t1)
  assert.ok(diff)
  assert.equal(diff.rows[0]?.status, 'declined')
  assert.equal(diff.rows[0]?.delta, -2)
  assert.equal(diff.rows[1]?.status, 'improved')
  assert.equal(diff.rows[1]?.delta, 1)
  assert.equal(diff.rows[2]?.status, 'gap')
  assert.equal(diff.rows[2]?.delta, null)
  // Missing point 8 on both stays gap
  assert.equal(diff.rows[8]?.status, 'gap')
  assert.equal(diff.rows[8]?.delta, null)
})

await test('CSV export rows preserve missing gaps safely and parseAreaKeywords normalizes duplicates', () => {
  const body = areaFixture(Date.parse('2025-11-02T18:00:00Z'))
  body.phrase = '=SUM(A1:A2)'
  const stats = areaStats(areaInfo(body), 'garten.example', 'all', body)
  assert.ok(stats)

  const rows = areaCsvRows(body, stats, 'garten.example', (d) => `>${d}`)
  assert.equal(rows.length, body.points.length + 1)
  assert.equal(areaCsvFileName(body, 'garten.example').startsWith('local-tracking-'), true)
  // Formula-injection neutralizing when formatted with csvCell
  assert.equal(csvCell(rows[1]![1]!), `"'=SUM(A1:A2)"`)
  // Missing point (index 8) stays null position and 0 checked, never a numeric loss
  assert.equal(rows[9]![13], 0)
  assert.equal(rows[9]![14], null)
  // Unranked within depth 10 (index 6) shows '>10'
  assert.equal(rows[7]![14], '>10')
  // Ranked point 0 (rank 1) carries URL
  assert.equal(rows[1]![14], 1)
  assert.equal(rows[1]![15], 'https://shop.garten.example/blumen/')

  assert.deepEqual(parseAreaKeywords(' Gärtnerei \nblumen, gärtnerei ,  Stauden '), [
    'Gärtnerei',
    'blumen',
    'Stauden',
  ])
})
