import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { refreshDue } from '../../apps/web/src/source-measurement.ts'

await test('only an authorized local counter can wake its report with a first view', () => {
  const id = randomUUID()
  const now = 5_000_000
  const local = {
    id,
    target: id,
    provider: 'tracking' as const,
    restored: false,
    attemptedAt: null,
    receivedAt: now,
  }
  assert.ok(refreshDue(local, now))
  assert.ok(!refreshDue({ ...local, restored: true }, now))
  assert.ok(!refreshDue({ ...local, receivedAt: null }, now))
  assert.ok(!refreshDue({ ...local, target: 'connect' }, now))
  assert.ok(!refreshDue({ ...local, provider: 'umami' }, now))
  const attempted = { ...local, attemptedAt: now }
  assert.ok(!refreshDue(attempted, now + 299999))
  assert.ok(refreshDue({ ...attempted, receivedAt: now + 299000 }, now + 300000))
  assert.ok(!refreshDue({ ...attempted, provider: 'gsc' }, now + 3599999))
  assert.ok(refreshDue({ ...attempted, provider: 'gsc' }, now + 3600000))
})
