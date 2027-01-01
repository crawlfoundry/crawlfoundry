import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { runSide } from './old-process.ts'

const source = process.env.CF_OLD_SOURCE

await test(
  'Connect across releases',
  {
    skip: source
      ? false
      : 'Set CF_OLD_SOURCE to the extracted 0.0.5 or 0.0.6 source with linked node_modules',
  },
  async (suite) => {
    assert.ok(source)
    const cwd = await realpath(source)
    assert.notEqual(cwd, await realpath(process.cwd()))
    const { version } = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8')) as {
      version: string
    }
    assert.ok(version === '0.0.5' || version === '0.0.6')
    const directions = version === '0.0.6' ? ['installation', 'relay'] : ['installation']
    for (const old of directions) {
      await suite.test(`${version} ${old} against current source`, async () => {
        // Each tree computes its own migration fingerprint and uses its own test database.
        const env: NodeJS.ProcessEnv = {}
        for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG'])
          env[key] = process.env[key]
        const child = fork(new URL('./old-process.ts', import.meta.url), [old], {
          cwd,
          env,
          execArgv: [],
          timeout: 300_000,
        })
        const exited = once(child, 'exit') as Promise<[number | null]>
        try {
          await runSide(old === 'relay', child)
          const [code] = await exited
          assert.equal(code, 0)
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill()
        }
      })
    }
  },
)
