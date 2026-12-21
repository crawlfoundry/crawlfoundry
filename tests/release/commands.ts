import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function call(
  bin: string,
  args: string[],
  options: { status?: number; input?: string; cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  const run = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: 1200000,
    ...(options.input ? { input: options.input } : {}),
    cwd: options.cwd ?? process.cwd(),
    env: { ...process.env, ...options.env },
  })
  if (run.status !== (options.status ?? 0)) {
    const name = bin === process.execPath ? args[1] : bin + ' ' + (args[0] ?? '')
    // Only print the CLI's sanitized error. Never dump a subprocess transcript.
    if (bin === process.execPath)
      console.error(
        run.stderr
          .split('\n')
          .find((line) => line && !line.startsWith('Using a local source build'))
          ?.replace(/[A-Za-z0-9_-]{30,}/g, '[omitted]')
          .slice(0, 120),
      )
    throw new Error('Unexpected exit for ' + name + ': ' + String(run.status))
  }
  return run.stdout.trim()
}
export const docker = (...args: string[]) => call('docker', args)

// A successful health check or a matching label cannot prove that Docker
// received changed files with the same name, length and timestamp.
export function checkEntrypoints(id: string, controller: string) {
  for (const service of ['app', 'worker', 'browser']) {
    const file = join(dirname(controller), 'images', service, 'src', 'main.mjs')
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
    const actual = docker('exec', id + '-' + service + '-1', 'sha256sum', 'src/main.mjs')
    assert.equal(actual, digest + '  src/main.mjs', 'Wrong bundle in ' + service)
  }
}

// Reproduce a terminated Docker client without racing the actual upgrade.
export function checkOperatorSlot(
  { id, epoch }: { id: string; epoch: string },
  revoke: (status: number) => void,
) {
  const image = docker('inspect', '--format', '{{.Image}}', id + '-app-1')
  for (const owner of [randomUUID(), epoch]) {
    const handle = docker(
      'create',
      '--rm',
      '--pull',
      'never',
      '--network',
      id + '_state',
      '--name',
      id + '-operator',
      '--label',
      'io.crawlfoundry.operator-epoch=' + owner,
      image,
      'src/operator.mjs',
    )
    assert.match(handle, /^[a-f0-9]{64}$/)
    try {
      revoke(owner === epoch ? 0 : 1)
      const found = docker('ps', '-aq', '--no-trunc', '--filter', 'id=' + handle)
      assert.equal(found, owner === epoch ? '' : handle)
    } finally {
      if (docker('ps', '-aq', '--no-trunc', '--filter', 'id=' + handle) === handle)
        docker('container', 'rm', handle)
    }
  }
}
