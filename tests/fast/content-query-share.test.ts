import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { queryShare } from '../../apps/web/src/content-query-share.ts'
import { searchIndex } from '../../apps/web/src/content-signals.ts'

const domain = 'garten.example'
const query = 'rosen pflegen'
const values = (impressions: number) => ({ impressions, clicks: 0, position: impressions ? 3 : null })
function pair(path: string, count: number, before: number | null) {
  return {
    name: query,
    page: 'https://' + domain + path,
    ...values(count),
    previous: before === null ? null : values(before),
  }
}
const current = pair('/rosen', 70, 10)
const other = pair('/tipps', 30, 40)
function report(queryPages = [current, other]) {
  return GoogleReport.parse({
    kind: 'search',
    current: { values: values(800), days: [], period: { from: '2026-03-08', to: '2026-03-14' } },
    previous: { values: values(900), days: [], period: { from: '2026-03-01', to: '2026-03-07' } },
    groups: { query: [{ ...values(500), name: query, previous: values(600) }] },
    queryPages,
    partial: true,
    totals: 'direct',
  })
}
function read(source: GoogleReport, compare = true) {
  const index = searchIndex(source, domain, !compare)
  const match = index.values('/rosen').matches.find((item) => item.query.name === query)
  assert.ok(match)
  return queryShare(source, match, compare)
}

await test('shares count only the paired query and retain the original evidence for each page', () => {
  const source = report([current, other, { ...pair('/tipps', 999, 555), name: 'anderer Begriff' }])
  const index = searchIndex(source, domain, false)
  assert.equal(index.values('/rosen').matches[0]?.pairs.get('/tipps'), source.queryPages?.[1])
  assert.deepEqual(read(source), {
    current: { total: 100, leader: '/rosen' },
    previous: { total: 50, leader: '/tipps' },
    changed: true,
  })
  assert.equal(read(report([current])), null)
  assert.equal(read(source, false)?.previous, null)
})

await test('a tie, a missing baseline and measured zeros are distinct', () => {
  const tie = read(report([current, pair('/tipps', 70, 40)]))
  assert.equal(tie?.current.leader, null)
  assert.equal(tie?.changed, false)
  assert.equal(read(report([current, pair('/tipps', 30, 10)]))?.changed, false)
  assert.equal(read(report([current, pair('/tipps', 30, 0)]))?.previous?.total, 10)
  assert.equal(read(report([pair('/rosen', 70, 0), pair('/tipps', 30, 0)]))?.previous, null)
})

await test('partial, unavailable or ambiguous evidence cannot establish a change of leader', () => {
  const source = report()
  for (const data of [
    { ...source, unavailable: ['queryPage'] },
    { ...source, limited: ['queryPage'] },
    { ...source, totals: undefined },
    { ...source, previous: null },
    report([current, pair('/tipps', 30, null)]),
    report([current, other, pair('/neu', 0, 40)]),
    report([current, other, pair('/doppelt', 50, 40), pair('/doppelt', 70, 15)]),
  ] satisfies GoogleReport[]) {
    const share = read(data)
    assert.equal(share?.current.total, 100)
    assert.equal(share?.previous, null)
    assert.equal(share?.changed, false)
  }
})
