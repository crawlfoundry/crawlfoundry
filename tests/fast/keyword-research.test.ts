import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Detail } from '@crawlfoundry/contracts/keywords'
import { searchSnapshot } from '../../apps/web/src/source-measurement.ts'
import { SourceState } from '@crawlfoundry/contracts/sources'
import { batchReadings } from '../../apps/web/src/keyword-research-data.ts'

const raw = {
  id: randomUUID(),
  phrase: 'Rosen schneiden',
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
  source: 'manual',
  lists: ['Garten'],
  tracked: false,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  version: 1,
  topic: null,
  metrics: null,
  position: null,
  previous: null,
}

await test('batch checks keep the saved keyword but show only dated readings and the exact SERP in the selected window', () => {
  const now = Date.UTC(2026, 2, 31, 12)
  const observedAt = Date.UTC(2026, 2, 1)
  const detail = Detail.parse({
    workspaceId: randomUUID(),
    revision: 1,
    entry: {
      ...raw,
      tracked: true,
      metrics: {
        kind: 'metrics',
        source: 'file',
        costCents: 0,
        observedAt: Date.UTC(2026, 2, 25),
        value: { volume: 0, competition: null, cpc: null, intent: null, difficulty: null, trend: [] },
      },
      position: {
        organic: null,
        absolute: null,
        url: null,
        depth: 1,
        observedAt,
        source: 'manual',
      },
    },
    results: {
      kind: 'serp',
      source: 'manual',
      costCents: 0,
      observedAt,
      value: {
        depth: 1,
        results: [{ absolute: 1, organic: 1, url: 'https://garden.example/', title: null }],
      },
    },
    history: [],
    metricsHistory: [],
    costCents: 0,
  })
  const week = batchReadings(detail, '7', now)
  assert.equal(week.metrics?.value.volume, 0)
  assert.equal(week.position, null)
  assert.equal(week.evidence, null)
  assert.equal(week.entry, detail.entry)
  assert.equal(week.entry.tracked, true)
  const month = batchReadings(detail, undefined, now)
  assert.ok(month.position)
  assert.equal(month.position.organic, null)
  assert.equal(month.position.depth, 1)
  assert.equal(month.evidence, detail)
  assert.ok(detail.results)
  for (const mismatch of [
    { ...detail.results, source: 'file' as const, costCents: 0 as const },
    { ...detail.results, observedAt: observedAt - 1 },
    { ...detail.results, value: { ...detail.results.value, depth: 2 } },
    null,
  ]) {
    assert.equal(batchReadings({ ...detail, results: mismatch }, '30', now).evidence, null)
  }
  assert.equal(batchReadings(detail, '480', observedAt - 1).metrics, null)
  assert.equal(batchReadings(null, '30', now).entry, undefined)
})

await test('the list check reads only the own, current Google snapshot', () => {
  const workspaceId = WorkspaceId.parse(randomUUID())
  const values = { clicks: 0, impressions: 210, position: 4.7 }
  const current = { period: { from: '2026-03-01', to: '2026-03-28' }, values, days: [] }
  const group = [
    { ...values, name: 'Rosen PFLEGEN', previous: null },
    { ...values, name: 'Tulpen pflanzen', previous: null },
  ]
  const source = SourceState.parse({
    workspaceId,
    feature: 'googleSearch',
    canManage: true,
    providers: ['gsc'],
    install: null,
    source: {
      id: randomUUID(),
      provider: 'gsc',
      target: 'sc-domain:garden.example',
      label: 'garden.example',
      restored: false,
      createdAt: Date.now(),
      attemptedAt: null,
      fetchedAt: Date.now(),
      receivedAt: null,
      loading: false,
      failure: null,
      snapshot: { kind: 'search', current, previous: null, groups: { query: group }, partial: true },
    },
  })
  const snapshot = searchSnapshot(source, workspaceId)
  assert.ok(snapshot)
  assert.equal(searchSnapshot(source, WorkspaceId.parse(randomUUID())), undefined)
  assert.ok(source.source)
  const replacement = { ...source.source, createdAt: (source.source.fetchedAt ?? 0) + 1 }
  assert.equal(searchSnapshot({ ...source, source: replacement }, workspaceId), undefined)
  assert.equal(
    searchSnapshot({ ...source, source: { ...replacement, fetchedAt: null } }, workspaceId),
    undefined,
  )
  source.source.restored = true
  assert.equal(searchSnapshot(source, workspaceId), undefined)
})
