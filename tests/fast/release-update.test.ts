import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, linkSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { sourceDigest } from '../../deploy/hash.ts'
import { updateEvidence } from '../../deploy/update-index.ts'
import { readUpdateSource } from '../../deploy/update-source.ts'
import { prepareUpdate, verifyChannel, writeUpdate } from '../../tools/release-update.ts'
import { signedBundle } from './signed-bundle.ts'

function candidate(t: TestContext, notes: object = { automation: 'manual' }, version = '1.0.10') {
  const keys = generateKeyPairSync('ed25519')
  const old = signedBundle(t, '1.0.9', '1.0.8', keys)
  const release = signedBundle(t, version, old.manifest.version, keys, notes)
  const input = {
    publicKey: release.key,
    evidence: release.root,
    bundle: release.bundle,
    predecessor: { bundle: old.bundle, evidence: old.root },
    sequence: 17,
    expiresAt: Date.now() + 3600000,
  }
  return { ...release, input, keys, source: join(release.root, 'stable') }
}

await test('two offline passes hand exactly the approved release to the installed reader', async (t) => {
  const { root, home, key, bundle, input, keys, source } = candidate(t)
  const draft = join(root, 'unsigned')
  const proof = join(root, 'stable.sig')
  const cli = join(import.meta.dirname, '../../tools/release-update.ts')
  const metadata = [String(input.sequence), String(input.expiresAt)]
  const options = {
    cwd: root,
    env: {
      CF_RELEASE_PUBLIC_KEY: key,
      CF_RELEASE_EVIDENCE: root,
      CF_PREDECESSOR_DIST: input.predecessor.bundle,
      CF_PREDECESSOR_EVIDENCE: input.predecessor.evidence,
    },
    windowsHide: true,
  }
  writeFileSync(join(root, 'measurements.jsonl'), 'private measurements')
  execFileSync(process.execPath, [cli, 'prepare', draft, ...metadata], options)
  assert.equal(existsSync(join(draft, 'stable.sig')), false)
  const bytes = readFileSync(join(draft, 'stable.json'))
  const signature = sign(null, bytes, keys.privateKey)
  writeFileSync(proof, signature)
  execFileSync(process.execPath, [cli, 'verify', source, ...metadata, proof], options)
  const offline = { home, source, publicKey: key, offline: true }
  const result = await readUpdateSource(offline)
  assert.deepEqual(verifyChannel(source, input, true), { index: result.index, previous: '1.0.9' })
  assert.throws(() => verifyChannel(draft, input))
  assert.throws(() => verifyChannel(source, { ...input, bundle: input.predecessor.bundle }))
  const name = result.index.archive.name
  assert.deepEqual(readdirSync(source).sort(), [name, 'stable.json', 'stable.sig'])
  assert.deepEqual(readFileSync(join(source, 'stable.json')), bytes)
  assert.deepEqual(readFileSync(join(source, 'stable.sig')), signature)
  assert.deepEqual(readFileSync(join(source, name)), readFileSync(join(draft, name)))
  assert.equal(result.index.sequence, input.sequence)
  assert.equal(result.index.automation, 'manual')
  assert.equal(sourceDigest(result.bundle), sourceDigest(bundle))
  assert.deepEqual(readdirSync(result.evidence).sort(), [...updateEvidence].sort())
  for (const file of updateEvidence)
    assert.deepEqual(readFileSync(join(result.evidence, file)), readFileSync(join(root, file)))
  writeFileSync(join(source, name), 'changed')
  assert.throws(() => verifyChannel(source, input), /differs/)
  await assert.rejects(readUpdateSource(offline))
})

