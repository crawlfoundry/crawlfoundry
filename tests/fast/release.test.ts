import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { checkTarget, signedTarget } from '../../deploy/attestation.ts'
import { verifyMigrations } from '../../tools/release-package.ts'
import { z } from 'zod'
import { fixtureImage, playwright } from '../release/fixture-images.ts'
import { readerProtocol } from '../release/nginx.ts'
import { pinnedReference } from '../../deploy/manifest.ts'

await test('classic and containerd image IDs must belong to the same pinned platform manifest', () => {
  const pin = { image: 'node:24', manifest: 'sha256:' + '1'.repeat(64), id: 'sha256:' + '2'.repeat(64) }
  const ref = pin.image + '@' + pin.manifest
  for (const id of [pin.id, pin.manifest]) {
    assert.ok(pinnedReference(pin, ref, id))
    assert.equal(pinnedReference(pin, pin.image, id), false)
    assert.equal(pinnedReference(pin, pin.image + '@' + pin.id, id), false)
  }
  assert.equal(pinnedReference(pin, ref, undefined), false)
  assert.equal(pinnedReference(pin, ref, 'sha256:' + '3'.repeat(64)), false)
  assert.equal(pinnedReference(undefined, ref, pin.id), false)
})

await test('native client evidence requires one observed MCP protocol', () => {
  for (const version of ['2025-11-25', '2026-07-28']) {
    assert.equal(readerProtocol(version + '\n' + version + '\n'), version)
  }
  for (const invalid of ['', '0', 'unknown', '2025-11-25\n2026-07-28', '2026-07-28\nunknown']) {
    assert.throws(() => readerProtocol(invalid))
  }
})

await test('release fixtures accept only the two pinned Linux image representations', () => {
  const { id, image, manifest } = playwright
  const ref = image + '@' + manifest
  const classic = (name: string) => (name === id ? id + ' linux/amd64' : undefined)
  assert.equal(fixtureImage(playwright, classic), id)
  for (const expected of [id, manifest])
    assert.equal(
      fixtureImage(playwright, (name) => {
        assert.equal(name, ref)
        return expected + ' linux/amd64'
      }),
      ref,
    )
  for (const wrong of [undefined, id + ' linux/arm64', 'sha256:' + 'f'.repeat(64) + ' linux/amd64'])
    assert.throws(() => fixtureImage(playwright, () => wrong), /Preload/)
  assert.throws(() => fixtureImage(undefined, classic), /Missing fixture/)
  const pkg = z
    .object({ devDependencies: z.object({ playwright: z.string() }) })
    .parse(JSON.parse(readFileSync('package.json', 'utf8')))
  assert.equal(image, 'mcr.microsoft.com/playwright:v' + pkg.devDependencies.playwright + '-noble')
  assert.ok(readFileSync('docs/release.md', 'utf8').includes(ref))
})

await test('an image attestation cannot be replayed for another service, build context or bundle', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const target = {
    commit: 'a'.repeat(40),
    version: '0.0.2',
    schema: 14,
    bundle: 'b'.repeat(64),
    service: 'app',
    source: 'c'.repeat(64),
    ref: 'example.test/app@sha256:' + '1'.repeat(64),
  } as const
  const proof = sign(null, signedTarget(target), privateKey)
  checkTarget(target, target.source, proof, publicKey)
  for (const item of [
    { service: 'worker' },
    { version: '0.0.3' },
    { schema: 15 },
    { commit: 'f'.repeat(40) },
    { source: 'e'.repeat(64) },
    { ref: target.ref + '0' },
    { bundle: '0'.repeat(64) },
  ] as const) {
    const changed = { ...target, ...item }
    assert.throws(() => checkTarget(changed, changed.source, proof, publicKey))
  }
  assert.throws(() => checkTarget(target, undefined, proof, publicKey))
  assert.throws(() =>
    checkTarget(target, target.source, proof, generateKeyPairSync('ed25519').publicKey),
  )
})

import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync, copyFileSync } from 'node:fs'
import { compactFile, compactLevel } from '../../packages/database/src/compact.ts'
import { files } from '../../packages/database/src/history.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sourceDigest } from '../../deploy/hash.ts'
import { createHash } from 'node:crypto'

function withTree(run: (a: string, b: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'cf-package-'))
  try {
    const a = join(dir, 'a'),
      b = join(dir, 'b')
    mkdirSync(a)
    mkdirSync(b)
    run(a, b)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

await test('file boundaries are included in build context hashes', () =>
  withTree((a, b) => {
    writeFileSync(join(a, 'a'), 'x')
    writeFileSync(join(a, 'b'), 'y')
    writeFileSync(join(b, 'a'), 'xb\0y')
    assert.notEqual(sourceDigest(a), sourceDigest(b))
  }))

await test('migration order, contents and package must match the checkout', () =>
  withTree((a, b) => {
    const history = ['a.sql', 'b.sql']
    const changes = history.map((name) => ({
      name,
      digest: createHash('sha256')
        .update(name + '\n')
        .digest('hex'),
    }))
    for (const name of history) {
      writeFileSync(join(a, name), name + '\r\n')
      writeFileSync(join(b, name), name + '\n')
    }
    verifyMigrations(changes, history, a, b)
    assert.throws(() => verifyMigrations(changes, history.toReversed(), a, b))
    writeFileSync(join(b, 'a.sql'), 'outdated')
    assert.throws(() => verifyMigrations(changes, history, a, b))
    writeFileSync(join(a, 'a.sql'), 'outdated')
    assert.throws(() => verifyMigrations(changes, history, a, b))
  }))

await test('release verification requires the authenticated installation schema and rejects extra files', () =>
  withTree((_, embedded) => {
    const checkout = join(import.meta.dirname, '../../packages/database/migrations')
    const history = files.slice(0, compactLevel)
    const changes = history.map((name) => {
      copyFileSync(join(checkout, name), join(embedded, name))
      const source = readFileSync(join(checkout, name), 'utf8').replaceAll('\r\n', '\n')
      return { name, digest: createHash('sha256').update(source).digest('hex') }
    })
    const verify = () => verifyMigrations(changes, history, checkout, embedded)
    assert.throws(verify)
    mkdirSync(join(embedded, 'compact'))
    const dest = join(embedded, compactFile)
    writeFileSync(dest, 'SELECT 1;')
    assert.throws(verify)
    copyFileSync(join(checkout, compactFile), dest)
    verify()
    writeFileSync(join(embedded, 'compact', 'unexpected.sql'), 'SELECT 1;')
    assert.throws(verify)
  }))
