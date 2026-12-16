import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backupHealth } from '@crawlfoundry/contracts/session'

await test('operator backup health uses the latest archive and the same 24-hour boundary as status', () => {
  const now = 1760000000000
  const backupAt = now - 86_400_000
  const verifiedAt = backupAt + 1
  const health = (at: number | null, verified: number | null, failed: number | null = null) =>
    backupHealth({ backupAt: at, verifiedAt: verified, failedAt: failed }, now)
  assert.deepEqual(health(null, null), { status: 'missing', ageHours: null })
  assert.equal(health(null, null, now).status, 'failed')
  assert.equal(health(backupAt, verifiedAt, verifiedAt + 1).status, 'failed')
  assert.equal(health(backupAt, backupAt - 1).status, 'unverified')
  assert.equal(health(backupAt, null).status, 'unverified')
  assert.equal(health(backupAt - 1, verifiedAt).status, 'older_than_a_day')
  assert.deepEqual(health(backupAt, verifiedAt, verifiedAt), { status: 'verified', ageHours: 24 })
  assert.deepEqual(health(now + 1, now + 1), { status: 'verified', ageHours: 0 })
})
