import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { samples, type Cache } from '@crawlfoundry/worker/sample'

await test('an unavailable, modified or substituted Valkey entry cannot change a sample audit', async () => {
  let cacheValue: string | null = null
  let writes = 0
  let offline = false
  const cache: Cache = {
    get: () => (offline ? Promise.reject(new Error('offline')) : Promise.resolve(cacheValue)),
    put: (_key, value) => {
      writes++
      cacheValue = value
      return offline ? Promise.reject(new Error('offline')) : Promise.resolve()
    },
  }
  const worker = samples(cache)
  const target = {
    workspaceId: WorkspaceId.parse(randomUUID()),
    organizationId: OrganizationId.parse(randomUUID()),
    domain: 'studio.example',
    origin: null,
    sampleTitle: 'Original local title',
    sampleDescription: null,
    accessRevision: 'a'.repeat(64),
  }
  const audit = async (input: typeof target) => {
    const result = await worker.run(
      randomUUID(),
      { mode: 'sample', pageLimit: 25 },
      new AbortController().signal,
      input,
    )
    assert.ok(result && 'details' in result && result.details)
    assert.equal(result.charge, 0)
    return result.details.pages.find((p) => p.path === '/garten/')?.facts?.title
  }
  assert.equal(await audit(target), target.sampleTitle)
  assert.doesNotMatch(String(cacheValue), /Original|garten|studio/)
  assert.equal(await audit(target), target.sampleTitle)
  assert.equal(writes, 1)
  const other = { ...target, workspaceId: WorkspaceId.parse(randomUUID()), sampleTitle: 'Another page' }
  assert.equal(await audit(other), other.sampleTitle)
  assert.equal(writes, 2)
  cacheValue = (String(cacheValue)[0] === 'A' ? 'B' : 'A') + String(cacheValue).slice(1)
  assert.equal(await audit(other), other.sampleTitle)
  assert.equal(writes, 3)
  offline = true
  assert.equal(await audit(target), target.sampleTitle)
  assert.equal(writes, 4)
})
