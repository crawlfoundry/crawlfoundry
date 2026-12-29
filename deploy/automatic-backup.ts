import { spawn } from 'node:child_process'
import { link, lstat, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { logEvent } from '@crawlfoundry/core/log'
import { z } from 'zod'
import { FutureArchive, type BackupFailure } from '@crawlfoundry/contracts/session'
import { assetManifest, keyFrom, unlock, type Snapshot } from './archive.ts'
import { captureDump, dumpArgs, sealDatabases } from './dump.ts'
import { backupBlocker, withSnapshots, type Totals } from './backup-counts.ts'
import { syncParent } from './files.ts'
import {
  archiveName,
  inventory,
  cleanInterrupted,
  exportArchive,
  prune,
  requireSpace,
  spaceNeeded,
  nextNight,
} from './backup-files.ts'

export type Archive = Awaited<ReturnType<typeof unlock>>
export type Plan = {
  profile: Snapshot
  epoch: string
  host: string
  port: number
  database: string
  password: string
  bin: string
  folder: string
  second?: string
  scratch: string
  key: string
  assets: string
  shutdownGraceMs?: number
  prepare?: () => Promise<void>
  requireSpace?: typeof requireSpace
  verify: (archive: Archive, totals: Totals, signal: AbortSignal) => Promise<void>
  startDump?: (args: string[], signal: AbortSignal) => ReturnType<typeof captureDump>
}

const state = z.strictObject({
  running: z.boolean(),
  due: z.boolean(),
  now: z.coerce.number().int().positive(),
  copy: z.coerce.number().int().positive().nullable(),
  warning: z.enum(['archive', 'future']).nullable(),
  future: z.array(FutureArchive),
})
async function inspect(db: Client, plan: Plan) {
  const row: unknown = (
    await db.query(
      `SELECT coalesce((s->>'running')::boolean,false) AS running,
 s ? 'requested' OR (s->>'next')::bigint<=ms OR (s->>'next')::bigint>ms+172800000 AS due,
 CASE WHEN (s->>'copyNext')::bigint<=ms OR (s->>'copyNext')::bigint>ms+172800000
   THEN s->>'at' END AS copy, s->>'warning' AS warning,ms AS now,
 coalesce(s->'futureFiles','[]'::jsonb) AS future
 FROM app.installation,LATERAL (SELECT backup_state AS s,
 floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS ms) p
 WHERE epoch=$1 AND enabled AND NOT paused AND operator_id IS NOT NULL AND s->>'mode'='on'`,
      [plan.epoch],
    )
  ).rows[0]
  return row ? state.parse(row) : null
}
async function report(
  db: Client,
  plan: Plan,
  phase: 'beat' | 'start' | 'verified' | 'failed' | 'copied' | 'copy' | 'future',
  at?: number,
  detail?: BackupFailure | { file: string },
) {
  const files = phase === 'verified' ? await inventory(plan.folder, plan.profile.source) : undefined
  const next = files ? nextNight(Date.now()) : null
  const result = await db.query<{ ok: boolean }>(
    'SELECT app.backup_report($1,$2,$3,$4,$5,$6,$7) AS ok',
    [
      plan.epoch,
      phase,
      next,
      at,
      typeof detail === 'object' ? detail.file : detail,
      files?.times.length,
      files?.bytes,
    ],
  )
  return result.rows[0]?.ok === true
}

function connection({ database, host, port, password }: Plan) {
  return { user: 'cf_backup', database, host, port, password, connectionTimeoutMillis: 10000 }
}

async function dump(plan: Plan, path: string, at: number, signal: AbortSignal) {
  const { host, port, password, bin, database } = plan
  return withSnapshots(connection(plan), !!plan.profile.tracking, signal, async (snapshot) => {
    const dir = await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'cf-backup-'))
    const pass = join(dir, 'backup.pass')
    try {
      await writeFile(pass, host + ':' + String(port) + ':*:cf_backup:' + password + '\n', {
        mode: 0o600,
        flag: 'wx',
      })
      await sealDatabases(path, plan.key, plan.assets, { ...plan.profile, at }, (name) => {
        signal.throwIfAborted()
        const [, ...args] = dumpArgs(name, 'cf_backup', name === 'crawl' ? database : name)
        args.push('--snapshot=' + snapshot(name), '--lock-wait-timeout=5s')
        if (plan.startDump) return plan.startDump(args, signal)
        const child = spawn(join(bin, 'pg_dump'), args, {
          env: { ...pgEnvironment(), PGPASSFILE: pass, PGHOST: host, PGPORT: String(port) },
          windowsHide: true,
          signal,
        })
        child.stderr.resume()
        return captureDump(child)
      })
    } finally {
      await unlink(pass).catch(() => undefined)
      await rmdir(dir)
    }
  })
}
export function pgEnvironment() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => /^(PATH|SystemRoot|WINDIR|TEMP|TMP|LANG)$/i.test(key)),
  )
}

