import { execFile, spawn } from 'node:child_process'
import { lstat, realpath, rm } from 'node:fs/promises'
import { checkCounts, type Totals } from './backup-counts.ts'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client, type ClientConfig } from 'pg'
import { recoveryCheckSql } from '@crawlfoundry/database/recovery-check'
import { restoreDump } from './dump.ts'
import { CheckStartFailure, pgEnvironment, type Archive } from './automatic-backup.ts'

export async function checkRestored(
  config: ClientConfig,
  archive: Archive,
  epoch: string,
  totals: Totals,
  signal: AbortSignal,
) {
  await checkConnection(config, signal, async (db) => {
    const result = await db.query<{ recovery: string }>(
      `SELECT (${recoveryCheckSql}) AS recovery FROM app.installation
 WHERE enabled AND NOT paused AND epoch=$1 AND operator_id IS NOT NULL AND (SELECT count(*) FROM cf_schema.change)=$2`,
      [epoch, archive.info.schema],
    )
    await checkCounts(db, totals.crawl)
    if (result.rows[0]?.recovery !== 'ok') throw new Error('Unusable restore point')
  })
}

async function checkConnection(
  config: ClientConfig,
  signal: AbortSignal,
  check: (db: Client) => Promise<void>,
) {
  signal.throwIfAborted()
  const db = new Client(config)
  db.on('error', () => undefined)
  const cancel = () => void db.end().catch(() => undefined)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await db.connect()
    await check(db)
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!signal.aborted) await db.end()
  }
}

const run = promisify(execFile)
const roles = [
  'cf_app',
  'cf_auth',
  'cf_worker',
  'cf_migrate',
  'cf_agent',
  'cf_backup',
  'cf_umami_owner',
  'cf_umami',
]
async function restore(
  archive: Archive,
  bin: string,
  host: string,
  epoch: string,
  totals: Totals,
  signal: AbortSignal,
  onStart: () => void,
) {
  const local = { host, user: 'postgres', port: 5432 }
  const start = ([, ...args]: string[]) => {
    const child = spawn(join(bin, 'pg_restore'), args, {
      env: { ...pgEnvironment(), PGHOST: host },
      signal,
    })
    child.once('spawn', onStart)
    child.stderr.resume()
    return child
  }
  await checkConnection({ ...local, database: 'postgres' }, signal, async (admin) => {
    for (const name of roles) {
      if (!(await admin.query('SELECT FROM pg_roles WHERE rolname=$1', [name])).rowCount)
        await admin.query('CREATE ROLE ' + name + ' NOLOGIN')
    }
    await admin.query('CREATE DATABASE crawl OWNER cf_migrate TEMPLATE template0')
    await restoreDump('crawl', archive.database(), start)
    await checkRestored({ ...local, database: 'crawl' }, archive, epoch, totals, signal)
    const tracking = archive.tracking
    if (tracking) {
      await admin.query('CREATE DATABASE cf_umami OWNER cf_umami_owner TEMPLATE template0')
      await restoreDump('cf_umami', tracking(), start)
      await checkConnection({ ...local, database: 'cf_umami' }, signal, async (db) => {
        if (!totals.cf_umami) throw new Error('Missing tracking counts')
        await checkCounts(db, totals.cf_umami)
        if (
          !(await db.query('SELECT FROM public."user" WHERE user_id=$1', [archive.info.tracking?.id]))
            .rowCount
        )
          throw new Error('Tracking identity mismatch')
      })
    }
  })
}

export const checkOptions =
  " -c listen_addresses='' -c jit=off -c shared_buffers=32MB -c max_connections=12" +
  ' -c max_locks_per_transaction=256 -c max_wal_size=256MB -c log_min_error_statement=panic'

// Only the private verification volume in the backup container may be reset.
export async function resetCheck(scratch: string) {
  if (scratch !== '/var/lib/cf-check' || (await realpath(scratch)) !== scratch)
    throw new Error('Unexpected verification directory')
  const data = join(scratch, 'data')
  const info = await lstat(data).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  })
  if (info) {
    if (
      !info.isDirectory() ||
      (await realpath(data)) !== data ||
      info.dev !== (await lstat(scratch)).dev
    )
      throw new Error('Unexpected verification cluster')
    await rm(data, { recursive: true })
  }
}

export const initOptions = [
  '-U',
  'postgres',
  '--auth-local=trust',
  '--auth-host=scram-sha-256',
  '--locale=C',
  '-E',
  'UTF8',
]

// The verification server has no TCP listener. Only its private socket accepts connections.
export async function verifyDocker(
  archive: Archive,
  bin: string,
  scratch: string,
  epoch: string,
  totals: Totals,
  signal: AbortSignal,
) {
  const data = join(scratch, 'data')
  const env = pgEnvironment()
  signal.throwIfAborted()
  const ctl = join(bin, 'pg_ctl')
  const options = '-k ' + scratch + checkOptions
  let started = false
  try {
    await run(join(bin, 'initdb'), ['-D', data, ...initOptions], { env, signal })
    await run(ctl, ['-D', data, '-o', options, '-l', '/dev/null', '-w', 'start'], { env })
    try {
      signal.throwIfAborted()
      await restore(archive, bin, scratch, epoch, totals, signal, () => {
        started = true
      })
    } finally {
      await run(ctl, ['-D', data, '-m', 'fast', '-w', 'stop'], { env })
      await resetCheck(scratch)
    }
  } catch (error) {
    if (
      started ||
      signal.aborted ||
      (error instanceof Error && 'code' in error && error.code === 'ENOSPC')
    )
      throw error
    throw new CheckStartFailure()
  }
}
