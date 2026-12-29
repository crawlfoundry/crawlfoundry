import assert from 'node:assert/strict'
import { existsSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { installedBundle } from '../../deploy/check-update.ts'
import { maintenanceWindow } from '../../deploy/update-channel.ts'
import { controller, installation, maintenance } from './update-installation.ts'

await test('the original command refuses a missing or changed active release before handing over', async (t) => {
  const { run, check, apply, archive, recover, caller, home, target, marker, publishFollowup } =
    await installation(t, 'nginx')
  const selected = { CF_UPDATE_POLICY: 'patch', CF_UPDATE_WINDOW_UTC: maintenance() }
  const automatic = [...apply, '--automatic']
  await run(automatic, 0, selected)
  const last = publishFollowup()
  const fresh = archive + '-next'
  const args = automatic.map((item) => (item === archive ? fresh : item))
  const file = join(home, 'instance.json')
  const starter = join(dirname(caller), 'images/release.json')
  const receipt = installedBundle(home)
  renameSync(receipt, receipt + '.old')
  assert.match((await run(check, 1)).err, /verified controller/)
  renameSync(receipt + '.old', receipt)
  renameSync(target, target + '.old')
  symlinkSync(target + '.old', target, 'junction')
  assert.match((await run(check, 1)).err, /verified controller/)
  unlinkSync(target)
  renameSync(target + '.old', target)
  for (const [path, content] of [
    [join(target, 'dist/cf.mjs'), 'throw new Error("unverified controller executed")'],
    [join(target, 'evidence/app.sig'), 'invalid'],
    [receipt, '0'.repeat(64)],
    [file, readFileSync(file, 'utf8').replace('/app@', '/other@')],
    [starter, readFileSync(starter, 'utf8').replace('one.sql', 'other.sql')],
  ] as const) {
    const original = readFileSync(path)
    writeFileSync(path, content)
    const denied = await run(args, 1, selected)
    assert.match(denied.err, /verified controller/)
    assert.doesNotMatch(denied.log, /operator|inspect|dump|stop/)
    writeFileSync(path, original)
  }
  assert.equal(existsSync(fresh), false)
  assert.equal(existsSync(marker), false)
  assert.match((await run(check, 0, selected)).out, /available/)
  assert.match((await run(check, 1, selected, join(last, 'dist/cf.mjs'))).err, /verified controller/)
  const pin = readFileSync(installedBundle(home))
  const result = await run(args, 1, { ...selected, UPDATE_FAIL: 'migrate' })
  assert.match(result.log, /operator.migrate/)
  assert.deepEqual(readFileSync(installedBundle(home)), pin)
  assert.match((await run(args, 1, selected)).err, /Resume the interrupted update/)
  const resume = ['update', '--archive', fresh, '--key', recover]
  const env = { CF_RELEASE_EVIDENCE: join(last, 'evidence') }
  const resumed = await run(resume, 0, env, join(last, 'dist/cf.mjs'))
  assert.doesNotMatch(resumed.log, /dump/)
  assert.equal(existsSync(marker), false)
  assert.match((await run(check)).out, /current/)
})

await test('an incompatible host protocol defers automation and never falls back to the old controller', async (t) => {
  const { run, check, apply, manual, marker, archive } = await installation(
    t,
    'caddy',
    'patch',
    false,
    (bundle) => {
      controller(bundle)
      const file = join(bundle, 'cf.mjs')
      writeFileSync(file, readFileSync(file, 'utf8') + '\nlockedChannel.protocol = 2\n')
    },
  )
  const deferred = await run([...apply, '--automatic'], 2, {
    CF_UPDATE_POLICY: 'patch',
    CF_UPDATE_WINDOW_UTC: maintenance(),
  })
  assert.match(deferred.out, /compatible channel protocol/)
  assert.doesNotMatch(deferred.log, /drain|dump/)
  assert.equal(existsSync(marker), false)
  assert.equal(existsSync(archive), false)
  assert.match((await run(check)).out, /available/)
  assert.match((await run(manual)).out, /installed/)
  assert.match((await run(check, 1)).err, /Switch to the installed channel controller/)
  assert.match(
    (await run(['backup', '--archive', archive + '-later'], 1)).err,
    /Switch to the installed channel controller/,
  )
})

await test('an incompatible backup protocol needs an explicit update and a matching new starter', async (t) => {
  const { run, check, apply, manual, marker, archive, recover, target } = await installation(
    t,
    'nginx',
    'patch',
    false,
    (bundle) => {
      controller(bundle)
      const file = join(bundle, 'cf.mjs')
      writeFileSync(file, readFileSync(file, 'utf8') + '\nlockedBackup.protocol = 2\n')
    },
  )
  const deferred = await run([...apply, '--automatic'], 2, {
    CF_UPDATE_POLICY: 'patch',
    CF_UPDATE_WINDOW_UTC: maintenance(),
  })
  assert.match(deferred.out, /compatible backup protocol/)
  assert.doesNotMatch(deferred.log, /drain|dump/)
  assert.equal(existsSync(marker), false)
  assert.equal(existsSync(archive), false)
  assert.match((await run(check)).out, /available/)
  assert.match((await run(manual)).out, /installed/)
  assert.match((await run(check)).out, /current/)
  const args = ['snapshot', '--directory', dirname(archive), '--key', recover]
  const denied = await run(args, 1)
  assert.match(denied.err, /Switch to the installed backup controller/)
  assert.doesNotMatch(denied.log, /operator|dump|restore/)
  const current = await run(
    args,
    0,
    { CF_RELEASE_EVIDENCE: join(target, 'evidence') },
    join(target, 'dist/cf.mjs'),
  )
  assert.match(current.out, /"sourceVersion":"1\.0\.10"/)
})

await test('policy and maintenance window gate unattended patches, migration errors require explicit resume', async (t) => {
  const { run, apply, archive, recover, marker, target } = await installation(t, 'nginx')
  const automatic = [...apply, '--automatic']
  assert.equal(maintenanceWindow('23:30-00:15', 10, new Date('2026-01-01T00:00Z')), true)
  assert.equal(maintenanceWindow('23:30-00:15', 16, new Date('2026-01-01T00:00Z')), false)
  assert.equal(maintenanceWindow('01:00-01:00', 0, new Date('2026-01-01T01:00Z')), false)
  const selected = { CF_UPDATE_POLICY: 'patch', CF_UPDATE_WINDOW_UTC: maintenance() }
  for (const config of [{ ...selected, CF_UPDATE_POLICY: 'feature' }, { CF_UPDATE_POLICY: 'patch' }])
    assert.match((await run(automatic, 2, config)).out, /deferred/)
  const interrupted = await run(automatic, 1, { ...selected, UPDATE_FAIL: 'migrate' })
  assert.match(interrupted.log, /operator.migrate/)
  assert.doesNotMatch(interrupted.log, /operator.restart/)
  assert.equal(existsSync(marker), true)
  assert.match((await run(automatic, 1, selected)).err, /Resume the interrupted update/)
  const resume = ['update', '--archive', archive, '--key', recover]
  const env = { CF_RELEASE_EVIDENCE: join(target, 'evidence') }
  const result = await run(resume, 0, env, join(target, 'dist/cf.mjs'))
  assert.match(result.log, /operator.migrate\nagent-role\noperator.restart/)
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
    const denied = await run(automatic, 2, { ...authorized, ...change })
    assert.doesNotMatch(denied.log, /inspect|drain/)
  }
  const file = join(home, 'instance.json')
  const original = readFileSync(file, 'utf8')
  writeFileSync(file, original.replace('/postgres@', '/different@'))
  assert.match((await run(automatic, 2, authorized)).out, /PostgreSQL image/)
  writeFileSync(file, original)
  const changed = await run(automatic, 2, { ...authorized, UPDATE_FAIL: 'drift' })
  assert.match(changed.out, /running images/)
  assert.doesNotMatch(changed.log, /drain/)
  assert.match((await run(automatic, 0, authorized)).out, /installed/)
})

