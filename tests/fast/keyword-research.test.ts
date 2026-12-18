import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { searchSnapshot } from '../../apps/web/src/source-measurement.ts'
import { SourceState } from '@crawlfoundry/contracts/sources'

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
