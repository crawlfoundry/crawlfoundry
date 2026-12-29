import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import { makeKey } from '../../deploy/archive.ts'
import { sourceDigest } from '../../deploy/hash.ts'
import { prepareUpdate } from '../../tools/release-update.ts'
import { installerPackage, runInstaller } from './run-installer.ts'
import { signedBundle, signedSuccessor } from './signed-bundle.ts'

const packageInstaller = installerPackage('cf')
export function controller(bundle: string) {
  const digest = 'sha256:' + sourceDigest(join(bundle, 'images/worker'))
  const upstream = { image: 'image:1', id: digest, manifest: digest }
  const base = { postgres: upstream, valkey: upstream, caddy: upstream }
  writeFileSync(join(bundle, 'templates/images.json'), JSON.stringify(base))
  for (const name of ['maps.yaml', 'start.yaml', 'site-crawl.yaml', 'nginx.yaml', 'suggestions.yaml'])
    writeFileSync(join(bundle, 'templates', name), name)
  copyFileSync('deploy/agent-role.sql', join(bundle, 'templates/agent-role.sql'))
  const web = join(bundle, 'images/app/web/assets')
  mkdirSync(web, { recursive: true })
  writeFileSync(join(web, 'release.js'), 'example')
  packageInstaller(bundle, { 'node:child_process': resolve('tests/fast/update-docker.ts') })
}

// The offline signer has its own test in release-update.test.ts. Here one pass prepares the channel.
function publish(output: string, input: Parameters<typeof prepareUpdate>[0], key: KeyObject) {
  const { index, bytes, archive } = prepareUpdate(input)
  mkdirSync(output, { mode: 0o700 })
  writeFileSync(join(output, index.archive.name), archive)
  writeFileSync(join(output, 'stable.json'), bytes)
  writeFileSync(join(output, 'stable.sig'), sign(null, bytes, key))
  return index
}

export async function installation(
  t: TestContext,
  mode: 'caddy' | 'nginx',
  automation: 'patch' | 'feature' | 'manual' = 'patch',
  suggestions = false,
  successor = controller,
) {
  const keys = generateKeyPairSync('ed25519')
  const old = signedBundle(t, '1.0.9', '1.0.8', keys, {}, controller)
  const { home, key, root, bundle } = old
  const notes = {
    features: automation === 'feature' ? ['Report'] : [],
    fixes: ['Fixed'],
    security: [],
    steps: [],
    breaking: [],
  }
  const next = signedSuccessor(
    t,
    automation === 'feature' ? '1.1.0' : '1.0.10',
    old.manifest.version,
    keys,
    {
      automation,
      downtimeMinutes: 4,
      de: notes,
      en: notes,
    },
    successor,
  )
  const source = join(root, 'mirror')
  const input = {
    bundle: next.bundle,
    evidence: next.root,
    publicKey: key,
    sequence: 17,
    expiresAt: Date.now() + 3600000,
    predecessor: { bundle, evidence: root },
  }
  const index = publish(source, input, keys.privateKey)
  // Keep the host command, key, mirror path and original predecessor inputs unchanged.
  function publishFollowup() {
    const version = '1.0.11'
    const last = signedSuccessor(
      t,
      version,
      next.manifest.version,
      keys,
      { ...next.notes, version },
      controller,
    )
    const proposal = {
      ...input,
      bundle: last.bundle,
      evidence: last.root,
      sequence: index.sequence + 1,
      predecessor: { bundle: next.bundle, evidence: next.root },
    }
    renameSync(source, join(root, 'previous-mirror'))
    publish(source, proposal, keys.privateKey)
    return join(home, 'updates', version)
  }
  const images = Object.fromEntries(
    ['app', 'worker', 'browser', 'postgres', 'valkey', 'proxy']
      .filter((name) => mode === 'caddy' || name !== 'proxy')
      .map((name) => [
        'CF_' + (name === 'proxy' ? 'CADDY' : name.toUpperCase()) + '_IMAGE',
        old.postgres.replace('/postgres@', '/' + name + '@'),
      ]),
  )
  const instance = {
    id: 'cf0000000000000000',
    epoch: randomUUID(),
    origin: 'https://test.example',
    port: 3120,
    mode,
    version: old.manifest.version,
    ...(suggestions && {
      providers: { id: randomUUID(), external: false, google: false, suggestions: true },
    }),
    images,
  }
  chmodSync(home, 0o700)
  mkdirSync(join(home, 'secrets'), { mode: 0o700 })
  mkdirSync(join(home, 'web/assets'), { recursive: true })
  writeFileSync(join(home, 'web/assets/old.js'), 'older')
  writeFileSync(join(home, 'instance.json'), JSON.stringify(instance))
  writeFileSync(
    join(home, '.env'),
    Object.entries({
      ...images,
      CF_ORIGIN: instance.origin,
      CF_EPOCH: instance.epoch,
      ...(instance.providers && { CF_PROVIDER_SET: instance.providers.id, CF_FREE_RESEARCH: '1' }),
      CF_BIND: '0.0.0.0',
      CF_PORT: 443,
      CF_UPSTREAM: instance.port,
    })
      .map(([key, value]) => key + '=' + value + '\n')
      .join(''),
  )
  writeFileSync(join(home, 'nginx.yaml'), 'nginx.yaml')
  if (suggestions) writeFileSync(join(home, 'suggestions.yaml'), 'suggestions.yaml')
  const recover = join(root, 'recovery', 'key')
  await makeKey(recover)
  const trace = join(root, 'trace')
  const archive = join(root, 'save')
  const caller = join(bundle, 'cf.mjs')
  const target = join(home, 'updates', index.version)
  const environment = {
    ...process.env,
    CF_RELEASE_PUBLIC_KEY: key,
    CF_PREDECESSOR_DIST: bundle,
    CF_PREDECESSOR_EVIDENCE: root,
    CF_UPDATE_POLICY: 'manual',
    CF_UPDATE_WINDOW_UTC: '',
    UPDATE_TRACE: trace,
    UPDATE_FAIL: '',
    UPDATE_RECOVERY: '',
  }
  async function run(
    args: string[],
    status = 0,
    env: NodeJS.ProcessEnv = {},
    cli = caller,
    offline = true,
  ) {
    writeFileSync(trace, '')
    const command = [...args, '--home', home, ...(offline ? ['--offline'] : [])]
    const result = await runInstaller(cli, command, { env: { ...environment, ...env } })
    assert.equal(result.status, status, result.stderr + result.stdout)
    return { log: readFileSync(trace, 'utf8'), out: result.stdout, err: result.stderr }
  }
  const check = ['check-channel', '--source', source]
  const apply = ['apply-channel', '--source', source, '--archive', archive, '--key', recover]
  const manual = [...apply, '--confirm', '--sequence', String(index.sequence)]
  const marker = join(home, 'update.json')
  return {
    publishFollowup,
    environment,
    caller,
    instance,
    run,
    check,
    apply,
    manual,
    home,
    archive,
    recover,
    marker,
    target,
    lab: { index, previous: old.manifest.version, directory: source, proof: root },
  }
}

export function maintenance() {
  const hour = (offset: number) => new Date(Date.now() + offset * 3600000).toISOString().slice(11, 16)
  return hour(-1) + '-' + hour(1)
}
