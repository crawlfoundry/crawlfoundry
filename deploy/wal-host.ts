// Use the pinned PostgreSQL tools. Only the receiver and base backup have
// access to the primary. Verification and point-in-time replay have no network.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { recoveryCheckSql, requireRecoveryReady } from './backup-readiness.ts'
import { compose, type Installation } from './config.ts'
import { cleanEnv, execute, postgresImageId, runningImage } from './docker.ts'
import { captureDump } from './dump.ts'
import { dumpArgs } from './recovery.ts'
import { endCapture } from './wal-session.ts'
import { pointName, type Interval, type Point, type Series } from './wal-index.ts'

const command = [
  'run',
  '--rm',
  '--pull=never',
  '--read-only',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--pids-limit=96',
  '--memory=1g',
]
const machine = [...command, '--entrypoint=/bin/sh', '--user=postgres']
const offline = [...machine, '--network=none']
const mount = (from: string, to: string, read = true) => [
  '--mount',
  'type=bind,src=' + from + ',dst=' + to + (read ? ',readonly' : ''),
]
const psql = ['psql', '-X', '--no-password', '-qtA', '-v', 'ON_ERROR_STOP=1', '-d', 'crawl', '-c']
const id = z.string().regex(/^[0-9a-f]{64}$/)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const segments = z
  .array(z.string().regex(/^[A-F0-9]{24}\.gz$/))
  .min(1)
  .max(2048)
const observed = z.strictObject({
  system: z.string().regex(/^\d{1,20}$/),
  slot: z.literal('16MB'),
  primary: z.literal(true),
  streaming: z.literal(true),
})
export function source(i: Installation) {
  const db = id.parse(compose(i, ['ps', '-q', 'postgres']))
  const image = postgresImageId(i.images.CF_POSTGRES_IMAGE)
  if (!runningImage(db, image)) throw new Error('Start the original database')
  return { db, image }
}
const application = (i: Installation) => 'cf_wal_' + i.id

export function primary(i: Installation, statement: string) {
  return compose(i, ['exec', '-T', '-u', 'postgres', 'postgres', ...psql, statement])
}
export function live(i: Installation) {
  return observed.parse(
    JSON.parse(
      primary(
        i,
        `SELECT json_build_object(
   'system',system_identifier::text,'slot',current_setting('wal_segment_size'),
   'primary',NOT pg_is_in_recovery(),
   'streaming',(SELECT count(*)=1 FROM pg_stat_replication
    WHERE application_name='${application(i)}' AND state='streaming'
      AND reply_time > now() - interval '90 seconds')) FROM pg_control_system()`,
      ),
    ),
  )
}

const captureLabel = 'io.crawlfoundry.wal'
const owned = (name: string, token: string) => ['--name', name, '--label', captureLabel + '=' + token]

// A detached replay or base copy can outlive an interrupted controller. Use
// the locked owner record, pinned image and original bind, never just a name.
function stopOwned(name: string, token: string, image: string, from: string, to: string) {
  const match = execute([
    'ps',
    '--all',
    '--no-trunc',
    '--filter',
    'name=^/' + name + '$',
    '--format',
    '{{.ID}}',
  ])
  if (!match) return
  const container = id.parse(match)
  const target = execute([
    'container',
    'inspect',
    '--format',
    '{{.Image}}|{{.HostConfig.AutoRemove}}|{{index .Config.Labels "' +
      captureLabel +
      '"}}' +
      '{{range .Mounts}}{{if eq .Destination "' +
      to +
      '"}}|{{.Type}}|{{.Source}}{{end}}{{end}}',
    container,
  ])
  if (target !== [image, 'true', token, 'bind', from].join('|'))
    throw new Error('Check the existing WAL helper and source directory')
  execute(['stop', '--time', '30', container])
}

export function startReceiver(i: Installation, path: string, image: string, db: string, token: string) {
  // Only initialize a newly created empty subdirectory. The receiver can write
  // WAL, but cannot alter the base, its manifest or the operator's recovery key.
  execute([
    ...command,
    '--cap-add=CHOWN',
    '--user=0:0',
    '--network=none',
    '--entrypoint=/bin/sh',
    ...mount(join(path, 'data'), '/base', false),
    ...mount(join(path, 'wal'), '/wal', false),
    image,
    '-ec',
    'chown postgres:postgres /base /wal',
  ])
  const peer = [
    ...machine,
    '--network=container:' + db,
    ...mount(join(i.home, 'secrets', 'postgres'), '/run/secrets/postgres'),
    '-e',
    'PGHOST=127.0.0.1',
    '-e',
    'PGUSER=postgres',
  ]
  // Only the child reads this secret, never the controller or Docker arguments.
  const run = [image, '-ec', 'export PGPASSWORD="$(cat /run/secrets/postgres)"; exec "$@"', 'pg']
  const receiver = id.parse(
    execute([
      ...peer,
      ...mount(join(path, 'wal'), '/out', false),
      '-e',
      'PGAPPNAME=' + application(i),
      ...owned(application(i), token),
      '--detach',
      ...run,
      'pg_receivewal',
      '-n',
      '-w',
      '-D',
      '/out',
      '--synchronous',
      '--compress=gzip',
    ]),
  )
  return {
    receiver,
    async base() {
      await until(
        () => live(i),
        () => exists(receiver),
      )
      execute(
        [
          ...peer,
          ...owned(application(i) + '_base', token),
          ...mount(join(path, 'data'), '/out', false),
          ...run,
          'pg_basebackup',
          '-w',
          '-D',
          '/out',
          '--manifest-checksums=SHA256',
          '-X',
          'stream',
        ],
        { wait: 3600000 },
      )
    },
  }
}

