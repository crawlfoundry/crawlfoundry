import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { crawlTemplate } from '../../deploy/crawl-template.ts'
import {
  checkUpdate,
  sameServices,
  serviceFileMatches,
  upgradeServices,
} from '../../deploy/check-update.ts'
import { beginCapture, endCapture, requireWalIdle } from '../../deploy/wal-session.ts'
import { sourceDigest } from '../../deploy/hash.ts'
import { packagePredecessors } from '../../tools/release-package.ts'
import { signedBundle } from './signed-bundle.ts'

await test('only shipped service definitions can gain the new settings', () => {
  const compose = readFileSync('deploy/templates/compose.yaml', 'utf8').replaceAll('\r\n', '\n')
  const state = '      CF_JAVASCRIPT_STATE: ${CF_JAVASCRIPT_STATE:-missing}\n'
  assert.match(compose, /^ {2}browser:\n(?: {4}.*\n)*? {4}mem_limit: 512m$/m)
  const beforeComputer = compose.replace(/^ +CF_COMPUTER_.*\n/gm, '')
  assert.ok(compose.includes('CF_COMPUTER_PACKAGE: ${CF_COMPUTER_PACKAGE:-}'))
  assert.ok(compose.includes('CF_COMPUTER_SUBSCRIPTION: ${CF_COMPUTER_SUBSCRIPTION:-1}'))
  const beforeMemory = beforeComputer.replace('    mem_limit: 512m', '    mem_limit: 256m')
  const beforeState = beforeMemory.replace(state, '')
  const renderer = readFileSync('deploy/templates/renderer.yaml', 'utf8')
  const nginx = readFileSync('deploy/templates/nginx.yaml', 'utf8').replaceAll('\r\n', '\n')
  const beforeGoogle = nginx.replace("    environment:\n      CF_GOOGLE_EGRESS: '1'\n", '')
  const previous = renderer.replace(
    '    restart: unless-stopped',
    "    # The controller checks each start and stops after three failures.\n    restart: 'no'",
  )
  for (const [file, current, old] of [
    ['compose.yaml', compose, beforeComputer],
    ['compose.yaml', compose, beforeState],
    ['compose.yaml', compose, beforeMemory],
    ['renderer.yaml', renderer, previous],
    ['nginx.yaml', nginx, beforeGoogle],
  ] as const) {
    assert.notEqual(current, old)
    assert.equal(serviceFileMatches(file, old, current), true)
    assert.equal(serviceFileMatches(file, old + ' ', current), false)
    assert.equal(serviceFileMatches(file, old, current + ' '), false)
  }
  // Changed volume settings make Compose offer to recreate the volume and lose its data.
  assert.match(compose, /^volumes:\n(?: {2}[a-z-]+:\n)+$/m)
})

await test('a shipped suggestions file gains free research on update, even after disabling it', (t) => {
  const { home, bundle } = signedBundle(t)
  const templates = join(bundle, 'templates')
  const name = 'suggestions.yaml'
  const file = join(home, name)
  const current = readFileSync(join('deploy/templates', name), 'utf8').replaceAll('\r\n', '\n')
  const previous = current.replace('      CF_FREE_RESEARCH: ${CF_FREE_RESEARCH:-0}\n', '')
  assert.notEqual(current, previous)
  const off = { home, mode: 'caddy' } as const
  const on = {
    ...off,
    providers: { id: randomUUID(), external: false, google: false, suggestions: true },
  }
  writeFileSync(join(templates, name), current)
  assert.equal(serviceFileMatches(name, previous, current + ' '), false)
  writeFileSync(file, previous + ' ')
  assert.throws(() => upgradeServices(on, templates), /changed service definitions/)
  upgradeServices(off, templates)
  assert.equal(readFileSync(file, 'utf8'), previous + ' ')
  for (const config of [off, on]) {
    writeFileSync(file, previous)
    upgradeServices(config, templates)
    assert.equal(readFileSync(file, 'utf8'), current)
  }
})

