import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { developerPostgres, root, runningDeveloper } from '../../tools/postgres.ts'

await test('persistent PostgreSQL allows long recovery and only reconnects to the same ready server', async (t) => {
  const staging = join(root, '.agent-work', 'staging', 'developer-test')
  await fs.mkdir(staging, { recursive: true })
  const parent = await fs.realpath(staging)
  const home = await fs.mkdtemp(join(parent, 'recovery-'))
  const data = join(home, 'data')
  const pidFile = join(data, 'postmaster.pid')
  const spawn = t.mock.method(childProcess, 'spawn')
  const starts = () => spawn.mock.calls.filter(({ arguments: [, args] }) => args.at(-1) === 'start')
  syncBuiltinESMExports()
  try {
    const first = await developerPostgres(home, 'app')
    await first.close()
    assert.equal(starts()[0]?.arguments[2].timeout, 60_000)
    await using detached = await developerPostgres(home)
    assert.equal(detached.epoch, first.epoch)
    const restart = starts()[1]?.arguments
    assert.ok(restart)
    const [, args, options] = restart
    const seconds = Number(args[args.indexOf('-t') + 1])
    assert.ok(seconds >= 300 && seconds <= 600)
    assert.ok(options.timeout && options.timeout > seconds * 1000)

    // Simulate the long sync only on reads. pg_ctl and the final SQL identity
    // check see the actual postmaster. Never write the live PID file.
    const read = fs.readFile
    const ready = await read(pidFile, 'utf8')
    const starting = ready.replace(/ready\s*$/, 'starting\n')
    assert.notEqual(starting, ready)
    const states: (string | Error)[] = []
    let elapsed = 0
    let sync = 218_000
    t.mock.method(performance, 'now', () => elapsed)
    t.mock.method(fs, 'readFile', (...params: Parameters<typeof read>) => {
      if (params[0] !== pidFile || !states.length) return read(...params)
      elapsed += sync
      const state = states.shift()
      return state instanceof Error ? Promise.reject(state) : Promise.resolve(state)
    })
    syncBuiltinESMExports()
    states.push(starting)
    {
      await using resumed = await developerPostgres(home, 'app')
      assert.equal(resumed.epoch, detached.epoch)
      await assert.rejects(developerPostgres(home, 'update'), /already in use/)
    }
    states.push(starting)
    await assert.rejects(runningDeveloper(home), /not ready/)
    const changed = ready.split('\n')
    changed[2] = '1'
    states.push(starting, changed.join('\n'))
    await assert.rejects(developerPostgres(home, 'update'), /changed during recovery/)
    states.push(changed.join('\n'))
    await assert.rejects(developerPostgres(home, 'app'), /already in use or not verified/)
    states.push(starting, new Error('private path'))
    await assert.rejects(developerPostgres(home, 'app'), /Cannot verify local PostgreSQL/)
    states.push(starting.replace('127.0.0.1', '0.0.0.0'))
    await assert.rejects(developerPostgres(home, 'app'), /Unverified/)
    sync = 601_000
    states.push(starting)
    await assert.rejects(developerPostgres(home, 'app'), /Recovery may continue/)
    assert.equal(starts().length, 2)
    assert.equal((await runningDeveloper(home)).epoch, first.epoch)
    assert.equal(await read(pidFile, 'utf8'), ready)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    const actual = await fs.realpath(home)
    assert.ok(
      actual === home && dirname(actual) === parent && actual.startsWith(join(parent, 'recovery-')),
    )
    assert.ok(!(await fs.readdir(data)).includes('postmaster.pid'))
    await fs.rm(actual, { recursive: true, maxRetries: 8, retryDelay: 200 })
  }
})