await test('automatic installation will not hand control to an older updater without final admission', async (t) => {
  const { run, apply, marker } = await installation(t, 'caddy', 'patch', false, (bundle) => {
    controller(bundle)
    writeFileSync(
      join(bundle, 'cf.mjs'),
      'export function update(){throw new Error("legacy updater invoked")}',
    )
  })
  const result = await run([...apply, '--automatic'], 2, {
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
    const result = await run(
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
    const result = await enabled.run([...enabled.apply, '--automatic'], 2, {
      ...selected,
      UPDATE_FAIL: failure,
    })
    assert.match(result.out, /deferred/)
    assert.match(result.log, /suggestions/)
    assert.doesNotMatch(result.log, /operator.drain|dump|stop/)
    assert.equal(existsSync(enabled.marker), false)
  }
  const disabled = await installation(t, 'caddy')
  const result = await disabled.run([...disabled.apply, '--automatic'], 0, {
    ...selected,
    UPDATE_FAIL: 'profile-missing',
  })
  assert.match(result.out, /installed/)
  assert.doesNotMatch(result.log, /suggestions/)
})

await test('automatic upgrades retain the start marker until profiles and target images pass on explicit resume', async (t) => {
  const { run, apply, archive, recover, marker, target, home } = await installation(
    t,
    'nginx',
    'patch',
    true,
  )
  const config = () => readFileSync(join(home, '.env'), 'utf8')
  const keys = () => {
    const saved: unknown = JSON.parse(readFileSync(join(home, 'instance.json'), 'utf8'))
    assert.ok(saved && typeof saved === 'object' && !Array.isArray(saved))
    return Object.keys(saved).sort()
  }
  const original = keys()
  assert.match(config(), /^CF_FREE_RESEARCH=1$/m)
  const first = await run([...apply, '--automatic'], 1, {
    CF_UPDATE_POLICY: 'patch',
    CF_UPDATE_WINDOW_UTC: maintenance(),
    UPDATE_FAIL: 'profile-start',
  })
  assert.match(first.err, /Check the upgraded services/)
  assert.doesNotMatch(first.out, /installed/)
  assert.match(readFileSync(marker, 'utf8'), /"phase":"start"/)
  // The previous controller opens this file strictly for a restore with --from.
  assert.deepEqual(keys(), original)
  const resume = ['update', '--archive', archive, '--key', recover]
  const env = { CF_RELEASE_EVIDENCE: join(target, 'evidence') }
  const controller = join(target, 'dist/cf.mjs')
  for (const failure of ['profile-after', 'drift-after']) {
    const interrupted = await run(resume, 1, { ...env, UPDATE_FAIL: failure }, controller)
    assert.match(interrupted.err, /Check the upgraded services/)
    assert.doesNotMatch(interrupted.log, /operator.migrate|dump/)
    assert.equal(existsSync(marker), true)
  }
  const success = await run(resume, 0, env, controller)
  assert.match(success.log, /operator.restart[\s\S]*suggestions/)
  assert.match(config(), /^CF_FREE_RESEARCH=1$/m)
  assert.deepEqual(keys(), original)
  assert.doesNotMatch(success.log, /operator.migrate|dump/)
  assert.equal(existsSync(marker), false)
})