await test('updates ignore disabled crawl templates and upgrade only the exact active predecessor', (t) => {
  const { home, bundle } = signedBundle(t)
  const templates = join(bundle, 'templates')
  const name = 'site-crawl.yaml'
  const path = join(home, name)
  const current = readFileSync(join('deploy/templates', name), 'utf8')
  const previous = current.replace('${CF_CRAWL_CONTACT:-}', '${CF_CRAWL_CONTACT:?}')
  assert.notEqual(current, previous)
  assert.equal(
    createHash('sha256').update(previous).digest('hex'),
    '0504818c8bc22be2adb0f2689f23135ec9fc9d2543997a747f34a2540649ab2c',
  )
  writeFileSync(join(templates, name), current)
  const disabled = { home, mode: 'caddy' } as const
  const enabled = { ...disabled, siteCrawl: { contact: 'crawl@site.example' } }
  assert.equal(sameServices(disabled, templates), true)
  assert.equal(sameServices(enabled, templates), false)
  writeFileSync(path, previous)
  assert.equal(sameServices(disabled, templates), true)
  assert.equal(sameServices(enabled, templates), true)
  assert.equal(readFileSync(path, 'utf8'), previous)
  assert.equal(crawlTemplate(disabled, templates, 'upgrade'), true)
  assert.equal(readFileSync(path, 'utf8'), previous)
  assert.equal(crawlTemplate(enabled, templates, 'upgrade'), true)
  assert.equal(readFileSync(path, 'utf8'), current)
  assert.equal(sameServices(enabled, templates), true)
  for (const edited of [previous + ' ', current + ' ']) {
    writeFileSync(path, edited)
    assert.equal(sameServices(disabled, templates), true)
    assert.equal(crawlTemplate(disabled, templates, 'upgrade'), true)
    assert.equal(readFileSync(path, 'utf8'), edited)
    assert.equal(sameServices(enabled, templates), false)
    assert.equal(crawlTemplate(enabled, templates, 'upgrade'), false)
    assert.equal(readFileSync(path, 'utf8'), edited)
  }
})

await test('packaging derives one predecessor from an older signed bundle and preserves its migrations', (t) => {
  const { root, home, key, bundle, file, manifest } = signedBundle(t)
  const env = {
    CF_PREDECESSOR_DIST: bundle,
    CF_PREDECESSOR_EVIDENCE: root,
    CF_RELEASE_PUBLIC_KEY: key,
  }
  const history = [...manifest.migrations, { name: 'two.sql', digest: 'b'.repeat(64) }]
  const next = '1.0.11'
  const expected = [
    { version: manifest.version, schema: manifest.schema, fixture: false, webCompatible: true },
  ]
  assert.deepEqual(packagePredecessors(next, history, home, env), expected)
  assert.deepEqual(packagePredecessors(next, manifest.migrations, home, env), expected)
  assert.deepEqual(packagePredecessors(next, history, home, {}), [])
  assert.deepEqual(packagePredecessors(next, history, home, { CF_ISOLATED_INSTALL_TEST: 'yes' }), [
    { version: '0.0.0', schema: 1, fixture: true, webCompatible: true },
  ])
  assert.throws(() => packagePredecessors(next, history, home, { CF_PREDECESSOR_DIST: bundle }))
  assert.throws(() => packagePredecessors(next, history, bundle, env))
  for (const version of [manifest.version, '1.0.9'])
    assert.throws(() => packagePredecessors(version, history, home, env))
  for (const changes of [[], history.toReversed(), [{ name: 'one.sql', digest: 'd'.repeat(64) }]])
    assert.throws(() => packagePredecessors(next, changes, home, env))
  writeFileSync(file, '{}')
  assert.throws(() => packagePredecessors(next, history, home, env))
})

await test('preview checks local evidence, publishes only signed notes and never changes the installation', (t) => {
  const { root, home, key, bundle, file, notes, manifest, previousVersion, postgres } = signedBundle(t)
  const { version, schema } = manifest
  const installed = {
    home,
    version: previousVersion,
    mode: 'caddy',
    images: { CF_POSTGRES_IMAGE: postgres },
  } as const
  const db = {
    schema,
    installed: true,
    paused: false,
    pending: 0,
    reserved: '0',
    backupAt: null,
    verifiedAt: null,
    failedAt: null,
    secret: 'private',
  }
  const before = sourceDigest(home)
  const preview = (state: Record<string, unknown>) =>
    checkUpdate(installed, bundle, root, key, () => state)
  const report = preview(db)
  assert.equal(report.compatibility, 'compatible')
  assert.deepEqual(report.notes, notes)
  assert.equal(report.notesStatus, 'unknown')
  assert.equal(report.automation, 'manual')
  const absent = signedBundle(t, version, previousVersion, undefined, null)
  const legacy = checkUpdate(installed, absent.bundle, absent.root, absent.key, () => db)
  assert.equal(legacy.compatibility, 'compatible')
  assert.equal(legacy.notes, null)
  assert.equal(legacy.notesStatus, 'unknown')
  assert.equal(legacy.automation, 'manual')
  assert.equal(report.backup, 'missing')
  assert.ok(!JSON.stringify(report).includes('private'))
  for (const change of [{ pending: 1 }, { paused: true }, { reserved: '1' }, { schema: 2 }])
    assert.equal(preview({ ...db, ...change }).compatibility, 'blocked')
  assert.equal(preview({}).compatibility, 'unknown')
  assert.equal(
    checkUpdate(installed, bundle, root, key, () => {
      throw new Error('offline')
    }).compatibility,
    'unknown',
  )
  assert.equal(checkUpdate(installed, bundle, undefined, key, () => db).compatibility, 'unknown')
  // The manifest lists both versions, but the signed upgrade evidence covers only one.
  assert.equal(
    checkUpdate({ ...installed, version: '1.0.8' }, bundle, root, key, () => db).compatibility,
    'blocked',
  )
  assert.equal(
    checkUpdate({ ...installed, version }, bundle, root, key, () => db).compatibility,
    'blocked',
  )
  writeFileSync(file, JSON.stringify({ ...notes, en: { features: ['untrusted'], steps: [] } }))
  const tampered = preview(db)
  assert.equal(tampered.compatibility, 'blocked')
  assert.equal(tampered.notes, undefined)
  assert.equal(sourceDigest(home), before)
})

