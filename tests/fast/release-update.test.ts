import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { sourceDigest } from '../../deploy/hash.ts'
import { Release } from '../../deploy/manifest.ts'
import { updateEvidence } from '../../deploy/update-index.ts'
import { readUpdateSource } from '../../deploy/update-source.ts'
import { agentInput } from '../../tools/external-agent-package.ts'
import { verifiedPublication, writePublication } from '../../tools/release-notes.ts'
import { verifyPackage } from '../../tools/release-package.ts'
import { installationPackage, operatorPackage } from '../../tools/release-operator.ts'
import { prepareUpdate, verifyChannel, writeUpdate } from '../../tools/release-update.ts'
import { signedBundle, signedSuccessor } from './signed-bundle.ts'

function candidate(
  t: TestContext,
  notes: object = { automation: 'manual' },
  version = '1.0.10',
  setup?: (bundle: string) => void,
) {
  const keys = generateKeyPairSync('ed25519')
  const old = signedBundle(t, '1.0.9', '1.0.8', keys)
  const release = signedSuccessor(t, version, old.manifest.version, keys, notes, setup)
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

await test('an independently signed installation exports public proofs without a channel', (t) => {
  const { root, bundle, key, manifest } = candidate(t)
  const evidence = join(root, 'private')
  mkdirSync(evidence)
  for (const name of updateEvidence) writeFileSync(join(evidence, name), readFileSync(join(root, name)))
  writeFileSync(join(evidence, 'measurements.jsonl'), 'private')
  const target = join(root, 'installer')
  const { record } = verifiedPublication(evidence, key, bundle, Release.parse(manifest))
  const file = installationPackage(bundle, evidence, key, target, record)
  assert.ok(existsSync(file))
  assert.deepEqual(readdirSync(join(target, 'evidence')).sort(), [...updateEvidence].sort())
  assert.equal(sourceDigest(join(target, 'dist')), sourceDigest(bundle))
  assert.throws(() => installationPackage(bundle, evidence, key, target, record))
  assert.throws(
    () =>
      installationPackage(bundle, evidence, key, join(root, 'changed'), {
        ...record,
        commit: 'different',
      }),
    /changed/,
  )
  assert.throws(() => installationPackage(bundle, root, key, join(root, 'nested'), record), /outside/)
})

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
  const manual = join(root, 'manual')
  const archive = await operatorPackage(source, manual, key)
  assert.equal(archive, join(manual, 'crawlfoundry-1.0.10-operator.tar.gz'))
  const extract = join(root, 'extracted')
  mkdirSync(extract)
  execFileSync('tar', ['-xzf', archive, '-C', extract], { windowsHide: true })
  assert.deepEqual(readdirSync(extract).sort(), ['dist', 'evidence'])
  assert.equal(sourceDigest(join(extract, 'dist')), sourceDigest(bundle))
  assert.equal(sourceDigest(join(extract, 'evidence')), sourceDigest(result.evidence))
  await assert.rejects(operatorPackage(draft, join(root, 'rejected'), key))
  await assert.rejects(operatorPackage(source, manual, key))
  assert.equal(existsSync(join(input.predecessor.bundle, 'external-agent')), false)
  const agent = join(result.bundle, 'external-agent')
  assert.deepEqual(readdirSync(agent).sort(), ['Dockerfile', 'LICENSE', 'main.mjs'])
  for (const name of readdirSync(agent)) {
    const file = join(agent, name)
    const approved = readFileSync(join(bundle, 'external-agent', name))
    assert.deepEqual(readFileSync(file), approved)
    writeFileSync(file, 'changed')
    await assert.rejects(readUpdateSource(offline), /changed local release directory/)
    writeFileSync(file, approved)
  }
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
  // The mark of a package somebody built for their own computer (deploy/source-build.ts).
  const own = candidate(t)
  writeFileSync(join(own.bundle, 'source.json'), '{}')
  assert.throws(() => prepareUpdate(own.input), /Unexpected release entry/)
})

await test('updates require the exact place list and its credit even before signing', (t) => {
  for (const file of ['src/places.br', 'NOTICE']) {
    const { input } = candidate(t, undefined, undefined, (bundle) =>
      writeFileSync(join(bundle, 'images/app', file), 'changed before signing'),
    )
    assert.throws(() => prepareUpdate(input), /Unexpected packaged places/)
  }
})

await test('only the resolved Zod package may supply external client dependencies', () => {
  const zod = join(import.meta.dirname, '../../../shared/node_modules/zod')
  assert.equal(agentInput(join(zod, 'v4/index.js'), zod), true)
  assert.equal(agentInput(join(zod + '-other', 'v4/index.js'), zod), false)
  assert.equal(agentInput(join(zod, '../other/index.js'), zod), false)
  assert.equal(agentInput('node_modules/other/node_modules/zod/index.js', zod), false)
  assert.equal(agentInput('packages/contracts/src/agents.ts', zod), true)
  assert.equal(agentInput('packages/contracts/src/../../core/src/index.ts', zod), false)
})

await test('a signed release still needs the exact standalone client built from this checkout', (t) => {
  for (const name of ['Dockerfile', 'LICENSE', 'main.mjs']) {
    const { input } = candidate(t, undefined, undefined, (bundle) =>
      writeFileSync(join(bundle, 'external-agent', name), 'changed before signing'),
    )
    assert.throws(() => prepareUpdate(input), /external agent content/)
  }
  const outdated = candidate(t, undefined, undefined, (bundle) =>
    writeFileSync(join(bundle, 'docs/installation.md'), 'changed before signing'),
  )
  assert.throws(() => prepareUpdate(outdated.input), /Unexpected packaged guides/)
  const { input, key } = candidate(t)
  const agent = join(input.bundle, 'external-agent')
  const license = join(agent, 'LICENSE')
  unlinkSync(license)
  assert.throws(() => prepareUpdate(input), /Incomplete external agent/)
  linkSync(key, license)
  assert.throws(() => prepareUpdate(input), /external agent entry/)
  unlinkSync(license)
  mkdirSync(join(agent, 'extra'))
  assert.throws(() => prepareUpdate(input), /external agent entry/)
})

