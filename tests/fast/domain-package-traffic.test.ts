import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import {
  keywordGroups,
  landingPages,
  rankProfile,
  trafficChange,
} from '../../apps/web/src/domain-overview-data.ts'
import { historyPoint } from '../../apps/web/src/domain-overview-history-data.ts'
import { snapshotRows } from '../../apps/web/src/domain-overview-snapshot-data.ts'
import { translator } from '../../apps/web/src/messages.ts'

const url = 'https://store.example/roses'
const hit = [{ position: 4, url }]
const earlier = DomainSnapshot.parse({
  kind: 'domainSnapshot',
  domain: 'store.example',
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
  origin: 'history',
  source: 'File',
  sourceVersion: '1',
  depth: 20,
  partial: false,
  date: '2026-03-01',
  traffic: 555,
  rows: [
    { phrase: 'RED roses', organic: hit, traffic: 0 },
    { phrase: 'white', organic: hit, traffic: 8.5 },
    { phrase: 'pink', organic: hit, traffic: 4 },
    { phrase: 'yellow', organic: hit },
    { phrase: 'blue', organic: hit, traffic: 2 },
    { phrase: 'black', organic: [], traffic: 99 },
  ],
})
const current = DomainSnapshot.parse({
  ...earlier,
  date: '2026-03-10',
  traffic: 100,
  rows: [
    { phrase: 'Red roses', organic: hit, traffic: 12.5 },
    { phrase: 'white', organic: [{ position: 5, url: url + '/new' }], traffic: 0 },
    { phrase: 'pink', organic: hit, traffic: 4 },
    { phrase: 'yellow', organic: hit, traffic: 15 },
    { phrase: 'blue', organic: hit },
    { phrase: 'black', organic: hit, traffic: 2 },
    { phrase: 'sale', paid: hit, traffic: 99 },
    { phrase: 'absent', organic: [], traffic: 99 },
  ],
})

await test('traffic drilldowns use the exact contributing organic matches, including zero and unchanged estimates', () => {
  const point = historyPoint('current', current, earlier)
  assert.deepEqual([point.traffic, point.trafficCount, point.trafficGroups.change], [33.5, 5, 4])
  assert.deepEqual(point.rows.map(trafficChange), [12.5, -8.5, 0, null, null, null, null])
  const profile = rankProfile(point.rows, point.paired)
  for (const locale of ['de', 'en'] as const) {
    const groups = keywordGroups(profile, translator(locale))
    const terms = (id: string) => groups.find((group) => group.id === id)?.rows.map((row) => row.phrase)
    assert.deepEqual(terms('traffic'), ['Red roses', 'white', 'pink', 'yellow', 'black'])
    assert.deepEqual(terms('traffic-paired'), ['Red roses', 'white', 'pink'])
    assert.deepEqual(terms('traffic-up'), ['Red roses'])
    assert.deepEqual(terms('traffic-down'), ['white'])
    assert.deepEqual(terms('traffic-missing'), ['blue'])
  }
  const pages = landingPages(point.rows)
  assert.equal(pages[0]?.trafficGroups.change, 12.5)
  assert.equal(pages[0]?.trafficGroups.paired.length, 2)
  assert.equal(pages[1]?.traffic, 0)
  assert.equal(pages[1]?.trafficGroups.change, null)
  assert.equal(point.trafficGroups.down.length, 1)
})

await test('partial or unrelated snapshots, missing estimates and ads never generate traffic changes', () => {
  for (const patch of [{ partial: true }, { sourceVersion: '2' }, { date: current.date }]) {
    const point = historyPoint('current', current, { ...earlier, ...patch })
    assert.equal(point.traffic, 33.5)
    assert.equal(point.trafficGroups.change, null)
    assert.equal(point.trafficGroups.paired.length, 0)
  }
  const paid = rankProfile(snapshotRows(current, earlier, 'paid'), 0)
  assert.equal(paid.traffic, null)
  assert.ok(keywordGroups(paid, translator('en')).every((group) => !group.id.startsWith('traffic')))
  const missing = historyPoint(
    'missing',
    { ...current, rows: [{ phrase: 'Red roses', organic: hit }] },
    earlier,
  )
  assert.equal(missing.traffic, null)
  assert.equal(missing.trafficGroups.change, null)
})