// Budget 5 MiB/s end to end across export, decryption, restore, table scans and copying.
const bytesPerHour = 5 * 1048576 * 3600
const maxHours = 19
export function backupTimeout(bytes: number) {
  const hour = 3600000
  return Math.min(maxHours * hour, Math.max(2 * hour, Math.ceil((bytes * hour) / bytesPerHour)))
}

type Size = { bytes: number; largest: number }
async function databaseSize(db: Client, plan: Plan) {
  const disk = await db.query(
    `SELECT pg_database_size(current_database())+CASE WHEN $1 THEN pg_database_size('cf_umami') ELSE 0 END AS bytes,
       coalesce(max(relpages),0)::bigint * current_setting('block_size')::bigint AS largest
     FROM pg_class WHERE relkind='i' AND relpersistence<>'t'`,
    [!!plan.profile.tracking],
  )
  return z
    .object({
      bytes: z.coerce.number().int().positive(),
      largest: z.coerce.number().int().nonnegative(),
    })
    .parse(disk.rows[0])
}

async function checkSpace(plan: Plan, size: Size, previousSize?: number) {
  const assets = previousSize
    ? 0
    : (await assetManifest(plan.assets)).reduce((sum, item) => sum + item.bytes, 0)
  const need = spaceNeeded(size.bytes, assets, previousSize || undefined, size.largest)
  await (plan.requireSpace ?? requireSpace)([
    [plan.folder, need.archive],
    [plan.scratch, need.check],
  ])
}

type Warning = 'archive' | { file: string } | undefined

// Remember the name before any space check or pruning, even if this run fails.
async function reviewDates(db: Client, plan: Plan, folder: string, now: number, future: Set<string>) {
  const { source } = plan.profile
  const { times } = await inventory(folder, source)
  let warning: { file: string } | undefined
  let last = 0
  for (const time of times) {
    const file = archiveName(source, time)
    if (time > now && !future.has(file)) {
      if (!(await report(db, plan, 'future', undefined, { file }))) throw new Error('Backup inactive')
      future.add(file)
    }
    if (future.has(file)) warning = { file }
    else last = Math.max(last, time)
  }
  return { last, warning, times }
}

async function previous(
  db: Client,
  plan: Plan,
  now: number,
  size: Size,
  signal: AbortSignal,
  future: Set<string>,
) {
  const { folder, profile, key, scratch } = plan
  const dates = await reviewDates(db, plan, folder, now, future)
  const { last } = dates
  const file = join(folder, archiveName(profile.source, last))
  let at = now
  while (dates.times.includes(at) || future.has(archiveName(profile.source, at))) at--
  let warning: Warning = dates.warning
  await checkSpace(plan, size, last ? (await lstat(file)).size : undefined)
  if (last) {
    try {
      await using archive = await unlock(file, key, scratch, signal)
      if (archive.info.source !== profile.source || archive.info.at !== last)
        throw new Error('Unexpected archive source')
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof Error && 'code' in error && error.code === 'ENOSPC') throw error
      await checkSpace(plan, size)
      warning = 'archive'
    }
  }
  return { warning, at }
}

export class CheckStartFailure extends Error {}

type Result =
  { ok: true; at: number; warning: Warning; protect: boolean } | { ok: false; reason: BackupFailure }

export async function createBackup(
  db: Client,
  plan: Plan,
  now: number,
  signal: AbortSignal,
  size?: Size,
  future = new Set<string>(),
): Promise<Result> {
  const {
    folder,
    profile: { source },
    key,
    scratch,
  } = plan
  let pending: string | undefined
  let reason: BackupFailure = 'export'
  try {
    const disk = size ?? (await databaseSize(db, plan))
    if (disk.bytes > maxHours * bytesPerHour) return { ok: false, reason: 'too_large' }
    const blocker = await backupBlocker(db)
    if (blocker) return { ok: false, reason: blocker }
    reason = 'key'
    await keyFrom(key)
    signal.throwIfAborted()
    reason = 'check_start'
    await plan.prepare?.()
    reason = 'space'
    await cleanInterrupted(folder, source, now)
    const known = future.size
    const { warning, at } = await previous(db, plan, now, disk, signal, future)
    signal.throwIfAborted()
    // Preserve the first warning run. A future date must not suspend retention indefinitely.
    const protect = warning === 'archive' || future.size > known
    reason = 'export'
    const name = archiveName(source, at)
    pending = join(folder, name + '.pending')
    const totals = await dump(plan, pending, at, signal)
    if (typeof totals === 'string') return { ok: false, reason: totals }
    reason = 'restore'
    {
      await using archive = await unlock(pending, key, scratch, signal)
      if (archive.info.source !== source || archive.info.at !== at) throw new Error('Unexpected archive')
      signal.throwIfAborted()
      await plan.verify(archive, totals, signal)
    }
    signal.throwIfAborted()
    reason = 'export'
    await link(pending, join(folder, name))
    syncParent(pending)
    if (!protect) await prune(folder, source, now, future)
    return { ok: true, at, warning, protect }
  } catch (error) {
    if (signal.aborted) reason = 'interrupted'
    else if (error instanceof Error && 'code' in error && error.code === 'ENOSPC') reason = 'space'
    else if (error instanceof CheckStartFailure) reason = 'check_start'
    if (reason === 'check_start' || reason === 'restore')
      logEvent('error', 'backup.verification_failed', { code: reason, family: 'operator' })
    return { ok: false, reason }
  } finally {
    if (pending) await unlink(pending).catch(() => undefined)
  }
}