const empty = { features: [], fixes: [], security: [], breaking: [], steps: [] }
const manual = {
  automation: 'manual',
  downtimeMinutes: 0,
  de: { ...empty, fixes: ['Bericht <A> & <B>'] },
  en: { ...empty, fixes: ['Report A & B'] },
}

await test('the installation gate refuses empty signed notes before inspecting any image', (t) => {
  const pkg = signedBundle(t, '1.0.0', '0.0.0', undefined, { ...manual, de: empty, en: empty })
  const cwd = process.cwd()
  try {
    process.chdir(pkg.root)
    assert.throws(() => verifyPackage(pkg.root, pkg.key, () => assert.fail()), /release notes/)
  } finally {
    process.chdir(cwd)
  }
})

await test('even the first signed package needs real release notes before publication', (t) => {
  function prepare(notes: object | null) {
    const pkg = signedBundle(t, '1.0.0', '0.0.0', undefined, notes)
    const result = verifiedPublication(pkg.root, pkg.key, pkg.bundle, Release.parse(pkg.manifest))
    return { ...result, root: pkg.root }
  }
  for (const changes of [
    { de: empty },
    { en: empty },
    { de: { ...empty, steps: ['TODO'] } },
    { en: { ...empty, steps: ['...'] } },
    { published: 'YYYY-MM-DD' },
    { version: '1.0.1' },
    { published: '2999-01-01' },
    { downtimeMinutes: undefined },
  ])
    assert.throws(() => prepare({ ...manual, ...changes }), /release notes/)
  assert.throws(() => prepare(null), /release notes/)
  assert.throws(() => prepareUpdate(candidate(t, { ...manual, de: empty }).input), /release notes/)
  const output = prepare(manual)
  assert.equal(output.record.previousVersion, '0.0.0')
  assert.deepEqual(output.publication.advisories, [])
  const folder = join(output.root, 'plain')
  writePublication(folder, output.publication)
  const feed = readFileSync(join(folder, 'releases.atom'), 'utf8')
  assert.equal(feed.match(/<entry>/g)?.length, 1)
  assert.doesNotMatch(feed, /urn:crawlfoundry:notice:/)
})

await test('only verified, bilingual release text reaches the local publication and Atom feed', (t) => {
  const advisory = {
    id: 'TEST-ONLY-1',
    affectedFrom: '1.0.9',
    fixedIn: '1.0.10',
    published: '2026-04-25',
    urgency: 'high',
    de: 'Beispiel A & B',
    en: 'Sample </entry>',
  }
  function prepare(notices: object[]) {
    const pkg = signedBundle(t, '1.0.10', '1.0.9', undefined, manual, (bundle) => {
      writeFileSync(join(bundle, 'templates/security-notices.json'), JSON.stringify(notices))
    })
    const verify = () => verifiedPublication(pkg.root, pkg.key, pkg.bundle, Release.parse(pkg.manifest))
    return { ...pkg, verify }
  }
  for (const change of [
    { affectedFrom: '1.0.10' },
    { fixedIn: '1.0.11' },
    { published: '2026-04-26' },
    { urgency: 'maybe' },
    { en: 'TBD' },
    { de: undefined },
    { target: 'extra' },
  ])
    assert.throws(prepare([{ ...advisory, ...change }]).verify)
  assert.throws(prepare([advisory, advisory]).verify, /identifiers/)
  const pkg = prepare([advisory])
  const folder = join(pkg.root, 'publication')
  const { publication } = pkg.verify()
  writePublication(folder, publication)
  assert.deepEqual(readdirSync(folder).sort(), ['release.de.txt', 'release.en.txt', 'releases.atom'])
  assert.match(readFileSync(join(folder, 'release.de.txt'), 'utf8'), /Bericht <A> & <B>/)
  assert.match(
    readFileSync(join(folder, 'release.en.txt'), 'utf8'),
    /Affected from 1\.0\.9 up to but excluding 1\.0\.10/,
  )
  const feed = readFileSync(join(folder, 'releases.atom'), 'utf8')
  assert.match(feed, /Bericht &lt;A&gt; &amp; &lt;B&gt;/)
  assert.match(feed, /Sample &lt;\/entry&gt;/)
  assert.equal(feed.match(/<entry>/g)?.length, 2)
  assert.ok(!feed.includes(pkg.root) && !feed.includes(pkg.key))
  assert.throws(() => writePublication(folder, publication), { code: 'EEXIST' })
  writeFileSync(join(pkg.bundle, 'templates/security-notices.json'), '[]')
  assert.throws(pkg.verify, /identity mismatch/)
})

await test('manual stable releases require explicit downtime and all five lists in both languages', (t) => {
  const language = { features: [], fixes: [], security: [], breaking: ['API'], steps: ['Review'] }
  const manual = { automation: 'manual', downtimeMinutes: 0, en: language, de: language }
  assert.equal(prepareUpdate(candidate(t, manual).input).index.automation, 'manual')
  const missing = (notes: object) =>
    assert.throws(() => prepareUpdate(candidate(t, notes).input), /release notes/)
  missing({ ...manual, downtimeMinutes: undefined })
  for (const locale of ['de', 'en'])
    for (const list of Object.keys(language))
      missing({ ...manual, [locale]: { ...language, [list]: undefined } })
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
