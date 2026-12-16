import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import {
  comparisonMatches,
  domainComparison,
  searchIntent,
  type DomainSample,
  type MatchGroup,
} from '../../apps/web/src/domains-data.ts'
import { comparisonGroup } from '../../apps/web/src/domains-rival-data.ts'
import { snapshotComparison } from '../../apps/web/src/domains-snapshot-data.ts'

const own = 'garten.example'
const shop = 'shop.example'
const guide = 'guide.example'
const hit = (domain: string, position: number) => ({ url: 'https://' + domain + '/guide', position })
const stats = {
  intent: 'informational',
  volume: 0,
  cpc: null,
  difficulty: null,
  competition: null,
  trend: [],
}
const snapshot = DomainSnapshot.parse({
  kind: 'domainSnapshot',
  domain: own,
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
  source: 'Sample',
  origin: 'snapshot',
  date: '2026-03-05',
  depth: 2,
  partial: true,
  total: 200,
  rows: [
    { phrase: 'Shared', organic: [hit(shop, 1), hit(own, 2)] },
    { phrase: 'Two rivals', stats, organic: [hit('blog.' + shop, 1), hit(guide, 2)] },
    { phrase: 'Exclusive', organic: [hit(shop, 1), hit('blog.' + shop, 2)] },
    { phrase: 'Sparse', organic: [hit(shop, 1)] },
    { phrase: 'Ad', paid: [hit(guide, 1), hit('other.example', 2)] },
    { phrase: 'Own', organic: [hit(own, 1), hit('other.example', 2)] },
  ],
})

function phrases(data: DomainSample, index: number, anchor: number, group: MatchGroup) {
  return comparisonMatches(data, index, anchor, group).map((row) => row.phrase)
}

await test('discovery and the selected comparison agree on domain scope, channel and confirmed gaps', () => {
  const discovery = snapshotComparison(snapshot, null, [own], 'organic')
  assert.deepEqual(
    discovery.suggestions.find((s) => s.domain === shop),
    { domain: shop, keywords: 4, gaps: 2 },
  )
  const result = snapshotComparison(snapshot, null, [own, shop], 'organic')
  assert.deepEqual(phrases(result, 1, 0, 'dmFound'), ['Shared', 'Two rivals', 'Exclusive', 'Sparse'])
  assert.deepEqual(phrases(result, 1, 0, 'dmGaps'), ['Two rivals', 'Exclusive'])
  assert.deepEqual(comparisonMatches(result, 1, 0, 'dmGaps').map(searchIntent), [
    'informational',
    'unknown',
  ])
  assert.deepEqual(phrases(result, 1, 0, 'dmShared'), ['Shared'])
  assert.deepEqual(phrases(result, 0, 1, 'dmGaps'), ['Own'])
  const ads = snapshotComparison(snapshot, null, [own, guide], 'paid')
  assert.deepEqual(phrases(ads, 1, 0, 'dmGaps'), ['Ad'])
  assert.equal(ads.rows[0]?.latest.urls[1], 'https://guide.example/guide')
})

await test('five competitors can change reference without changing exclusive matches or counting unknowns', () => {
  const rivals = [shop, guide, 'one.example', 'two.example', 'three.example']
  assert.deepEqual(comparisonGroup(rivals.join(','), own), rivals)
  assert.equal(comparisonGroup(shop + ',blog.' + shop, own), null)
  const result = snapshotComparison(snapshot, null, [own, ...rivals], 'organic')
  assert.deepEqual(phrases(result, 1, 0, 'dmExclusive'), ['Exclusive'])
  assert.deepEqual(phrases(result, 1, 2, 'dmExclusive'), ['Exclusive'])
  assert.deepEqual(phrases(result, 1, 2, 'dmGaps'), ['Shared', 'Exclusive'])
  assert.deepEqual(phrases(result, 1, 2, 'dmShared'), ['Two rivals'])
  for (const [anchor] of result.domains.entries()) {
    for (const row of domainComparison(result, anchor).domains) {
      assert.equal(phrases(result, row.index, anchor, 'dmFound').length, row.found)
      assert.equal(phrases(result, row.index, anchor, 'dmGaps').length, row.gaps ?? 0)
      assert.equal(phrases(result, row.index, anchor, 'dmShared').length, row.shared ?? 0)
    }
  }
})