await test('a signature is valid only for the exact sequence, expiry, contents and key', (t) => {
  const { input, source, keys } = candidate(t)
  const { bytes } = prepareUpdate(input)
  const proof = sign(null, bytes, keys.privateKey)
  for (const changed of [{ sequence: 18 }, { expiresAt: input.expiresAt + 1 }])
    assert.throws(() => writeUpdate(source, { ...input, ...changed }, proof), /signature/)
  for (const bad of [
    sign(null, bytes, generateKeyPairSync('ed25519').privateKey),
    sign(null, bytes.subarray(0, -1), keys.privateKey),
    Buffer.alloc(0),
  ])
    assert.throws(() => writeUpdate(source, input, bad), /signature/)
  assert.equal(existsSync(source), false)
  for (const bundle of [input.bundle, input.predecessor.bundle])
    assert.throws(() => writeUpdate(join(bundle, 'output'), input, proof), /outside/)
  assert.throws(() => prepareUpdate({ ...input, publicKey: join(input.bundle, 'cf.mjs') }), /outside/)
  assert.throws(
    () => prepareUpdate({ ...input, publicKey: join(input.evidence, 'app.sig') }),
    /public key/,
  )
  writeUpdate(source, input, proof)
  assert.throws(() => writeUpdate(source, input, proof), { code: 'EEXIST' })
  assert.throws(() => prepareUpdate({ ...input, expiresAt: Date.now() }), /expired/)
  assert.throws(() => prepareUpdate({ ...input, sequence: 0 }))
})

await test('reject altered images, linked files and unexpected distribution entries before packaging', (t) => {
  const altered = candidate(t)
  writeFileSync(join(altered.root, 'worker.sig'), Buffer.alloc(64))
  assert.throws(() => prepareUpdate(altered.input), /image attestation/)
  const linked = candidate(t)
  linkSync(linked.key, join(linked.bundle, 'templates', 'unrelated'))
  assert.throws(() => prepareUpdate(linked.input), /regular release file/)
  const redirected = candidate(t)
  symlinkSync(redirected.home, join(redirected.bundle, 'templates', 'link'), 'junction')
  assert.throws(() => prepareUpdate(redirected.input), /regular release file/)
  const extra = candidate(t)
  writeFileSync(join(extra.bundle, 'unrelated'), 'private')
  assert.throws(() => prepareUpdate(extra.input), /Unexpected release entry/)
})

await test('stable notes must match the signed release and authorize the stated automation', (t) => {
  const fix = { features: [], steps: [], breaking: [], fixes: ['Fix'], security: [] }
  const patch = { automation: 'patch', downtimeMinutes: 2, en: fix, de: fix }
  const automatic = candidate(t, patch)
  writeUpdate(
    automatic.source,
    automatic.input,
    sign(null, prepareUpdate(automatic.input).bytes, automatic.keys.privateKey),
  )
  assert.throws(() => verifyChannel(automatic.source, automatic.input, true), /proxy lab/)
  assert.equal(verifyChannel(automatic.source, automatic.input).index.automation, 'patch')
  const feature = { ...fix, features: ['Report'] }
  const next = { ...patch, automation: 'feature', en: feature, de: feature }
  assert.equal(prepareUpdate(candidate(t, patch).input).index.automation, 'patch')
  assert.equal(prepareUpdate(candidate(t, next, '1.1.0').input).index.automation, 'feature')
  for (const notes of [
    {},
    { ...patch, version: '1.0.11' },
    { ...patch, published: '2999-01-01' },
    next,
    { ...patch, de: { ...fix, steps: ['Manuell prüfen'] } },
    { ...patch, en: { ...fix, breaking: ['Incompatible'] } },
  ]) {
    const { input } = candidate(t, notes)
    assert.throws(() => prepareUpdate(input))
  }
  const changed = candidate(t, patch)
  // Both records can be correctly signed and still require an operator to change PostgreSQL.
  const previous = changed.input.predecessor.evidence
  const record = join(previous, 'release.json')
  const revised = Buffer.from(readFileSync(record, 'utf8').replace('/postgres@', '/new-postgres@'))
  writeFileSync(record, revised)
  writeFileSync(join(previous, 'release.sig'), sign(null, revised, changed.keys.privateKey))
  assert.throws(() => prepareUpdate(changed.input), /PostgreSQL image/)
  writeFileSync(join(changed.input.predecessor.bundle, 'cf.mjs'), 'changed')
  assert.throws(() => prepareUpdate(changed.input), /identity mismatch/)
})
