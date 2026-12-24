import { randomUUID } from 'node:crypto'
import { chmod, cp, link, lstat, mkdir, realpath, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { unlock } from './archive.ts'
import { beginCapture, requireWalIdle } from './wal-session.ts'
import { syncParent } from './files.ts'
import { assets } from './assets.ts'
import type { Installation } from './config.ts'
import { control } from './control.ts'
import { release, runningImage } from './docker.ts'
import { databaseSnapshot, defaultKey, sealDatabases } from './recovery.ts'
import { live, primary, source, startReceiver, stopReceiver, stopCapture, stored } from './wal-host.ts'
import {
  checkIntervals,
  filesIn,
  newPoint,
  pointName,
  vaultIndex,
  vaultPath,
  walFiles,
  type Index,
  type Point,
  type Series,
} from './wal-index.ts'

const pathArg = z
  .string()
  .min(1)
  .transform((value) => resolve(value))
const shared = { vault: pathArg, key: pathArg.optional() }
const command = z.discriminatedUnion('action', [
  z.strictObject({ ...shared, action: z.literal('wal-start'), confirm: z.literal(true) }),
  z.strictObject({ ...shared, action: z.literal('wal-point') }),
  z.strictObject({ ...shared, action: z.literal('wal-status') }),
  z.strictObject({ ...shared, action: z.literal('wal-stop'), confirm: z.literal(true) }),
])
const output = z.strictObject({ vault: pathArg, key: pathArg, archive: pathArg, point: pointName })
const gap = 5 * 60_000
type Records = ReturnType<typeof stored>
async function directories(root: string) {
  const web = join(root, 'assets')
  const work = join(root, 'postgres')
  for (const name of [web, work, join(work, 'data'), join(work, 'wal')]) {
    if (!(await lstat(name)).isDirectory() || (await realpath(name)) !== name)
      throw new Error('Expected original snapshot directories')
  }
  return { web, work }
}

async function makePoint(
  i: Installation,
  base: Series,
  records: Records,
  index: Index,
  previous: Point | null,
) {
  const name = newPoint()
  const raw = primary(
    i,
    `WITH marker AS MATERIALIZED (
   SELECT pg_create_restore_point('${name}') AS lsn)
   SELECT json_build_object('at',floor(extract(epoch from clock_timestamp())*1000)::bigint,
     'lsn',lsn,'through',pg_walfile_name(lsn)) FROM marker`,
  )
  const marker = z
    .strictObject({
      at: z.int().positive(),
      lsn: z.string(),
      through: z.string().regex(/^[A-F0-9]{24}$/),
    })
    .parse(JSON.parse(raw))
  if (marker.at <= (previous?.at ?? 0) || Math.abs(Date.now() - marker.at) > gap)
    throw new Error('Check the database clock')
  primary(i, 'SELECT pg_switch_wal()')
  await records.complete(marker.through)
  const hash = records.hash(walFiles(previous?.through ?? base.first, marker.through, !!previous))
  const record = { name, ...marker, hash, previous: previous?.name ?? null }
  if (live(i).system !== base.system) throw new Error('Database changed during WAL capture')
  index.record(base, record)
  return { point: name, at: record.at, source: base.snapshot.source }
}

async function start(i: Installation, root: string, index: Index) {
  if (i.version !== release.version || i.tracking?.state === 'preparing')
    throw new Error('Use the active controller after setup')
  const status = control(i, { action: 'status' })
  if (!status.installed || status.paused || status.schema !== release.schema)
    throw new Error('Complete installation before enabling WAL capture')
  requireWalIdle(i.home)
  const { db, image } = source(i)
  await mkdir(root, { mode: 0o700 })
  const work = join(root, 'postgres')
  // Only the private vault's owner can reach this directory on the host.
  // PostgreSQL traverses its read-only bind mount as its own user.
  await mkdir(work, { mode: 0o700 })
  for (const dir of ['data', 'wal']) await mkdir(join(work, dir), { mode: 0o700 })
  await chmod(work, 0o711)
  const web = join(root, 'assets')
  await cp(assets(i), web, { recursive: true, errorOnExist: true, force: false })
  const token = beginCapture(i, root, image)
  try {
    const stream = startReceiver(i, work, image, db, token)
    await stream.base()
    const records = stored(work, image)
    const base: Series = {
      version: 1,
      receiver: stream.receiver,
      system: live(i).system,
      epoch: i.epoch,
      image,
      snapshot: databaseSnapshot(i, status.schema, Date.now()),
      files: await filesIn(web),
      manifest: records.verify(),
      first: records.first(),
    }
    index.create(base)
    return await makePoint(i, base, records, index, null)
  } catch (error) {
    stopCapture(i, root)
    throw error
  }
}

export async function maintainWal(i: Installation, input: unknown) {
  const options = command.parse(input)
  if (options.action === 'wal-stop' && stopCapture(i, options.vault)) return { stopped: true }
  const key = await realpath(options.key ?? defaultKey(i))
  const root = await vaultPath(options.vault, [i.home, key], options.action === 'wal-start')
  const index = await vaultIndex(root, key)
  if (options.action === 'wal-start') return start(i, root, index)
  const base = await index.base()
  if (base.snapshot.source !== i.id || base.epoch !== i.epoch)
    throw new Error('Different installation or epoch')
  if (options.action === 'wal-stop') {
    stopReceiver(base.receiver, base.image)
    return { stopped: true }
  }
  const snapshot = base.snapshot
  if (
    source(i).image !== base.image ||
    !runningImage(base.receiver, base.image) ||
    live(i).system !== base.system ||
    i.version !== release.version ||
    !isDeepStrictEqual(snapshot, databaseSnapshot(i, release.schema, snapshot.at))
  )
    throw new Error('Check the WAL stream and start a fresh base')
  const { work } = await directories(root)
  const records = stored(work, base.image)
  const last = await index.get(base, await index.latest(base))
  await checkIntervals(index, base, last, records.check, options.action === 'wal-point')
  if (options.action === 'wal-point') return makePoint(i, base, records, index, last)
  const ageMs = Date.now() - last.at
  return { point: last.name, at: last.at, ageMs, overdue: ageMs < 0 || ageMs > gap }
}

// No connection to the lost instance. Export a quarantinable logical backup,
// never start the restored application or advance its backup clock here.
export async function exportWal(input: unknown) {
  const options = output.parse(input)
  const key = await realpath(options.key)
  const root = await vaultPath(options.vault, [options.archive, key])
  const index = await vaultIndex(root, key)
  const base = await index.base()
  if (base.snapshot.version !== release.version || base.snapshot.schema !== release.schema)
    throw new Error('Use the controller matching the capture')
  const { web, work } = await directories(root)
  const records = stored(work, base.image)
  const target = await index.get(base, options.point)
  if ((await filesIn(web)) !== base.files || records.verify() !== base.manifest)
    throw new Error('Wrong assets or physical backup')
  await checkIntervals(index, base, target, records.check)
  using replay = await records.replay(base, target)
  const data = { ...base.snapshot, at: target.at }
  // Check before publishing, without replacing an earlier backup.
  const stage = options.archive + '.' + randomUUID() + '.verified'
  await sealDatabases(stage, key, web, data, replay.dump)
  let fingerprint: string
  try {
    replay.check()
    await using check = await unlock(stage, key, root)
    if (
      check.info.source !== data.source ||
      check.info.at !== target.at ||
      (await filesIn(web)) !== base.files
    )
      throw new Error('Check backup identity')
    fingerprint = check.fingerprint
    await link(stage, options.archive)
    syncParent(options.archive)
  } finally {
    await unlink(stage)
  }
  return {
    archive: options.archive,
    source: data.source,
    at: data.at,
    system: base.system,
    point: target.name,
    lsn: target.lsn,
    fingerprint,
  }
}
