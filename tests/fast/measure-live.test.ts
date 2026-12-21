import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { visibility } from '../../tools/measure-live-stats.ts'
import { expectedSample } from '../../tools/measure-sample.ts'

await test('load probes expect the findings of the unedited sample pages', async () => {
  const result = await sampleSource.run(
    randomUUID(),
    { mode: 'sample', pageLimit: 25 },
    new AbortController().signal,
    {
      workspaceId: WorkspaceId.parse(randomUUID()),
      organizationId: OrganizationId.parse(randomUUID()),
      domain: 'garten.example',
      origin: null,
      sampleTitle: null,
      sampleDescription: null,
      accessRevision: 'a'.repeat(64),
    },
  )
  assert.ok(result && 'metrics' in result)
  assert.deepEqual({ source: 'sample', ...result.metrics }, expectedSample)
})

const receipt = { before: 100, notified: 115 }
const published = { audit: 'a', revision: 3 }
const ready = (ms: number) => ({ ...published, at: receipt.before + ms })

await test('live latency brackets commit, includes ties and uses nearest-rank percentiles', () => {
  const values = Array.from({ length: 300 }, (_, i) => ready(i < 285 ? 1000 : 2100))
  values[0] = ready(8) // the monitor may receive NOTIFY after the client
  const result = visibility(receipt, published, values)
  assert.equal(result.under1s, 1 / 300)
  assert.equal(result.within1s, 285 / 300)
  assert.equal(result.p95Within2s, true)
  assert.equal(result.controllerUpperMs?.p95, 1000)
  assert.equal(result.controllerUpperMs?.p99, 2100)
  assert.equal(result.controllerLowerMs?.p95, 985)
  assert.equal(result.commitWindowMs, 15)
})

await test('missing views cannot silently improve the success rate or pass the target', () => {
  const result = visibility(receipt, published, [ready(5), undefined])
  assert.equal(result.within1s, 0.5)
  assert.equal(result.missed, 1)
  assert.equal(result.p95Within2s, false)
  assert.equal(visibility(receipt, published, [undefined]).controllerUpperMs, null)
  assert.equal(visibility(receipt, published, [ready(2000.001)]).p95Within2s, false)
})

await test('live checks reject mismatched audits, mixed revisions and invalid timestamps', () => {
  for (const changes of [{ audit: 'b' }, { revision: 4 }, { at: NaN }, { at: 99 }])
    assert.throws(() => visibility(receipt, published, [{ ...ready(2), ...changes }]))
  assert.throws(() => visibility(receipt, published, []))
  assert.throws(() => visibility({ ...receipt, notified: 90 }, published, [ready(1)]))
})