async function copy(
  db: Client,
  plan: Plan,
  at: number,
  now: number,
  protect: boolean,
  signal: AbortSignal,
  future: Set<string>,
) {
  const {
    second,
    folder,
    profile: { source },
  } = plan
  if (!second) return false
  const name = archiveName(source, at)
  try {
    await cleanInterrupted(second, source, now)
    const { warning } = await reviewDates(db, plan, second, now, future)
    await exportArchive(join(folder, name), join(second, name), signal)
    signal.throwIfAborted()
    if (!protect) await prune(second, source, now, future)
    return warning ?? true
  } catch {
    return false
  }
}

export async function tick(plan: Plan, limit?: number, shutdown?: AbortSignal) {
  if (shutdown?.aborted) return
  const db = new Client({ ...connection(plan), query_timeout: 30000 })
  db.on('error', () => undefined)
  const controller = new AbortController()
  const { signal } = controller
  let grace: NodeJS.Timeout | undefined
  const stop = () => {
    if (plan.shutdownGraceMs) grace = setTimeout(() => controller.abort(), plan.shutdownGraceMs).unref()
    else controller.abort()
  }
  const timeout = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('Backup timed out')), { once: true })
  })
  timeout.catch(() => undefined)
  let phase: 'failed' | 'copy' | undefined
  let at: number | undefined
  try {
    await db.connect()
    if (
      !(
        await db.query<{ held: boolean }>(
          "SELECT pg_try_advisory_lock(hashtextextended('cf.automatic_backup',0)) AS held",
        )
      ).rows[0]?.held
    )
      return
    const status = await inspect(db, plan)
    if (!status) return
    if (status.running) {
      await report(db, plan, 'failed', status.now, 'interrupted')
      return
    }
    if (!status.due && !status.copy) {
      await report(db, plan, 'beat')
      return
    }
    if (shutdown?.aborted) return
    const size = await databaseSize(db, plan)
    if (shutdown?.aborted) return
    // A planned stop can drain the current job. Deadlines and failed heartbeats still abort it.
    shutdown?.addEventListener('abort', stop, { once: true })
    const future = new Set(status.future)
    using timer = setTimeout(() => controller.abort(), limit ?? backupTimeout(size.bytes))
    using beat = setInterval(() => {
      void report(db, plan, 'beat').catch(() => controller.abort())
    }, 30000)
    void timer
    void beat
    let protect = status.warning === 'archive'
    if (status.due) {
      if (!(await report(db, plan, 'start'))) return
      phase = 'failed'
      const result = await Promise.race([
        createBackup(db, plan, status.now, signal, size, future),
        timeout,
      ])
      if (!result.ok) {
        await report(db, plan, 'failed', status.now, result.reason)
        if (!status.copy || signal.aborted) return
        at = status.copy
      } else {
        at = result.at
        protect = result.protect
        if (!(await Promise.race([report(db, plan, 'verified', at, result.warning), timeout]))) return
      }
    } else at = status.copy ?? undefined
    // The verified report already queued this copy. Leave it for the next start.
    if (plan.second && at && !shutdown?.aborted) {
      phase = 'copy'
      const copied = await Promise.race([
        copy(db, plan, at, status.now, protect, signal, future),
        timeout,
      ])
      const warning = typeof copied === 'object' ? copied : undefined
      await report(db, plan, copied ? 'copied' : 'copy', at, warning)
    }
  } catch (error) {
    if (!phase) throw error
    await report(db, plan, phase, at, 'interrupted')
  } finally {
    shutdown?.removeEventListener('abort', stop)
    clearTimeout(grace)
    await db.end()
  }
}

export async function daily(
  plan: Plan,
  signal: AbortSignal,
  sleep: (ms: number) => Promise<void> = (ms) => delay(ms, undefined, { signal }),
) {
  while (!signal.aborted) {
    try {
      await tick(plan, undefined, signal)
    } catch {
      console.warn('Automatic backup service unavailable. Retrying.')
    }
    if (!signal.aborted) await sleep(20000).catch(() => undefined)
  }
}
