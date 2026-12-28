import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { survives } from '../../deploy/kept-path.ts'
import { published } from '../../tools/check-unpublished.ts'

const volume = '/var/lib/docker/volumes/'
const table = [
  '600 500 0:90 / / rw,relatime master:1 - overlay overlay rw,lowerdir=/a',
  '601 600 0:93 / /proc rw,nosuid - proc proc rw',
  '602 600 0:94 / /dev rw,nosuid - tmpfs tmpfs rw,size=65536k',
  '603 600 0:95 / /memory rw - tmpfs tmpfs rw',
  '604 600 8:1 /home/user/My\\040backups /backups rw,relatime - ext4 /dev/sda1 rw',
  '605 600 8:1 /home/user/x /with\\040space rw,relatime - ext4 /dev/sda1 rw',
  '606 600 8:1 ' + volume + 'crawlfoundry/_data ' + volume + 'crawlfoundry/_data rw - ext4 /dev/sda1 rw',
  '607 600 8:1 ' + volume + 'a'.repeat(64) + '/_data /unnamed rw - ext4 /dev/sda1 rw',
  '608 604 0:96 / /backups/cache rw - tmpfs tmpfs rw',
  '',
].join('\n')

await test('only a mounted host directory or a named volume outlives the installer container', () => {
  for (const path of [
    '/backups',
    '/backups/new/folder',
    '/with space/a',
    volume + 'crawlfoundry/_data/instance',
  ])
    assert.equal(survives(path, table), true, path)
  for (const path of [
    '/',
    '/tmp',
    '/backups-2',
    '/proc/a',
    '/dev/shm',
    '/memory',
    '/unnamed/a',
    '/backups/cache/a',
  ])
    assert.equal(survives(path, table), false, path)
  assert.equal(survives('/backups', ''), false)
})

await test('publishing continues only after a definite answer that the version does not exist', () => {
  const ref = 'ghcr.io/crawlfoundry/crawlfoundry:0.0.2'
  assert.equal(published(ref, { status: 0, stderr: '' }), true)
  assert.equal(published(ref, { status: 1, stderr: 'ERROR: ' + ref + ': not found\n' }), false)
  for (const stderr of [
    '',
    'ERROR: failed to authorize: failed to fetch anonymous token: 403 Forbidden',
    'ERROR: failed to do request: Head "https://ghcr.io/v2/": dial tcp: lookup ghcr.io: no such host',
    'ERROR: ghcr.io/crawlfoundry/other:0.0.2: not found',
    'ERROR: docker-credential-helper: not found',
  ])
    assert.throws(() => published(ref, { status: 1, stderr }), /Could not check/)
  assert.throws(() => published(ref, { status: null, stderr: '' }), /Could not check/)
})

await test('the image workflow signs in and prepares the scanner before building', () => {
  const workflow = readFileSync('.github/workflows/images.yml', 'utf8')
  const at = [
    'docker/login-action@',
    'tools/check-unpublished.ts',
    'gitleaks/gitleaks/releases/download/',
    'sha256sum --check',
    'tar -xzf "$RUNNER_TEMP/scan.tgz" -C "$RUNNER_TEMP" gitleaks',
    'export PATH="$RUNNER_TEMP:$PATH"',
    'node tools/inspect-source.mjs',
    'corepack pnpm package',
    'tools/release-images.mjs',
  ].map((part) => workflow.indexOf(part))
  assert.ok(at.every((n) => n > 0))
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
  )
})