export function stopCapture(i: Installation, vault?: string) {
  return endCapture(i, vault, (token, image, root) => {
    const path = join(root, 'postgres')
    stopOwned(application(i) + '_base', token, image, join(path, 'data'), '/out')
    stopOwned(application(i), token, image, join(path, 'wal'), '/out')
  })
}

export function stopReceiver(receiver: string, image: string) {
  if (!exists(receiver)) return
  if (!runningImage(receiver, image)) throw new Error('Active WAL receiver not found')
  execute(['stop', '--time', '30', receiver])
}

// An auto-removed container is already stopped. Never treat a failed daemon
// call or a different image as a successful cleanup.
function exists(container: string) {
  const match = execute([
    'ps',
    '--all',
    '--no-trunc',
    '--filter',
    'id=' + id.parse(container),
    '--format',
    '{{.ID}}',
  ])
  if (match && match !== container) throw new Error('Unexpected database container')
  return !!match
}

async function until<T>(check: () => T, alive?: () => boolean, timeout = 60000) {
  const end = Date.now() + timeout
  for (;;) {
    try {
      return check()
    } catch (error) {
      if (Date.now() >= end || (alive && !alive())) throw error
      await delay(500)
    }
  }
}
export function stored(path: string, image: string) {
  if (postgresImageId(image) !== image) throw new Error('Wrong database image')
  const read = [...offline, ...mount(path, '/store')]
  function shell(statement: string, args: string[] = [], wait = 300000) {
    return execute([...read, image, '-ec', statement, 'pg', ...args], { wait })
  }
  function hashes(groups: string[][]) {
    // All filenames consist of validated segment numbers with a .gz suffix.
    // The pinned Alpine shell splits each group into plain filenames.
    const args = groups.map((files) => segments.parse(files).join(' '))
    const values = shell(
      'set -fo pipefail; cd /store/wal; for group do set -- $group; for f do test -f "$f" && test ! -L "$f" || exit 1; done; sha256sum "$@" | sha256sum; done',
      args,
      3600000,
    ).split('\n')
    if (values.length !== groups.length) throw new Error('Incomplete WAL check')
    return values.map((line) => digest.parse(line.split(' ')[0]))
  }
  return {
    verify() {
      shell('pg_verifybackup -e /store/data', [], 3600000)
      return digest.parse(shell('sha256sum /store/data/backup_manifest').split(' ')[0])
    },
    first() {
      return z
        .string()
        .regex(/^[A-F0-9]{24}\.gz$/)
        .parse(shell('cd /store/wal; printf "%s\\n" *.gz | LC_ALL=C sort | head -n1'))
        .slice(0, 24)
    },
    hash(files: string[]) {
      return digest.parse(hashes([files])[0])
    },
    check(this: void, batch: Interval[]) {
      const actual = hashes(batch.map((item) => item.files))
      if (batch.some((item, n) => item.hash !== actual[n]))
        throw new Error('WAL gap or changes in storage')
    },
    complete(name: string) {
      return until(() => shell('test -s "/store/wal/$1"', segments.parse([name + '.gz'])))
    },
    async replay(base: Series, target: Point) {
      const session = 'cfreplay-' + createHash('sha256').update(path).digest('hex')
      stopOwned(session, base.receiver, image, path, '/store')
      const container = id.parse(
        execute([
          ...read,
          '--tmpfs',
          '/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777',
          ...owned(session, base.receiver),
          '--detach',
          image,
          '-ec',
          `
        copy=/var/lib/postgresql/copy
        cp -R /store/data "$copy"
        chmod 700 "$copy"
        touch "$copy/recovery.signal"
        exec postgres -D "$copy" -c listen_addresses= -c unix_socket_directories=/tmp \
          -c default_transaction_read_only=on -c shared_preload_libraries= \
          -c restore_command="test -f /store/wal/%f.gz && gzip -dc /store/wal/%f.gz > %p" \
          -c recovery_target_name="$1" -c recovery_target_action=pause \
          -c recovery_target_timeline=current -c hot_standby=on`,
          'pg',
          pointName.parse(target.name),
        ]),
      )
      const args = ['exec', '-u', 'postgres', '-e', 'PGHOST=/tmp', container]
      const check = () => {
        const line = execute([
          ...args,
          ...psql,
          `SELECT system_identifier,pg_is_in_recovery(),
        pg_get_wal_replay_pause_state(),pg_last_wal_replay_lsn() FROM pg_control_system()`,
        ])
        if (line !== [base.system, 't', 'paused', target.lsn].join('|'))
          throw new Error('WAL replay did not reach the requested restore point')
      }
      const close = () => {
        if (exists(container)) execute(['stop', '--time', '30', container])
      }
      try {
        await until(check, () => exists(container), 3600000)
        requireRecoveryReady(execute([...args, ...psql, recoveryCheckSql]))
      } catch (error) {
        close()
        throw error
      }
      return {
        check,
        dump(this: void, database: Parameters<typeof dumpArgs>[0]) {
          const child = spawn('docker', [...args, ...dumpArgs(database)], {
            env: cleanEnv,
            stdio: 'pipe',
          })
          child.stderr.resume()
          return captureDump(child)
        },
        [Symbol.dispose]() {
          close()
        },
      }
    },
  }
}
