import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { checkTarget, signedTarget } from '../../deploy/attestation.ts'
import { verifyMigrations } from '../../tools/release-package.ts'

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

import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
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
