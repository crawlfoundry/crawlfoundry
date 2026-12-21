import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import { keywordChecks, linkChecks, publishExport } from '../../apps/web/src/market-export-data.ts'

const id = '20000000-0000-4000-8000-000000000001'
const record = { id, version: 3 }
const active = () => true
const permitted = () => Promise.resolve(true)

await test('local link imports and library copies export immediately without a paid-data request', async () => {
  for (const delivery of [undefined, 'library'] as const) {
    const checks = linkChecks({ ...record, body: { kind: 'marketLinks', delivery } })
    let writes = 0
    const done = publishExport(
      {
        checks,
        write: () => {
          writes++
        },
      },
      active,
      () => assert.fail('local data'),
    )
    assert.equal(writes, 1)
    assert.equal(await done, true)
  }
})

await test('paid link comparisons use both revisions and stop on one denial', async () => {
  const body = { kind: 'marketLinks', delivery: 'purchase' } as const
  const prior = '20000000-0000-4000-8000-000000000002'
  const checks = [...linkChecks({ ...record, body }), ...linkChecks({ id: prior, version: 1, body })]
  assert.deepEqual(checks, [
    { kind: 'links', id, revision: 3 },
    { kind: 'links', id: prior, revision: 1 },
  ])
  assert.equal(
    await publishExport({ checks, write: () => assert.fail('denied prior') }, active, (request) =>
      Promise.resolve(request.kind === 'links' && request.id === id),
    ),
    false,
  )
})

await test('free keyword imports pass the provenance check, mixed batches cannot leak partial exports', async () => {
  const ids = Array.from(
    { length: 5001 },
    (_, n) => '20000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  )
  const checks = keywordChecks(ids).map((q) => MarketExport.parse(q))
  assert.equal(checks.length, 2)
  assert.deepEqual(
    checks.flatMap((q) => (q.kind === 'keywords' ? q.ids : [])),
    ids,
  )
  let writes = 0
  const plan = {
    checks,
    write: () => {
      writes++
    },
  }
  assert.equal(
    await publishExport(plan, active, (request) =>
      Promise.resolve(request.kind === 'keywords' && request.ids?.length === 5000),
    ),
    false,
  )
  assert.equal(writes, 0)
  assert.equal(await publishExport(plan, active, permitted), true)
  assert.equal(writes, 1)
})

await test('report print, discovery and backlink exports require a fresh decision for each action', async () => {
  for (const request of [
    { kind: 'report', id, revision: 3 },
    { kind: 'area', id, revision: 3 },
    { kind: 'discovery', run: id, keys: ['example'] },
    { kind: 'backlinks', table: 'merged', domain: 'shop.example', date: '2026-03-19' },
  ]) {
    let writes = 0
    const plan = {
      checks: [MarketExport.parse(request)],
      write: () => {
        writes++
      },
    }
    assert.equal(await publishExport(plan, active, permitted), true)
    assert.equal(await publishExport(plan, active, () => Promise.resolve(false)), false)
    await assert.rejects(
      publishExport(plan, active, () => Promise.reject(new Error('unavailable'))),
      /unavailable/,
    )
    let current = true
    const reply = Promise.withResolvers<boolean>()
    const pending = publishExport(
      plan,
      () => current,
      () => reply.promise,
    )
    current = false
    reply.resolve(true)
    assert.equal(await pending, false)
    assert.equal(writes, 1)
  }
})
