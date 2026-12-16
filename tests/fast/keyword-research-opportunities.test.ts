import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { KeywordRow, Comparison } from '@crawlfoundry/contracts/keywords'
import { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { translator } from '../../apps/web/src/messages.ts'
import { reason, savedIdeas } from '../../apps/web/src/keyword-research-data.ts'
import {
  compareIdeas,
  queryIdeas,
  relatedIdeas,
} from '../../apps/web/src/keyword-research-opportunities.ts'
import { examples, sampleSuggestions, sampleRows } from '../../apps/web/src/keyword-research-examples.ts'

const t = translator('de')
const scope = { market: 'AT', language: 'en', device: 'mobile' } as const
const domain = 'garten.example'
const now = Date.now()
const current = {
  organic: null,
  absolute: null,
  url: null,
  source: 'manual',
  observedAt: now,
  depth: 10,
} as const
const previous = {
  ...current,
  organic: 9,
  absolute: 10,
  url: 'https://garten.example/rosen',
  observedAt: now - 86400000,
}
const keyword = KeywordRow.parse({
  id: randomUUID(),
  phrase: 'Rosen schneiden',
  ...scope,
  engine: 'google',
  location: null,
  source: 'manual',
  lists: [],
  tracked: true,
  createdAt: now,
  updatedAt: now,
  version: 1,
  topic: null,
  metrics: null,
  position: current,
  previous,
})

await test('research groups search terms only by evidenced public target pages and comparable periods', () => {
  const values = { clicks: 19, impressions: 210, position: 4.7 }
  const before = { ...values, clicks: 24 }
  const q = { ...values, previous: before, name: 'rosen schneiden' }
  const report = GoogleReport.parse({
    kind: 'search',
    partial: false,
    current: { period: { from: '2025-02-01', to: '2025-02-28' }, values, days: [] },
    previous: { period: { from: '2025-01-04', to: '2025-01-31' }, values: before, days: [] },
    groups: { query: [q] },
    queryPages: [
      'https://garten.example/rosen',
      'https://garten.example/rosen',
      'https://garten.example/rosen?private=yes',
      'https://foreign.example/rosen',
      'https://garten.example/a#secret',
    ].map((page) => ({ ...q, page })),
  })
  const results = (data: GoogleReport) => queryIdeas(data, 'Rosen', savedIdeas([keyword]), domain, t)
  const [first] = results(report)
  assert.ok(first)
  assert.equal(first.pages, 1)
  assert.equal(first.topic, '/rosen')
  assert.equal(first.alsoSaved, true)
  assert.equal(reason(first), 'krClicksDrop')
  assert.equal(first.keyword, undefined)
  assert.equal(first.volume, undefined)
  report.queryPages?.push({ ...q, name: 'Rosen schneiden', page: 'https://garten.example/variante' })
  assert.equal(results(report)[0]?.pages, 1)
  report.queryPages?.push({ ...q, page: 'https://garten.example/schnitt' })
  const [many] = results(report)
  assert.equal(many?.topic, 'Mehrere Zielseiten')
  assert.equal(many?.pages, 2)
  assert.ok(report.previous)
  for (const period of [
    { from: '2025-01-03', to: '2025-01-31' },
    { from: '2025-01-05', to: '2025-02-01' },
  ]) {
    assert.equal(
      results({ ...report, previous: { ...report.previous, period } })[0]?.query?.previous,
      null,
    )
  }
  assert.equal(results({ ...report, previous: null })[0]?.query?.previous, null)
  assert.equal(queryIdeas(report, 'Rosen', [], 'foreign.example', t)[0]?.alsoSaved, undefined)
})

await test('related queries use the exact landing page, not an aggregate or a lexical guess', () => {
  const values = { clicks: 19, impressions: 210, position: 4.7 }
  const paired = (name: string, page: string, impressions = values.impressions) => ({
    ...values,
    name,
    page,
    impressions,
    previous: values,
  })
  const a = 'https://garten.example/rosen'
  const b = 'https://garten.example/pflanzen'
  const report = GoogleReport.parse({
    kind: 'search',
    partial: false,
    current: { period: { from: '2025-02-01', to: '2025-02-28' }, values, days: [] },
    previous: null,
    groups: { query: [{ ...values, name: 'aus aggregierten Zahlen', previous: null }] },
    queryPages: [
      paired('rosen schneiden', a),
      paired('was ist im März zu tun?', a, 50),
      paired('rosen pflegen', b),
      paired('was ist im März zu tun?', b, 80),
      paired('rosen düngen', b, 70),
      paired('andere Seite', a + '/mehr'),
      paired('anderer Host', 'https://fremd.example/rosen'),
      paired('getrennter Ursprung', 'http://garten.example/rosen'),
      paired('privater Parameter', a + '?name=Peter'),
      { ...paired('nur früher', a), clicks: 0, impressions: 0, position: null },
    ],
  })
  const [first, ...rest] = relatedIdeas(report, 'Rosen', domain)
  assert.deepEqual(rest, [])
  assert.equal(first?.phrase, 'was ist im März zu tun?')
  assert.deepEqual(first?.shared, { via: 'rosen pflegen', page: b, count: 2 })
  assert.equal(first?.query?.impressions, 80)
  assert.equal(first?.query?.previous, null)
  assert.equal(first?.volume, undefined)
  assert.deepEqual(relatedIdeas(report, '', domain), [])
  assert.deepEqual(relatedIdeas({ ...report, queryPages: [] }, 'Rosen', domain), [])
  assert.deepEqual(relatedIdeas(report, 'Rosen', 'fremd.example'), [])
  assert.deepEqual(relatedIdeas(report, 'Rosen', domain, 'http://garten.example'), [])
  const mixed = { ...report, groups: { query: [paired('rosen schneiden', a)] } }
  assert.equal(queryIdeas(mixed, 'Rosen', [], domain, t)[0]?.pages, undefined)
  assert.equal(queryIdeas(mixed, 'Rosen', [], domain, t, 'https://garten.example')[0]?.topic, '/rosen')
})
await test('opportunity evidence requires rank observations from the same source, scope, depth and snapshot', () => {
  const ideas = savedIdeas([keyword])
  const [lost] = ideas
  assert.ok(lost)
  assert.equal(reason(lost), 'krRankLost')
  for (const mismatch of [{ source: 'file' as const }, { observedAt: now }, { depth: 20 }]) {
    assert.equal(
      reason({ ...lost, keyword: { ...keyword, previous: { ...previous, ...mismatch } } }),
      undefined,
    )
  }
  const latest = { source: current.source, observedAt: now, depth: 10, ranks: [null, 2, 1] }
  const record = {
    id: keyword.id,
    phrase: keyword.phrase,
    version: 1,
    tracked: true,
    volume: null,
    prior: null,
    latest,
  }
  const comparison = Comparison.parse({
    workspaceId: randomUUID(),
    total: 1,
    domains: [domain, 'baum.example', 'rose.example'],
    rows: [record],
    suggestions: [],
  })
  const [gap] = compareIdeas(ideas, comparison, scope)
  assert.ok(gap)
  assert.deepEqual(gap.rival, { domain: 'rose.example', rank: 1 })
  assert.equal(reason(gap), 'krGap')
  for (const mismatch of [
    { source: 'file' as const },
    { observedAt: now - 1 },
    { depth: 20 },
    { ranks: [9, 2, 1] },
    { ranks: [null, null, null] },
  ]) {
    const report = { ...comparison, rows: [{ ...record, latest: { ...latest, ...mismatch } }] }
    assert.deepEqual(compareIdeas(ideas, report, scope), ideas)
  }
  assert.deepEqual(
    compareIdeas(ideas, { ...comparison, rows: [{ ...record, version: 2 }] }, scope),
    ideas,
  )
  assert.deepEqual(compareIdeas(ideas, comparison, { ...scope, market: 'DE' }), ideas)
  assert.deepEqual(compareIdeas(ideas, comparison, { ...scope, device: 'desktop' }), ideas)
  assert.deepEqual(compareIdeas(ideas, comparison, { ...scope, language: 'de' }), ideas)
})

await test('all four Alpenrad recommendations retain their exact measured examples and seeds without measurements stay blank', () => {
  assert.deepEqual(
    sampleSuggestions.map(([[phrase, volume, , , , rank]]) => [phrase, volume, rank]),
    [
      ['gravelbike test', 12100, 4],
      ['e-bike leasing arbeitnehmer', 8100, null],
      ['kinderfahrrad 20 zoll', 18100, 13],
      ['fahrrad inspektion kosten', 5400, 11],
    ],
  )
  for (const [[term, volume, , , , rank], note] of sampleSuggestions) {
    const row = sampleRows(term, false, t).find((r) => r.phrase === term)
    assert.ok(row)
    assert.equal(row.volume, volume)
    assert.equal(row.position, rank)
    assert.equal(reason(row), note)
  }
  for (const [term] of examples.slice(2)) {
    assert.deepEqual(sampleRows(term, false, t), [{ id: 'seed', phrase: term, source: 'sample' }])
  }
})
