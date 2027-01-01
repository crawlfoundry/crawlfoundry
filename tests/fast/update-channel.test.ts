import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { UpdateNotice } from '@crawlfoundry/contracts/update-notice'
import { unlock } from '../../deploy/archive.ts'
import { installedBundle } from '../../deploy/check-update.ts'
import { sourceDigest } from '../../deploy/hash.ts'
import { lockInstallation } from '../../deploy/lock.ts'
import { withReleaseEvidence } from '../../deploy/update-channel.ts'
import { runInstaller } from './run-installer.ts'
import { installation, maintenance } from './update-installation.ts'
import { channelRequest, exerciseChannel } from '../release/channel.ts'
import { interruptAfterMigration } from '../release/interrupt.ts'
import { recover as recoverInstallation } from '../release/recover.ts'

function assertInstalled(log: string) {
  assert.match(
    log,
    /operator\.drain[\s\S]*dump[\s\S]*restore\noperator\.restore\noperator\.status\noperator\.verified\nschema-lock\nstop\noperator\.migrate\nagent-role\noperator\.restart/,
  )
  assert.equal(log.match(/^operator\.migrate$/gm)?.length, 1)
}

await test('a killed signed upgrade reconciles the exact pre-migration archive with the previous controller', async (t) => {
  const { lab, archive, home, caller, environment, instance, run, recover } = await installation(
    t,
    'caddy',
    'manual',
  )
  const request = await channelRequest(lab, archive, async (args, status, env) => {
    const withKey = args[0] === 'check-channel' ? args : [...args, '--key', recover]
    return (await run(withKey, status, { ...env, CF_RELEASE_EVIDENCE: lab.proof }, caller, false)).out
  })
  // This upgrade runs as a real program, including the handover, until it is killed.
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
    /operator\.verified\nschema-lock\nstop\noperator\.migrate/,
  )
  const organization = randomUUID()
  const restored = join(lab.proof, 'restored')
  const receipts = ['b'.repeat(64)]
  writeFileSync(environment.UPDATE_TRACE, '')
  await recoverInstallation(
    async (dir, action, args = [], options = {}) => {
      const result = await runInstaller(caller, [action, '--home', dir, ...args], {
        env: { ...environment, CF_RELEASE_EVIDENCE: lab.proof, UPDATE_RECOVERY: organization },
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
    await exerciseChannel(lab, archive, async (args, status, env) => {
      const withKey = args[0] === 'check-channel' ? args : [...args, '--key', recover]
      const { out, log } = await run(
        withKey,
        status,
        { ...env, CF_RELEASE_EVIDENCE: lab.proof },
        undefined,
        false,
      )
      if (status === 2) assert.doesNotMatch(log, /drain|dump/)
      if (status === 0 && args[0] === 'apply-channel') assertInstalled(log)
      commands.push(args.join(' '))
      return out
    })
    assert.match(commands.at(-1)!, mode === 'manual' ? /--confirm --sequence 17$/ : /--automatic$/)
  }
})

function preview(log: string) {
  const rows = log.split('\n').filter((line) => line.startsWith('preview '))
  assert.equal(rows.length, 1)
  return UpdateNotice.parse(JSON.parse(rows[0]!.slice(8)))
}

await test('only --notify publishes fresh verified diagnostics, including silent retries and superseded offers', async (t) => {
  const { run, check, publishFollowup, lab, home } = await installation(t, 'caddy')
  const notify = [...check, '--notify']
  assert.doesNotMatch((await run(check)).log, /update-notice/)
  const legacy = await run(notify, 0, { UPDATE_FAIL: 'legacy' })
  assert.match(legacy.out, /available/)
  assert.match(legacy.err, /no operator preview/)
  assert.doesNotMatch(legacy.log, /update-notice/)
  const unavailable = await run(notify, 0, { UPDATE_FAIL: 'update-notice' })
  assert.equal(unavailable.out, '')
  assert.match(unavailable.err, /preview unavailable/)
  const offline = await run(notify, 2, { UPDATE_FAIL: 'status' })
  assert.match(offline.err, /preview unavailable/)
  assert.equal(offline.log.match(/operator\.status/g)?.length, 1)
  assert.doesNotMatch(offline.log, /operator\.update-notice/)
  const again = await run(notify)
  assert.equal(again.out, '')
  const offer = preview(again.log)
  assert.ok(offer.status === 'available' && offer.notes.de.fixes.includes('Fixed'))
  assert.equal(offer.notes.downtimeMinutes, 4)
  assert.equal(offer.target, lab.index.version)
  assert.equal(offer.sequence, lab.index.sequence)
  assert.ok(!JSON.stringify(offer).includes(home))
  const held = preview((await run(notify, 2, { UPDATE_FAIL: 'busy' })).log)
  assert.ok(held.status === 'blocked' && held.reason === 'orders')
  assert.equal(preview((await run(notify)).log).status, 'available')
  publishFollowup()
  const blocked = preview((await run(notify, 2)).log)
  assert.ok(blocked.status === 'blocked' && blocked.reason === 'intermediate')
  assert.equal(blocked.requiredVersion, offer.target)
  assert.equal(blocked.sequence, offer.sequence + 1)
  writeFileSync(join(lab.directory, 'stable.json'), 'not a signed catalog')
  const failed = preview((await run(notify, 1)).log)
  assert.deepEqual(failed, {
    status: 'unknown',
    reason: 'unverified',
    checkedAt: failed.checkedAt,
    current: offer.current,
  })
})

await test('manual channel verifies the selected offer and restores the fresh backup before switching', async (t) => {
  const { run, check, apply, manual, home, archive, recover, marker, target } = await installation(
    t,
    'caddy',
  )
  assert.match((await run(manual, 1)).err, /Preview/)
  assert.match((await run(check)).out, /available/)
  assert.match((await run([...check, '--notify'])).out, /available/)
  assert.equal((await run([...check, '--notify'])).out, '')
  assert.equal(existsSync(archive), false)
  assert.match((await run([...apply, '--automatic'], 2)).out, /deferred/)
  assert.doesNotMatch((await run(manual, 2, { UPDATE_FAIL: 'busy' })).log, /drain|inspect/)
  assert.doesNotMatch((await run(manual, 1, { UPDATE_FAIL: 'offline' })).log, /drain/)
  const rollback = await run(manual, 1, { UPDATE_FAIL: 'restore' })
  // Check the copy before removal and the source before reopening writes.
  assert.match(
    rollback.log,
    /dump[\s\S]*restore\nschema-lock\nschema-lock\noperator\.status\noperator\.restart/,
  )
  assert.doesNotMatch(rollback.log, /operator\.(?:verified|migrate)|^stop$/m)
  assert.equal(existsSync(marker), false)
  assert.match(readFileSync(join(home, 'instance.json'), 'utf8'), /1\.0\.9/)
  assert.match((await run(manual, 1)).err, /new archive/)
  const fresh = archive + '-fresh'
  const installed = await run(manual.map((arg) => (arg === archive ? fresh : arg)))
  assertInstalled(installed.log)
  assert.match(installed.out, /installed/)
  assert.match((await run(check)).out, /current/)
  const current = preview((await run([...check, '--notify'])).log)
  assert.ok(current.status === 'current' && current.current === '1.0.10')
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

await test('one scheduled controller installs consecutive signed patches with independent verified backups', async (t) => {
  const { run, check, apply, home, archive, recover, marker, publishFollowup, lab, caller } =
    await installation(t, 'caddy')
  const selected = { CF_UPDATE_POLICY: 'patch', CF_UPDATE_WINDOW_UTC: maintenance() }
  const automatic = [...apply, '--automatic']
  const first = await run(automatic, 0, selected)
  assert.match(first.out, /installed/)
  const active = publishFollowup()
  const secondArchive = archive + '-next'
  const args = automatic.map((item) => (item === archive ? secondArchive : item))
  assert.match((await run(check, 0, selected)).out, /available/)
  {
    await using lock = await lockInstallation(home)
    assert.ok(lock.listening)
    assert.match((await run(args, 1, selected)).err, /Another local command/)
  }
  assert.doesNotMatch((await run(args, 2, { ...selected, UPDATE_FAIL: 'drift' })).log, /drain|dump/)
  const second = await run(args, 0, selected)
  assert.match(second.out, /installed/)
  const settings = readFileSync(join(home, 'instance.json'), 'utf8')
  assert.match(settings, /1\.0\.11/)
  assert.doesNotMatch(settings, /siteCrawl/)
  assert.equal(readFileSync(installedBundle(home), 'utf8'), sourceDigest(join(active, 'dist')))
  assert.match((await run(check)).out, /current/)
  const snapshot = ['snapshot', '--directory', dirname(archive), '--key', recover]
  const timed = await run(snapshot, 0, { CF_RELEASE_EVIDENCE: lab.proof }, caller, false)
  assert.match(timed.out, /"sourceVersion":"1\.0\.11"/)
  for (const result of [first, second]) assertInstalled(result.log)
  await using before = await unlock(archive, recover, home)
  await using after = await unlock(secondArchive, recover, home)
  assert.equal(before.info.version, '1.0.9')
  assert.equal(after.info.version, '1.0.10')
  assert.notEqual(before.fingerprint, after.fingerprint)
  assert.equal(existsSync(marker), false)
})

await test('the scheduled backup uses the installed controller and its proof after a channel update', async (t) => {
  const { run, check, manual, home, archive, recover, caller, lab } = await installation(t, 'caddy')
  const start = { CF_RELEASE_EVIDENCE: lab.proof }
  const directory = join(dirname(archive), 'snapshots')
  mkdirSync(directory, { mode: 0o700 })
  const snapshot = ['snapshot', '--directory', directory, '--key', recover]
  assert.match((await run(snapshot, 0, start, caller, false)).out, /"sourceVersion":"1\.0\.9"/)
  await run(check, 0, start)
  await run(manual, 0, start)
  const file = archive + '-live'
  const params = ['--archive', file, '--key', recover]
  const save = ['backup', ...params]
  const verify = ['verify-backup', ...params]
  const held = await run(save, 1, { ...start, UPDATE_FAIL: 'source-hold' }, caller, false)
  assert.match(held.err, /Reconcile pending agent/)
  assert.doesNotMatch(held.log, /dump|operator\.backup\n/)
  assert.ok(!existsSync(file))
  const saved = await run(save, 0, start, caller, false)
  assert.match(saved.out, /"version":"1\.0\.10"/)
  assert.doesNotMatch(saved.log, /restore/)
  const failed = await run(verify, 1, { ...start, UPDATE_FAIL: 'restore' })
  assert.match(failed.log, /restore[\s\S]*operator\.backup_failed/)
  assert.doesNotMatch(failed.log, /operator\.verified/)
  const blocked = await run(verify, 1, { ...start, UPDATE_FAIL: 'copy-hold' })
  assert.match(blocked.err, /Reconcile pending agent/)
  assert.match(blocked.log, /restore[\s\S]*operator\.backup_failed/)
  assert.doesNotMatch(blocked.log, /operator\.verified/)
  const verified = await run(verify, 0, { CF_RELEASE_EVIDENCE: undefined }, caller, false)
  assert.match(verified.out, /"sourceVersion":"1\.0\.10"/)
  assert.doesNotMatch(verified.log, /dump/)
  const timed = await run(snapshot, 0, start, caller, false)
  assert.match(timed.log, /dump[\s\S]*restore[\s\S]*operator\.verified/)
  assert.match(timed.out, /"sourceVersion":"1\.0\.10"/)
  assert.equal(readdirSync(directory).length, 2)
  const restore = ['restore', ...params, '--origin', 'https://test.example', '--mode', 'caddy']
  assert.match((await run(restore, 1, start)).err, /Restore using the matching package/)
  const missingKey = await run(snapshot, 1, { ...start, CF_RELEASE_PUBLIC_KEY: undefined })
  assert.match(missingKey.err, /verified controller/)
  assert.doesNotMatch(missingKey.log, /operator|inspect|dump|restore/)
  {
    await using lock = await lockInstallation(home)
    assert.ok(lock.listening)
    assert.match((await run(snapshot, 1, start)).err, /Another local command/)
  }
  const receipt = installedBundle(home)
  writeFileSync(receipt, '0'.repeat(64))
  for (const command of [save, verify, snapshot]) {
    const denied = await run(command, 1, start)
    assert.match(denied.err, /verified controller/)
    assert.doesNotMatch(denied.log, /operator|inspect|dump|restore/)
  }
  assert.equal(readdirSync(directory).length, 2)
})

await test('a delegated backup cannot leave its release evidence in the caller', async () => {
  const before = process.env.CF_RELEASE_EVIDENCE
  await withReleaseEvidence('starter', async () => {
    await assert.rejects(
      withReleaseEvidence('active', () => {
        assert.equal(process.env.CF_RELEASE_EVIDENCE, 'active')
        return Promise.reject(new Error('Verification failed'))
      }),
      /Verification failed/,
    )
    assert.equal(process.env.CF_RELEASE_EVIDENCE, 'starter')
  })
  assert.equal(process.env.CF_RELEASE_EVIDENCE, before)
})
