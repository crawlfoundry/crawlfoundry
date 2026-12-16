import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { checkProviderFiles, compose, configure, rendererRuntime, type Installation } from './config.ts'
import { checkTrackingContainer, execute, release, trackingImage } from './docker.ts'
import { atomicFile } from './files.ts'
import {
  type Tracking,
  type TrackingIdentity,
  accountsSql,
  checkTrackingSql,
  clusterSql,
  migrationSql,
  trackingKeys,
  trackingSecret,
} from './tracking.ts'

function sql(i: Installation, database: 'crawl' | 'cf_umami', input: string) {
  compose(
    i,
    [
      'exec',
      '-T',
      '-u',
      'postgres',
      'postgres',
      'psql',
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      database,
    ],
    input + '\n',
  )
}
function save(i: Installation, tracking: Tracking) {
  const { home, ...stored } = i
  configure(home, { ...stored, tracking })
  return { ...i, tracking }
}

function checkNetwork(i: Installation) {
  const state = execute([
    'network',
    'inspect',
    '--format',
    '{{.Driver}} {{.Internal}} {{index .Labels "com.docker.compose.project"}}',
    i.id + '_state',
  ])
  if (state !== 'bridge true ' + i.id) throw new Error('Review the internal database network')
}

export function prepareTrackingDatabase(i: Installation, profile: Tracking) {
  sql(i, 'crawl', clusterSql(profile))
}

export function quarantineTracking(i: Installation, identity: TrackingIdentity) {
  sql(i, 'cf_umami', accountsSql(identity.id))
  sql(i, 'cf_umami', checkTrackingSql(identity.id, false))
  save(i, { ...identity, state: 'disabled' })
}

function migrate(i: Installation, image: string) {
  const key = trackingSecret()
  try {
    sql(i, 'crawl', migrationSql(key))
    execute(
      [
        'run',
        '--rm',
        '--pull',
        'never',
        '-i',
        '--log-driver',
        'none',
        '--network',
        i.id + '_state',
        '--read-only',
        '--user',
        '1001:1001',
        '--tmpfs',
        '/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--pids-limit',
        '96',
        '--memory',
        '768m',
        '--mount',
        'type=bind,source=' +
          join(i.home, 'tracking-runtime.mjs') +
          ',target=/run/tracking.mjs,readonly',
        '-e',
        'HOME=/tmp',
        '-e',
        'DISABLE_TELEMETRY=1',
        '-e',
        'DISABLE_UPDATES=1',
        '-e',
        'CHECKPOINT_DISABLE=1',
        '-e',
        'DO_NOT_TRACK=1',
        '--entrypoint',
        'node',
        image,
        '/run/tracking.mjs',
        'migrate',
      ],
      { input: key, wait: 300000 },
    )
  } finally {
    sql(i, 'crawl', migrationSql())
  }
}

function credential(i: Installation, name: 'tracking' | 'umami') {
  return join(i.home, 'secrets', name)
}

function startApp(i: Installation) {
  compose(rendererRuntime(i), ['up', '-d', '--wait', '--wait-timeout', '420', '--no-deps', 'app'])
}

function disable(i: Installation, profile: Tracking, running: boolean) {
  compose(i, ['stop', '--timeout', '45', 'app', 'umami'])
  compose(i, ['rm', '-f', 'umami'])
  const stopped = !compose(i, ['ps', '-q', '--status', 'running', 'postgres'])
  if (stopped) compose(i, ['up', '-d', '--wait', '--wait-timeout', '390', 'postgres'])
  try {
    prepareTrackingDatabase(i, profile)
  } finally {
    if (stopped) compose(i, ['stop', '--timeout', '45', 'postgres'])
  }
  const next = save(i, { ...profile, state: 'disabled' })
  for (const name of ['umami', 'tracking'] as const) {
    const file = credential(i, name)
    if (existsSync(file)) unlinkSync(file)
  }
  if (running) startApp(next)
}

// Check the pinned image and the isolated DB before starting the HTTP server.
// The serve command never runs a migration or installs a default user.
export function checkTracking(i: Installation) {
  if (i.tracking?.state !== 'enabled') return
  trackingImage(true)
  checkNetwork(i)
  sql(i, 'cf_umami', checkTrackingSql(i.tracking.id))
}

export function verifyTracking(i: Installation) {
  if (i.tracking?.state !== 'enabled') return
  const id = z
    .string()
    .regex(/^[0-9a-f]{12,64}$/)
    .parse(compose(i, ['ps', '-q', '--status', 'running', 'umami']))
  checkTrackingContainer(id, i.id + '_state')
  const path = credential(i, 'tracking')
  const file = lstatSync(path)
  if (!file.isFile() || file.size > 16384) throw new Error('Review the tracking login')
  let password: string
  try {
    password = z
      .strictObject({
        id: z.literal(i.tracking.id),
        epoch: z.literal(i.epoch),
        origin: z.literal(i.origin),
        password: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .parse(JSON.parse(readFileSync(path, 'utf8'))).password
  } catch {
    throw new Error('Review the tracking login')
  }
  // Send the account secret only to the exact container just inspected.
  execute(['exec', '-i', id, 'node', '/run/tracking.mjs', 'verify'], { input: password, wait: 45000 })
}

function startTracking(i: Installation, rollback?: () => void) {
  let phase = 'configuration'
  try {
    checkProviderFiles(i)
    checkTracking(i)
    phase = 'container health'
    compose(i, ['up', '-d', '--wait', '--wait-timeout', '240', '--no-deps', 'umami'])
    phase = 'account verification'
    verifyTracking(i)
    phase = 'application restart'
    startApp(i)
  } catch {
    // Surface only the failed step. The underlying error can contain private values.
    rollback?.()
    throw new Error(
      'Tracking did not pass startup checks during ' +
        phase +
        '.' +
        (rollback ? ' The profile was disabled.' : ''),
    )
  }
}

export function setTracking(i: Installation, remove: boolean, offline: boolean) {
  if (remove && (!i.tracking || i.tracking.state === 'disabled')) return
  if (i.version !== release.version) throw new Error('Use the matching installer to configure tracking')
  const running = !!compose(i, ['ps', '-q', '--status', 'running', 'app'])
  if (remove) {
    if (i.tracking?.state !== 'enabled')
      throw new Error('Tracking setup is incomplete and offline. Repeat tracking setup first.')
    disable(i, i.tracking, running)
    return
  }
  if (!running) throw new Error('Start the installation before enabling tracking')
  checkProviderFiles(i)
  checkNetwork(i)
  const image = trackingImage(offline)
  if (i.tracking?.state === 'enabled') {
    startTracking(i)
    return
  }
  const profile: Tracking = i.tracking ?? { version: '3.5.1', id: randomUUID(), state: 'preparing' }
  const active = { ...profile, state: 'enabled' as const }
  checkProviderFiles({ ...i, tracking: active }, true)
  // A retry after interruption uses the same account and never creates another database.
  if (!i.tracking) save(i, profile)
  prepareTrackingDatabase(i, profile)
  migrate(i, image)
  const keys = trackingKeys(profile.id, i.origin, i.epoch)
  for (const name of ['umami', 'tracking'] as const)
    atomicFile(credential(i, name), JSON.stringify(keys[name]) + '\n', 0o444)
  sql(i, 'cf_umami', accountsSql(profile.id, keys))
  const next = save(i, active)
  startTracking(next, () => disable(next, active, running))
}
