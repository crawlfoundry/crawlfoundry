import { nextNight, expired, spaceNeeded, requireSpace } from '../../deploy/backup-files.ts'
import { backupTimeout } from '../../deploy/automatic-backup.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backupHealth, backupMessages } from '@crawlfoundry/contracts/session'

await test('only unresolved sales call for receipt review and both languages link the instructions', () => {
  for (const messages of Object.values(backupMessages)) {
    assert.match(messages.connect, /check-recovery.*https:\/\/.*connect\.md#/)
    assert.doesNotMatch(messages.connect_sent, /reconcile-connect|check-recovery/)
    assert.match(messages.too_large, /19.*https:\/\/.*installation\.md#/)
  }
})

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

await test('the backup deadline covers the combined databases at 5 MiB/s within 2 to 19 hours', () => {
  const hour = 3600000
  const perHour = 5 * 1048576 * 3600
  assert.equal(backupTimeout(1), 2 * hour)
  assert.equal(backupTimeout(3 * perHour), 3 * hour)
  assert.equal(backupTimeout(10 * perHour), 10 * hour)
  assert.equal(backupTimeout(19 * perHour), 19 * hour)
  assert.equal(backupTimeout(25 * perHour), 19 * hour)
})

await test('02:00 UTC rolls over at the boundary, seven days and four older weeks survive', async () => {
  const day = 86400000
  const at = Date.UTC(2026, 11, 27, 2)
  assert.equal(nextNight(at - 1), at)
  assert.equal(nextNight(at), at + day)
  const times = Array.from({ length: 60 }, (_, n) => at - n * day)
  const gone = expired([at - 1, ...times].reverse())
  assert.ok(gone.includes(at - 1))
  assert.deepEqual(
    times.filter((t) => !gone.includes(t)),
    [0, 1, 2, 3, 4, 5, 6, 7, 14, 21, 28].map((n) => at - n * day),
  )
  assert.deepEqual(expired([at]), [])
  const { archive, check } = spaceNeeded(1000000000, 5000)
  assert.equal(archive, 1000005000)
  assert.equal(check, 2000005000 + 512 * 1048576)
  assert.deepEqual(spaceNeeded(1000000000, 5000, 300000000), {
    archive: 300000000,
    check: 1300000000 + 512 * 1048576,
  })
  const gib = 1024 ** 3
  assert.equal(spaceNeeded(10 * gib, 0).check, 21 * gib)
  assert.equal(spaceNeeded(10 * gib, 0, gib, 2 * gib).check, 13 * gib)
  assert.equal(spaceNeeded(gib, 0, gib, gib / 4).check, 2.5 * gib)
  await assert.rejects(
    requireSpace([[import.meta.dirname, Number.MAX_SAFE_INTEGER]]),
    /Insufficient free space/,
  )
})