await test('only matching signed offers qualify for the selected policy', (t) => {
  const keys = generateKeyPairSync('ed25519')
  const old = signedBundle(t, '1.0.9', '1.0.8', keys)
  const images = Object.fromEntries(
    ['app', 'worker', 'browser', 'valkey', 'proxy'].map((name) => [
      'CF_' + (name === 'proxy' ? 'CADDY' : name.toUpperCase()) + '_IMAGE',
      old.postgres.replace('/postgres@', '/' + name + '@'),
    ]),
  )
  const installed = {
    home: old.home,
    version: '1.0.9',
    mode: 'caddy',
    images: { ...images, CF_POSTGRES_IMAGE: old.postgres },
  } as const
  const now = String(Date.now())
  const db = {
    installed: true,
    paused: false,
    pending: 0,
    reserved: '0',
    schema: 1,
    backupAt: now,
    verifiedAt: now,
    failedAt: null,
  }
  const env = { CF_PREDECESSOR_DIST: old.bundle, CF_PREDECESSOR_EVIDENCE: old.root }
  const notes = { features: [], steps: [], breaking: [], fixes: ['Fix'], security: [] }
  const offer = (version: string, automation: string, additional = {}) =>
    signedBundle(t, version, installed.version, keys, {
      automation,
      downtimeMinutes: 2,
      en: notes,
      de: notes,
      ...additional,
    })
  const patch = offer('1.0.10', 'patch')
  const features = { ...notes, features: ['Report'] }
  const feature = offer('1.1.0', 'feature', { en: features, de: features })
  const check = (o: typeof patch, policy = '', state: Record<string, unknown> = db) =>
    checkUpdate(installed, o.bundle, o.root, o.key, () => state, { ...env, CF_UPDATE_POLICY: policy })
  assert.equal(check(patch).matchesPolicy, false)
  assert.equal(check(patch).notesStatus, undefined)
  const source = { home: old.home, id: 'cf' + '1'.repeat(16), epoch: randomUUID() }
  const image = 'sha256:' + '1'.repeat(64)
  const vault = join(old.root, 'offline')
  const token = beginCapture(source, vault, image)
  assert.throws(() => beginCapture(source, vault, image))
  const blocked = check(patch, 'patch')
  assert.equal(blocked.compatibility, 'blocked')
  assert.match(blocked.next, /wal-stop/)
  assert.throws(() => endCapture(source, vault + '-other', assert.fail), /owner/)
  assert.throws(() => endCapture({ ...source, epoch: randomUUID() }, vault, assert.fail), /owner/)
  assert.throws(
    () =>
      endCapture(source, vault, () => {
        throw new Error('daemon')
      }),
    /daemon/,
  )
  assert.throws(() => requireWalIdle(source.home), /wal-stop/)
  const stopped: string[] = []
  assert.equal(
    endCapture(source, undefined, (tag, id) => stopped.push(tag, id)),
    true,
  )
  assert.deepEqual(stopped, [token, image])
  assert.equal(endCapture(source, vault, assert.fail), false)
  requireWalIdle(source.home)
  // Never silently replace a partially written ownership record.
  const interrupted = join(source.home, 'wal-capture.json')
  writeFileSync(interrupted, '', { flag: 'wx' })
  assert.throws(() => beginCapture(source, vault, image), { code: 'EEXIST' })
  assert.throws(() => endCapture(source, vault, assert.fail), /Invalid wal-capture/)
  assert.throws(() => requireWalIdle(source.home), /wal-stop/)
  unlinkSync(interrupted)
  assert.equal(check(patch, 'patch').matchesPolicy, true)
  assert.equal(check(feature, 'patch').matchesPolicy, false)
  assert.equal(check(feature, 'feature').matchesPolicy, true)
  assert.equal(check(patch, 'feature').matchesPolicy, false)
  assert.equal(check(patch, 'patch', { ...db, verifiedAt: null }).matchesPolicy, false)
  for (const de of [
    features,
    { ...notes, steps: ['Stop'] },
    { ...notes, breaking: ['API'] },
    { ...notes, security: undefined },
  ])
    assert.equal(check(offer('1.0.10', 'patch', { de }), 'patch').automation, 'manual')
  writeFileSync(old.file, '{}')
  assert.equal(check(patch, 'patch').automation, 'manual')
  writeFileSync(join(patch.bundle, 'cf.mjs'), 'changed')
  assert.equal(check(patch, 'patch').compatibility, 'blocked')
})
