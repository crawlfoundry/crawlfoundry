import { generateKeyPairSync, sign } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import { signedTarget } from '../../deploy/attestation.ts'
import { sourceDigest } from '../../deploy/hash.ts'
import { externalAgentPackage } from '../../tools/external-agent-package.ts'

export function signedSuccessor(
  ...[t, version, previous, keys, notes, setup]: Parameters<typeof signedBundle>
) {
  const lists = { features: [], security: [], breaking: [], steps: [] }
  const complete = {
    downtimeMinutes: 0,
    de: { ...lists, fixes: ['Bericht korrigiert'] },
    en: { ...lists, fixes: ['Corrected report'] },
    ...notes,
  }
  return signedBundle(t, version, previous, keys, complete, (bundle) => {
    externalAgentPackage(join(bundle, 'external-agent'), 'write')
    const app = join(bundle, 'images/app')
    cpSync('packages/core/src/places.br', join(app, 'src/places.br'))
    cpSync('docs/licenses/geonames.txt', join(app, 'NOTICE'))
    cpSync('docs/public', join(bundle, 'docs'), { recursive: true })
    setup?.(bundle)
  })
}

export function signedBundle(
  t: TestContext,
  version = '1.0.10',
  previousVersion = '1.0.9',
  keys = generateKeyPairSync('ed25519'),
  extra: object | null = {},
  setup?: (bundle: string) => void,
) {
  const stage = resolve('.agent-work/staging')
  mkdirSync(stage, { recursive: true })
  const parent = realpathSync(stage)
  const root = mkdtempSync(join(parent, 'cf-check-update-'))
  t.after(() => {
    if (dirname(realpathSync(root)) !== parent) throw new Error('Unexpected temporary directory')
    rmSync(root, { recursive: true, maxRetries: 3 })
  })
  const bundle = join(root, 'dist')
  const home = join(root, 'home')
  const templates = join(bundle, 'templates')
  const key = join(root, 'key.pem')
  const { publicKey, privateKey } = keys
  writeFileSync(key, publicKey.export({ type: 'spki', format: 'pem' }))
  for (const dir of [home, templates]) {
    mkdirSync(dir, { recursive: true })
    for (const file of ['compose.yaml', 'preview.yaml', 'caddy.yaml'])
      writeFileSync(join(dir, file), file)
  }
  writeFileSync(join(bundle, 'cf.mjs'), 'throw new Error("never execute target code")')
  const services = ['app', 'browser', 'worker'] as const
  for (const service of services) {
    mkdirSync(join(bundle, 'images', service), { recursive: true })
    writeFileSync(join(bundle, 'images', service, '.keep'), '')
  }
  setup?.(bundle)
  const hash = sourceDigest(join(bundle, 'images', 'worker'))
  const webPath = join(bundle, 'images', 'app', 'web')
  const web = existsSync(webPath) ? sourceDigest(webPath) : hash
  const schema = 1
  const manifest = {
    version,
    schema,
    platform: 'linux/amd64',
    postgres: 18,
    queueSchema: 49,
    keyVersion: 1,
    minimumFreeMiB: 2048,
    migrations: [{ name: 'one.sql', digest: hash }],
    web,
    images: { app: sourceDigest(join(bundle, 'images', 'app')), browser: hash, worker: hash },
    predecessors: [previousVersion, '1.0.8'].map((version) => ({
      version,
      schema,
      webCompatible: true,
      fixture: false,
    })),
  }
  writeFileSync(join(bundle, 'images', 'release.json'), JSON.stringify(manifest))
  const notes = {
    version,
    published: '2026-04-25',
    en: { features: ['New report'], steps: ['Read the guide'] },
    de: { features: ['Neuer Bericht'], steps: ['Anleitung lesen'] },
  }
  Object.assign(notes, extra)
  const file = join(templates, 'release-notes.json')
  if (extra !== null) writeFileSync(file, JSON.stringify(notes))
  const ref = (name: string) => 'example.test/' + name + '@sha256:' + hash
  const proxy = { freshInstall: true, upgrade: true, openTab: true, revocation: true, stream: true }
  const record = {
    version,
    previousVersion,
    schema,
    commit: 'a'.repeat(40),
    bundle: sourceDigest(bundle),
    lock: hash,
    web,
    migrations: hash,
    platform: manifest.platform,
    images: {
      app: ref('app'),
      worker: ref('worker'),
      browser: ref('browser'),
      postgres: ref('postgres'),
      valkey: ref('valkey'),
      proxy: ref('proxy'),
    },
    independentInstaller: 'fixture',
    caddy: proxy,
    nginx: proxy,
    isolatedNetwork: true,
    restore: { files: true, newEpoch: true, revocations: true, pausedDispatch: true },
    mcp: [{ client: 'test', version: '1', protocol: '2025-11-25', revocation: true, reconnect: true }],
    load: {
      durationHours: 168,
      restarts: 10,
      jobsInOneDay: 50000,
      burst: 1000,
      lostJobs: 0,
      limitViolations: 0,
      pages: 10000,
      parallelRuns: 4,
      p95Milliseconds: 1,
      maxMemoryMiB: 512,
      observations: hash,
    },
  }
  const bytes = Buffer.from(JSON.stringify(record))
  writeFileSync(join(root, 'release.json'), bytes)
  writeFileSync(join(root, 'release.sig'), sign(null, bytes, privateKey))
  for (const service of services) {
    const target = signedTarget({
      ...record,
      service,
      source: manifest.images[service],
      ref: record.images[service],
    })
    writeFileSync(join(root, service + '.sig'), sign(null, target, privateKey))
  }
  return { root, home, key, bundle, file, notes, manifest, previousVersion, postgres: ref('postgres') }
}
