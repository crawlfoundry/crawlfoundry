import { randomBytes } from 'node:crypto'
import { mkdirSync, existsSync, readFileSync, realpathSync, lstatSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { compose, connectSide, psql, type Installation } from './config.ts'
import { atomicFile, localFile } from './files.ts'
import { execute, release } from './docker.ts'
import { configureBackup, trackingRead } from './backup-role.ts'
import { keyFrom, type Snapshot } from './archive.ts'
export const defaultKey = (i: Installation) => join(dirname(i.home), 'recovery', i.id + '.key')

export function databaseSnapshot(i: Installation, schema: unknown, at: number): Snapshot {
  const side = connectSide(i)
  return {
    version: i.version,
    schema: z.int().positive().parse(schema),
    source: i.id,
    at,
    ...(i.agentKeyMode ? { agentKeyMode: i.agentKeyMode } : {}),
    ...(i.cloud ? { cloud: true } : {}),
    ...(side ? { connectSide: side } : {}),
    ...(i.tracking ? { tracking: { id: i.tracking.id, version: i.tracking.version } } : {}),
  }
}

const settings = (i: Installation) => join(i.home, 'backups.json')
const path = z
  .string()
  .min(2)
  .max(1024)
  .regex(/^[^\r\n,$]+$/)
const options = z.strictObject({ disabled: z.boolean(), directory: path.optional() })
const supported = (i: Installation) =>
  i.version === release.version && release.migrations.some((m) => m.name === 'automatic_backups.sql')

export async function provisionBackupKey(i: Installation, key: string) {
  const value = await keyFrom(key)
  if (!existsSync(defaultKey(i))) localFileWithParent(defaultKey(i), value.toString('hex') + '\n')
  const file = join(i.home, 'secrets', 'backup-key')
  const current = await keyFrom(defaultKey(i))
  if (!existsSync(file)) localFile(file, current.toString('hex') + '\n', 0o444)
  else if (readFileSync(file, 'utf8').trim() !== current.toString('hex'))
    throw new Error('Review the recovery key before enabling backups')
}

function localFileWithParent(file: string, value: string) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  localFile(file, value)
}

export function optionalBackup(action: () => void) {
  try {
    action()
  } catch {
    console.warn(
      'Automatic backups unavailable. Check the recovery key and storage, then run start again.',
    )
  }
}

export function startBackups(i: Installation) {
  optionalBackup(() => launch(i))
}

export function backupSettings(i: Installation) {
  if (!supported(i)) return
  return existsSync(settings(i))
    ? options.parse(JSON.parse(readFileSync(settings(i), 'utf8')))
    : { disabled: false, directory: undefined }
}

function launch(i: Installation) {
  const config = backupSettings(i)
  if (!config || i.tracking?.state === 'preparing') return
  const { disabled, directory } = config
  if (disabled) {
    psql(i, [configureBackup(undefined, false)])
    return
  }
  const secret = join(i.home, 'secrets')
  const key = join(secret, 'backup-key')
  const password = randomBytes(32).toString('hex')
  const profile = databaseSnapshot(i, release.schema, Date.now())
  atomicFile(
    join(secret, 'backup-profile'),
    JSON.stringify({ profile, epoch: i.epoch, second: !!directory }),
    0o444,
  )
  atomicFile(join(secret, 'backup-password'), password + '\n', 0o444)
  psql(i, [
    configureBackup(password, !!directory),
    ...(i.tracking ? ['\\connect cf_umami', trackingRead] : []),
  ])
  const args = ['--profile', 'backup', 'up', '-d', '--no-deps', '--force-recreate', 'backup']
  let failure: 'key' | 'export' = 'key'
  try {
    if (!existsSync(key)) throw new Error('Missing recovery key')
    failure = 'export'
    if (directory) {
      try {
        if (destination(i, directory) !== directory) throw new Error('Unexpected backup location')
        const file = join(i.home, 'backup-copy.yaml')
        const volume = {
          type: 'bind',
          source: directory,
          target: '/var/lib/cf-copy',
          bind: { create_host_path: false },
        }
        atomicFile(file, JSON.stringify({ services: { backup: { volumes: [volume] } } }))
        compose(i, ['-f', file, ...args])
        return
      } catch {
        console.warn(
          'Second location unavailable. Reconnect it and run start again. Local backups continue.',
        )
        optionalBackup(() =>
          psql(i, [
            `UPDATE app.installation SET backup_state=backup_state||
 jsonb_build_object('copyFailed',true,'notice','copy','failedAt',floor(extract(epoch FROM statement_timestamp())*1000))
 WHERE enabled AND NOT paused AND backup_state->>'mode'='on';`,
          ]),
        )
      }
    }
    compose(i, args)
  } catch {
    psql(i, [
      `WITH marked AS (
 UPDATE app.installation SET backup_reason='${failure}',backup_state=backup_state||
 jsonb_build_object('notice','${failure}','failedAt',floor(extract(epoch FROM statement_timestamp())*1000))
 WHERE enabled AND NOT paused RETURNING backup_state)
 INSERT INTO app.system_event(at,event) SELECT (backup_state->>'failedAt')::bigint,'backup_failed' FROM marked;`,
    ])
    throw new Error('Cannot start automatic backups')
  }
}

// The controller holds the installation lock. Wait for the in-flight restore check
// before changing the schema, credentials or identity, or taking a manual dump.
export function stopBackups(i: Installation, beforeStop?: () => void) {
  if (!existsSync(join(i.home, 'secrets', 'backup-profile'))) return false
  const args = ['--profile', 'backup']
  if (!compose(i, [...args, 'ps', '-q', 'backup'])) return false
  beforeStop?.()
  compose(i, [...args, 'stop', '--timeout', '300', 'backup'])
  return true
}

function destination(i: Installation, folder: string) {
  if (!folder.trim()) throw new Error('Choose a separate backup folder')
  const host = path.parse(resolve(folder))
  const target = process.env.CRAWLFOUNDRY_IMAGE ? host : realpathSync(host)
  if (!process.env.CRAWLFOUNDRY_IMAGE && !lstatSync(target).isDirectory())
    throw new Error('Choose a directory for the archives')
  if (dirname(target) === target) throw new Error('Choose a separate backup folder')
  for (const folder of [i.home, dirname(defaultKey(i))]) {
    const root = resolve(folder)
    if (target === root || target.startsWith(root + sep) || root.startsWith(target + sep))
      throw new Error('Use a separate backup folder')
  }
  return target
}

export function changeBackups(i: Installation, disabled: boolean, directory?: string) {
  if (!supported(i) || !compose(i, ['ps', '-q', '--status', 'running', 'app']))
    throw new Error('Start the matching installation first')
  if (disabled && directory !== undefined)
    throw new Error('Choose a directory or disable automatic backups')
  const value = options.parse({
    disabled,
    directory: directory === undefined ? undefined : destination(i, directory),
  })
  stopBackups(i)
  atomicFile(settings(i), JSON.stringify(value))
  launch(i)
}

export function exportBackups(i: Installation, folder: string) {
  const directory = destination(i, folder)
  const volume = i.id + '_backups'
  execute(['volume', 'inspect', '--format', '{{.Name}}', volume])
  return execute(
    [
      'run',
      '--rm',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--memory=256m',
      '--pids-limit=32',
      '--mount',
      'type=volume,source=' + volume + ',target=/archives,readonly',
      '--mount',
      'type=bind,source=' + directory + ',target=/export',
      i.images.CF_APP_IMAGE,
      'src/backup.mjs',
      'export',
      i.id,
    ],
    { wait: 3600000 },
  )
}
