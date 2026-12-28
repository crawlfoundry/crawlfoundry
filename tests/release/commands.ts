import { AutomaticBackup } from '@crawlfoundry/contracts/session'
import { setTimeout as wait } from 'node:timers/promises'
import { archiveName } from '../../deploy/backup-files.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, chownSync, mkdirSync, statSync, readFileSync } from 'node:fs'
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

// The parent stays private. A non-root container traverses only the mounted fixture,
// even on a host where the operator runs the installer with umask 077.
export function fixtureDirectory(path: string) {
  mkdirSync(path)
  chmodSync(path, 0o755)
}

// Both backup and backup-export write as the image user, including in a root-run lab.
function backupDirectory(path: string) {
  mkdirSync(path, { mode: 0o700 })
  if (process.getuid?.() === 0) chownSync(path, 1000, 1000)
}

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

export async function verifiedAutomaticArchive(
  id: string,
  home: string,
  read: () => Promise<unknown>,
  request: () => Promise<void>,
  cli: (action: string, args: string[]) => string,
) {
  const container = id + '-backup-1'
  assert.equal(docker('inspect', '--format', '{{.HostConfig.ReadonlyRootfs}}', container), 'true')
  assert.equal(
    docker(
      'inspect',
      '--format',
      '{{range $name, $network := .NetworkSettings.Networks}}{{$name}}{{end}}',
      container,
    ),
    id + '_state',
  )
  assert.doesNotMatch(
    docker('inspect', '--format', '{{range .Mounts}}{{println .Destination}}{{end}}', container),
    /docker\.sock|secrets\/postgres|var\/lib\/postgresql/,
  )
  assert.equal(
    docker(
      'exec',
      '-u',
      'postgres',
      id + '-postgres-1',
      'psql',
      '-XAt',
      '-d',
      'crawl',
      '-c',
      "SELECT rolbypassrls AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication) AND has_table_privilege('cf_backup','auth.user','SELECT') AND NOT has_table_privilege('cf_backup','app.installation','UPDATE,INSERT,DELETE') FROM pg_roles WHERE rolname='cf_backup'",
    ),
    't',
  )
  const second = join(home, 'second')
  backupDirectory(second)
  cli('backup-auto', ['--disable'])
  assert.equal(AutomaticBackup.parse(await read()).state, 'off')
  cli('backup-auto', ['--directory', second])
  assert.equal(AutomaticBackup.parse(await read()).second, true)
  const before = Date.now()
  await request()
  for (let n = 0; n < 180; n++) {
    await wait(2000)
    const status = AutomaticBackup.parse(await read())
    if (status.state === 'failed' && !status.requested) throw new Error('Automatic backup failed')
    if (status.state !== 'ok' || !status.backupAt || status.backupAt < before) continue
    assert.ok(
      status.verifiedAt && status.verifiedAt >= status.backupAt && status.count > 0 && status.bytes > 0,
    )
    if (status.copyState === 'waiting') continue
    assert.equal(status.copyState, 'ok')
    assert.equal(status.copyReason, null)
    const dir = join(home, 'automatic')
    backupDirectory(dir)
    cli('backup-export', ['--directory', dir])
    cli('backup-export', ['--directory', dir])
    const file = join(dir, archiveName(id, status.backupAt))
    assert.ok(statSync(file).size > 0)
    assert.deepEqual(readFileSync(file), readFileSync(join(second, archiveName(id, status.backupAt))))
    cli('verify-backup', ['--archive', file])
    return file
  }
  throw new Error('Automatic backup did not finish')
}
