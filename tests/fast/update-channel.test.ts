import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { buildSync } from 'esbuild'
import { makeKey, unlock } from '../../deploy/archive.ts'
import { sourceDigest } from '../../deploy/hash.ts'
import { maintenanceWindow } from '../../deploy/update-channel.ts'
import { prepareUpdate, writeUpdate } from '../../tools/release-update.ts'
import { signedBundle } from './signed-bundle.ts'
import { channelRequest, exerciseChannel } from '../release/channel.ts'
import { interruptAfterMigration } from '../release/interrupt.ts'
import { recover as recoverInstallation } from '../release/recover.ts'

function controller(bundle: string) {
  const digest = 'sha256:' + sourceDigest(join(bundle, 'images/worker'))
  const upstream = { image: 'image:1', id: digest, manifest: digest }
  const base = { postgres: upstream, valkey: upstream, caddy: upstream }
  writeFileSync(join(bundle, 'templates/images.json'), JSON.stringify(base))
  for (const name of ['maps.yaml', 'site-crawl.yaml', 'nginx.yaml', 'suggestions.yaml'])
    writeFileSync(join(bundle, 'templates', name), name)
  const web = join(bundle, 'images/app/web/assets')
  mkdirSync(web, { recursive: true })
  writeFileSync(join(web, 'release.js'), 'example')
  buildSync({
    entryPoints: ['deploy/cf.ts'],
    platform: 'node',
    format: 'esm',
    target: 'node24',
    bundle: true,
    outfile: join(bundle, 'cf.mjs'),
    alias: { 'node:child_process': resolve('tests/fast/update-docker.ts') },
  })
}

