import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { unlock } from '../../deploy/archive.ts'

async function interrupt(
  tool: string,
  source: string,
  request: { args: string[]; env: NodeJS.ProcessEnv },
  checkpoint: 'migrate' | 'start',
  preparing?: () => void,
) {
  const state = join(source, 'update.json')
  const child = spawn(process.execPath, [tool, ...request.args, '--home', source], {
    env: { ...process.env, ...request.env },
    windowsHide: true,
    stdio: 'ignore',
    timeout: 1200000,
  })
  const stopped = once(child, 'exit')
  const deadline = Date.now() + 1000 * 1000
  try {
    let tested = false
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null || Date.now() > deadline)
        throw new Error('Interrupted upgrade checkpoint not reached')
      if (existsSync(state)) {
        const { phase } = z.object({ phase: z.string() }).parse(JSON.parse(readFileSync(state, 'utf8')))
        if (phase === 'prepare' && !tested && preparing) {
          preparing()
          tested = true
        }
        if (phase === checkpoint) {
          if (preparing) assert.ok(tested)
          assert.ok(child.kill('SIGKILL'))
          await stopped
          assert.equal(child.signalCode, 'SIGKILL')
          assert.ok(existsSync(state))
          return state
        }
      }
      await wait(10)
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await stopped
  }
}

export async function interruptUpdate(
  tool: string,
  source: string,
  args: string[],
  cli: (dir: string, action: string, args: string[], options: { status: number }) => string,
) {
  const state = await interrupt(tool, source, { args: ['update', ...args], env: {} }, 'migrate', () => {
    cli(source, 'update', args, { status: 1 })
    cli(source, 'snapshot', ['--directory', dirname(source)], { status: 1 })
  })
  const wrong = join(dirname(source), 'wrong.key')
  writeFileSync(wrong, randomBytes(32).toString('hex'), { mode: 0o600 })
  cli(source, 'update', [...args, '--key', wrong], { status: 1 })
  assert.ok(existsSync(state))
  cli(source, 'start', [], { status: 1 })
}

// The target has committed the migration and changed instance.json. A
// rollback must restore the verified predecessor, never start its old image
// with the new database or substitute an earlier healthy backup.
export async function interruptAfterMigration(
  tool: string,
  source: string,
  request: { args: string[]; env: NodeJS.ProcessEnv },
  archive: string,
  key: string,
  version: string,
) {
  const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'))
  const instance = z.object({ id: z.string(), epoch: z.uuid(), version: z.string() })
  const path = join(source, 'instance.json')
  const before = instance.parse(read(path))
  assert.notEqual(before.version, version)
  const state = await interrupt(tool, source, request, 'start')
  const journal = z
    .object({
      phase: z.literal('start'),
      path: z.literal(archive),
      before: instance,
      after: instance,
      fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
      bundle: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
    })
    .parse(read(state))
  assert.deepEqual(journal.before, before)
  assert.deepEqual(journal.after, { ...before, version })
  assert.deepEqual(instance.parse(read(path)), journal.after)
  if (request.args[0] === 'apply-channel') assert.ok(journal.bundle)
  await using snapshot = await unlock(archive, key, source)
  assert.equal(snapshot.fingerprint, journal.fingerprint)
  assert.equal(snapshot.info.version, before.version)
  assert.equal(snapshot.info.source, before.id)
  return journal.fingerprint
}
