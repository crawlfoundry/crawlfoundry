import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkUpdate } from '../../deploy/check-update.ts'
import { sourceDigest } from '../../deploy/hash.ts'
import type { SourceProbe } from '../../deploy/source-release.ts'
import { signedBundle } from './signed-bundle.ts'

await test('a matching community build can move to a signed successor only by hand', (t) => {
  const keys = generateKeyPairSync('ed25519')
  const id = 'sha256:' + '5'.repeat(64)
  const old = signedBundle(t, '1.0.9', '1.0.8', keys, {}, (bundle) => {
    const manifest = 'sha256:' + sourceDigest(join(bundle, 'images', 'worker'))
    const pins = Object.fromEntries(
      ['postgres', 'valkey', 'caddy'].map((name) => [
        name,
        { image: 'demo/' + name + ':1', manifest, id },
      ]),
    )
    writeFileSync(join(bundle, 'templates', 'images.json'), JSON.stringify(pins))
  })
  const offer = signedBundle(t, '1.0.10', '1.0.9', keys)
  const later = signedBundle(t, '1.0.11', '1.0.10', keys)
  const hash = old.manifest.images.worker
  const site = {
    home: old.home,
    mode: 'caddy' as const,
    version: '1.0.9',
    images: {
      CF_APP_IMAGE: 'crawlfoundry.local/app:' + hash.slice(0, 20),
      CF_WORKER_IMAGE: 'crawlfoundry.local/worker:' + hash.slice(0, 20),
      CF_BROWSER_IMAGE: 'crawlfoundry.local/browser:' + hash.slice(0, 20),
      CF_POSTGRES_IMAGE: 'crawlfoundry.local/postgres:' + id.slice(7, 23),
      CF_VALKEY_IMAGE: 'crawlfoundry.local/valkey:' + id.slice(7, 23),
      CF_CADDY_IMAGE: 'crawlfoundry.local/caddy:' + id.slice(7, 23),
    },
  }
  const probe: SourceProbe = { image: () => id, source: () => hash, history: () => '1|' + hash }
  const env = {
    CF_PREDECESSOR_DIST: old.bundle,
    CF_PREDECESSOR_EVIDENCE: old.root,
    CF_UPDATE_POLICY: 'patch',
  }
  const status = () => ({
    installed: true,
    paused: false,
    pending: 0,
    reserved: '0',
    schema: 1,
    backupAt: String(Date.now() - 1000),
    verifiedAt: String(Date.now() - 500),
    failedAt: null,
  })
  const read = (overrides: Partial<SourceProbe> = {}, settings: NodeJS.ProcessEnv = env) =>
    checkUpdate(site, offer.bundle, offer.root, offer.key, status, settings, { ...probe, ...overrides })
  const preview = read()
  assert.equal(preview.compatibility, 'compatible')
  assert.equal(preview.fromSource, true)
  assert.equal(preview.automation, 'manual')
  assert.equal(preview.matchesPolicy, false)
  assert.equal(read({ image: () => 'sha256:' + hash }).compatibility, 'compatible')
  assert.equal(read({ image: () => 'sha256:' + '0'.repeat(64) }).compatibility, 'blocked')
  assert.equal(read({ source: () => hash.slice(0, 20) }).compatibility, 'blocked')
  assert.equal(read({ history: () => '1|' + hash + '\n2|' + hash }).compatibility, 'blocked')
  assert.equal(read({ history: () => '1|' + 'f'.repeat(64) }).compatibility, 'blocked')
  assert.equal(read({}, {}).compatibility, 'blocked')
  assert.equal(read({}, { ...env, CF_PREDECESSOR_EVIDENCE: offer.root }).compatibility, 'blocked')
  const skip = checkUpdate(site, later.bundle, later.root, later.key, () =>
    assert.fail('wrong predecessor'),
  )
  assert.equal(skip.compatibility, 'blocked')
  assert.equal(skip.requiredVersion, '1.0.10')
})