async function installation(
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
  const next = signedBundle(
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
  const signature = sign(null, prepareUpdate(input).bytes, keys.privateKey)
  const index = writeUpdate(source, input, signature)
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
      ...(instance.providers && { CF_PROVIDER_SET: instance.providers.id }),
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
  function run(args: string[], status = 0, env: NodeJS.ProcessEnv = {}, cli = caller, offline = true) {
    writeFileSync(trace, '')
    const result = spawnSync(
      process.execPath,
      [cli, ...args, '--home', home, ...(offline ? ['--offline'] : [])],
      {
        env: { ...environment, ...env },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
      },
    )
    assert.equal(result.status, status, result.stderr + result.stdout)
    return { log: readFileSync(trace, 'utf8'), out: result.stdout, err: result.stderr }
  }
  const check = ['check-channel', '--source', source]
  const apply = ['apply-channel', '--source', source, '--archive', archive, '--key', recover]
  const manual = [...apply, '--confirm', '--sequence', String(index.sequence)]
  const marker = join(home, 'update.json')
  return {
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

await test('a killed signed upgrade reconciles the exact pre-migration archive with the previous controller', async (t) => {
  const { lab, archive, home, caller, environment, instance, run, recover } = await installation(
    t,
    'caddy',
    'manual',
  )
  const request = channelRequest(lab, archive, (args, status, env) => {
    const withKey = args[0] === 'check-channel' ? args : [...args, '--key', recover]
    return run(withKey, status, { ...env, CF_RELEASE_EVIDENCE: lab.proof }, caller, false).out
  })
  const fingerprint = await interruptAfterMigration(
    caller,
    home,
    {
      args: [...request.args, '--key', recover],
      env: { ...environment, ...request.env, CF_RELEASE_EVIDENCE: lab.proof, UPDATE_FAIL: 'interrupt' },
    },
    archive,
    recover,
    lab.index.version,
  )
  assert.match(
    readFileSync(environment.UPDATE_TRACE, 'utf8'),
    /operator\.verified\nstop\noperator\.migrate/,
  )
  const organization = randomUUID()
  const restored = join(lab.proof, 'restored')
  const receipts = ['b'.repeat(64)]
  writeFileSync(environment.UPDATE_TRACE, '')
  recoverInstallation(
    (dir, action, args = [], options = {}) => {
      const result = spawnSync(process.execPath, [caller, action, '--home', dir, ...args], {
        env: { ...environment, CF_RELEASE_EVIDENCE: lab.proof, UPDATE_RECOVERY: organization },
        windowsHide: true,
        encoding: 'utf8',
        timeout: 30000,
        input: options.input,
      })
      assert.equal(result.status, options.status ?? 0, action + ' ' + result.stderr)
      return result.stdout.trim()
    },
    {
      source: home,
      restored,
      old: instance,
      origin: instance.origin,
      archive,
      key: recover,
      version: lab.previous,
      schema: 1,
      fingerprint,
      email: 'owner@studio.example',
      organization,
      password: randomUUID(),
      receipts,
    },
    () => {},
  )
  assert.equal(readFileSync(join(restored, 'web/assets/old.js'), 'utf8'), 'older')
  assert.deepEqual(JSON.parse(readFileSync(join(restored, 'erasure-replay.json'), 'utf8')), {
    receipts,
    epoch: readFileSync(join(restored, 'approved'), 'utf8'),
  })
  assert.match(
    readFileSync(environment.UPDATE_TRACE, 'utf8'),
    /operator\.retire[\s\S]*operator\.replay\noperator\.resume/,
  )
})

await test('proxy lab drives the signed CLI with and without automatic admission using a simulated engine', async (t) => {
  for (const mode of ['manual', 'patch'] as const) {
    const { lab, archive, recover, run } = await installation(
      t,
      mode === 'manual' ? 'nginx' : 'caddy',
      mode,
    )
    const commands: string[] = []
    exerciseChannel(lab, archive, (args, status, env) => {
      const withKey = args[0] === 'check-channel' ? args : [...args, '--key', recover]
      const { out, log } = run(
        withKey,
        status,
        { ...env, CF_RELEASE_EVIDENCE: lab.proof },
        undefined,
        false,
      )
      if (status === 2) assert.doesNotMatch(log, /drain|dump/)
      if (status === 0 && args[0] === 'apply-channel')
        assert.match(log, /dump[\s\S]*restore[\s\S]*operator.migrate/)
      commands.push(args.join(' '))
      return out
    })
    assert.match(commands.at(-1)!, mode === 'manual' ? /--confirm --sequence 17$/ : /--automatic$/)
  }
})

await test('manual channel verifies the selected offer and restores the fresh backup before switching', async (t) => {
  const { run, check, apply, manual, home, archive, recover, marker, target } = await installation(
    t,
    'caddy',
  )
  assert.match(run(manual, 1).err, /Preview/)
  assert.match(run(check).out, /available/)
  assert.match(run([...check, '--notify']).out, /available/)
  assert.equal(run([...check, '--notify']).out, '')
  assert.equal(existsSync(archive), false)
  assert.match(run([...apply, '--automatic'], 2).out, /deferred/)
  assert.doesNotMatch(run(manual, 2, { UPDATE_FAIL: 'busy' }).log, /drain|inspect/)
  assert.doesNotMatch(run(manual, 1, { UPDATE_FAIL: 'offline' }).log, /drain/)
  const rollback = run(manual, 1, { UPDATE_FAIL: 'restore' })
  assert.match(rollback.log, /dump[\s\S]*restore\noperator.status\noperator.restart/)
  assert.doesNotMatch(rollback.log, /operator.migrate/)
  assert.equal(existsSync(marker), false)
  assert.match(readFileSync(join(home, 'instance.json'), 'utf8'), /1\.0\.9/)
  assert.match(run(manual, 1).err, /new archive/)
  const fresh = archive + '-fresh'
  const installed = run(manual.map((arg) => (arg === archive ? fresh : arg)))
  assert.match(
    installed.log,
    /operator.drain[\s\S]*dump[\s\S]*restore[\s\S]*operator.verified\nstop\noperator.migrate\noperator.restart/,
  )
  assert.match(installed.out, /installed/)
  assert.match(run(check).out, /current/)
  assert.equal(existsSync(marker), false)
  await using snapshot = await unlock(fresh, recover, home)
  assert.equal(snapshot.info.version, '1.0.9')
  assert.equal(snapshot.info.files[0]?.name, 'old.js')
  const served = join(home, 'web/assets/release.js')
  const source = join(target, 'dist/images/app/web/assets/release.js')
  assert.deepEqual(readFileSync(served), readFileSync(source))
  if (process.platform !== 'win32') {
    assert.equal(statSync(source).mode & 0o077, 0)
    assert.equal(statSync(served).mode & 0o777, 0o644)
    assert.equal(statSync(join(home, 'web/assets')).mode & 0o777, 0o755)
  }
})

function maintenance() {
  const hour = (offset: number) => new Date(Date.now() + offset * 3600000).toISOString().slice(11, 16)
  return hour(-1) + '-' + hour(1)
}

await test('policy and maintenance window gate unattended patches, migration errors require explicit resume', async (t) => {
  const { run, apply, archive, recover, marker, target } = await installation(t, 'nginx')
  const automatic = [...apply, '--automatic']
  assert.equal(maintenanceWindow('23:30-00:15', 10, new Date('2026-01-01T00:00Z')), true)
  assert.equal(maintenanceWindow('23:30-00:15', 16, new Date('2026-01-01T00:00Z')), false)
  assert.equal(maintenanceWindow('01:00-01:00', 0, new Date('2026-01-01T01:00Z')), false)
  const selected = { CF_UPDATE_POLICY: 'patch', CF_UPDATE_WINDOW_UTC: maintenance() }
  for (const config of [{ ...selected, CF_UPDATE_POLICY: 'feature' }, { CF_UPDATE_POLICY: 'patch' }])
    assert.match(run(automatic, 2, config).out, /deferred/)
  const interrupted = run(automatic, 1, { ...selected, UPDATE_FAIL: 'migrate' })
  assert.match(interrupted.log, /operator.migrate/)
  assert.doesNotMatch(interrupted.log, /operator.restart/)
  assert.equal(existsSync(marker), true)
  assert.match(run(automatic, 1, selected).err, /Resume the interrupted update/)
  const resume = ['update', '--archive', archive, '--key', recover]
  const env = { CF_RELEASE_EVIDENCE: join(target, 'evidence') }
  const result = run(resume, 0, env, join(target, 'dist/cf.mjs'))
  assert.match(result.log, /operator.migrate\noperator.restart/)
  assert.doesNotMatch(result.log, /dump/)
  assert.equal(existsSync(marker), false)
})

await test('a compatible feature needs its own opt-in, live schema and verified predecessor', async (t) => {
  const { run, apply, home } = await installation(t, 'caddy', 'feature')
  const automatic = [...apply, '--automatic']
  const authorized = { CF_UPDATE_POLICY: 'feature', CF_UPDATE_WINDOW_UTC: maintenance() }
  for (const change of [
    { CF_UPDATE_POLICY: 'patch' },
    { CF_PREDECESSOR_DIST: '' },
    { UPDATE_FAIL: 'schema' },
    { UPDATE_FAIL: 'status' },
  ]) {
    const denied = run(automatic, 2, { ...authorized, ...change })
    assert.doesNotMatch(denied.log, /inspect|drain/)
  }
  const file = join(home, 'instance.json')
  const original = readFileSync(file, 'utf8')
  writeFileSync(file, original.replace('/postgres@', '/different@'))
  assert.match(run(automatic, 2, authorized).out, /PostgreSQL image/)
  writeFileSync(file, original)
  const changed = run(automatic, 2, { ...authorized, UPDATE_FAIL: 'drift' })
  assert.match(changed.out, /running images/)
  assert.doesNotMatch(changed.log, /drain/)
  assert.match(run(automatic, 0, authorized).out, /installed/)
})

await test('automatic installation will not hand control to an older updater without final admission', async (t) => {
  const { run, apply, marker } = await installation(t, 'caddy', 'patch', false, (bundle) => {
    controller(bundle)
    writeFileSync(
      join(bundle, 'cf.mjs'),
      'export function update(){throw new Error("legacy updater invoked")}',
    )
  })
  const result = run([...apply, '--automatic'], 2, {
    CF_UPDATE_POLICY: 'patch',
    CF_UPDATE_WINDOW_UTC: maintenance(),
  })
  assert.match(result.out, /guarded automatic admission/)
  assert.equal(existsSync(marker), false)
})

await test('automatic admission expires during image download without stopping any service', async (t) => {
  const { run, apply, marker, archive } = await installation(t, 'nginx', 'patch', true)
  const automatic = [...apply, '--automatic']
  const clock = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString().slice(11, 16)
  for (const [failure, end] of [
    ['pull-window', 15],
    ['pull-expiry', 90],
    ['pull-profile', 90],
  ] as const) {
    const result = run(
      automatic,
      2,
      {
        CF_UPDATE_POLICY: 'patch',
        CF_UPDATE_WINDOW_UTC: clock(-15) + '-' + clock(end),
        UPDATE_FAIL: failure,
      },
      undefined,
      false,
    )
    assert.match(result.log, /pull[\s\S]*suggestions/)
    assert.match(result.out, /"status": "deferred"/)
    assert.match(result.out, /after image downloads/)
    assert.doesNotMatch(result.log, /operator.drain|dump|stop/)
    assert.equal(existsSync(marker), false)
    assert.equal(existsSync(archive), false)
  }
})

await test('only enabled profiles gate automatic admission, absence and unhealthy runtime defer before drain', async (t) => {
  const selected = { CF_UPDATE_POLICY: 'patch', CF_UPDATE_WINDOW_UTC: maintenance() }
  const enabled = await installation(t, 'caddy', 'patch', true)
  for (const failure of ['profile-missing', 'profile-unhealthy']) {
    const result = enabled.run([...enabled.apply, '--automatic'], 2, {
      ...selected,
      UPDATE_FAIL: failure,
    })
    assert.match(result.out, /deferred/)
    assert.match(result.log, /suggestions/)
    assert.doesNotMatch(result.log, /operator.drain|dump|stop/)
    assert.equal(existsSync(enabled.marker), false)
  }
  const disabled = await installation(t, 'caddy')
  const result = disabled.run([...disabled.apply, '--automatic'], 0, {
    ...selected,
    UPDATE_FAIL: 'profile-missing',
  })
  assert.match(result.out, /installed/)
  assert.doesNotMatch(result.log, /suggestions/)
})

await test('automatic upgrades retain the start marker until profiles and target images pass on explicit resume', async (t) => {
  const { run, apply, archive, recover, marker, target } = await installation(t, 'nginx', 'patch', true)
  const first = run([...apply, '--automatic'], 1, {
    CF_UPDATE_POLICY: 'patch',
    CF_UPDATE_WINDOW_UTC: maintenance(),
    UPDATE_FAIL: 'profile-start',
  })
  assert.match(first.err, /Check the upgraded services/)
  assert.doesNotMatch(first.out, /installed/)
  assert.match(readFileSync(marker, 'utf8'), /"phase":"start"/)
  const resume = ['update', '--archive', archive, '--key', recover]
  const env = { CF_RELEASE_EVIDENCE: join(target, 'evidence') }
  const controller = join(target, 'dist/cf.mjs')
  for (const failure of ['profile-after', 'drift-after']) {
    const interrupted = run(resume, 1, { ...env, UPDATE_FAIL: failure }, controller)
    assert.match(interrupted.err, /Check the upgraded services/)
    assert.doesNotMatch(interrupted.log, /operator.migrate|dump/)
    assert.equal(existsSync(marker), true)
  }
  const success = run(resume, 0, env, controller)
  assert.match(success.log, /operator.restart[\s\S]*suggestions/)
  assert.doesNotMatch(success.log, /operator.migrate|dump/)
  assert.equal(existsSync(marker), false)
})
