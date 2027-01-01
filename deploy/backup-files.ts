import { createReadStream, createWriteStream } from 'node:fs'
import { link, lstat, readdir, stat, statfs, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createHash, randomUUID } from 'node:crypto'
import { syncParent } from './files.ts'

const day = 86400000
export function nextNight(now: number) {
  const today = Math.floor(now / day) * day + 2 * 3600000
  return today > now ? today : today + day
}

export function expired(times: number[]) {
  const days = new Set<number>(),
    weeks = new Set<number>()
  return [...times]
    .sort((a, b) => b - a)
    .filter((t) => {
      const date = Math.floor(t / day)
      const week = Math.floor((date + 3) / 7)
      if (days.has(date)) return true
      days.add(date)
      if (days.size <= 7) return false
      if (weeks.size >= 4 || weeks.has(week)) return true
      weeks.add(week)
      return false
    })
}

export const archiveName = (source: string, at: number) => source + '-auto-' + String(at) + '.cfb'
export async function inventory(folder: string, source: string) {
  const times: number[] = []
  let bytes = 0
  for (const file of await readdir(folder, { withFileTypes: true })) {
    const match = /^(cf[a-f0-9]{16})-auto-(\d{13})\.cfb$/.exec(file.name)
    if (!file.isFile() || !match || match[1] !== source) continue
    times.push(Number(match[2]))
    bytes += (await lstat(join(folder, file.name))).size
  }
  return { times, bytes }
}

export async function cleanInterrupted(folder: string, source: string, now = Date.now()) {
  for (const file of await readdir(folder, { withFileTypes: true })) {
    const match =
      /^(cf[a-f0-9]{16})-auto-(\d{13})\.cfb\.(?:(pending)(?:\.[a-f0-9]{16}\.partial)?|[a-f0-9-]{36}\.partial)$/.exec(
        file.name,
      )
    if (file.isFile() && match?.[1] === source && (match[3] || Number(match[2]) <= now))
      await unlink(join(folder, file.name))
  }
}

export function spaceNeeded(database: number, assets: number, previous?: number, largestIndex = 0) {
  const archive = previous ?? database + assets
  // Index builds can spill a full sort to disk. Allow for stale or missing estimates.
  const reserve = Math.max(512 * 1048576, Math.ceil(database / 10), largestIndex)
  return { archive, check: archive + database + reserve }
}

export function checkFreeSpace(available: number, required: number) {
  if (Number.isSafeInteger(required) && required > 0 && available >= required) return
  const need = Math.ceil(required / 1048576)
  const free = Math.floor(available / 1048576)
  throw new Error(
    process.env.CRAWLFOUNDRY_UPDATE_LANG === 'de'
      ? 'Zu wenig Speicherplatz. Du brauchst ' + need + ' MiB, frei sind ' + free + ' MiB.'
      : 'Insufficient free space. You need ' + need + ' MiB, with ' + free + ' MiB available.',
  )
}

export async function requireSpace(allocations: [string, number][]) {
  const used = new Map<number, { folder: string; total: number }>()
  for (const [folder, bytes] of allocations) {
    const { dev } = await stat(folder)
    used.set(dev, { folder, total: bytes + (used.get(dev)?.total ?? 0) })
  }
  for (const { folder, total } of used.values()) {
    const { bavail, bsize } = await statfs(folder)
    checkFreeSpace(bavail * bsize, total + 64 * 1048576)
  }
}

export async function prune(folder: string, source: string, now: number, future: Set<string>) {
  const { times } = await inventory(folder, source)
  const eligible = times.filter((time) => time <= now && !future.has(archiveName(source, time)))
  for (const at of expired(eligible)) await unlink(join(folder, archiveName(source, at)))
}

async function digest(file: string, signal?: AbortSignal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { signal })) {
    if (!Buffer.isBuffer(chunk)) throw new Error('Expected binary archive')
    hash.update(chunk)
  }
  return hash.digest('hex')
}
export async function exportArchive(file: string, target: string, signal?: AbortSignal) {
  const source = await lstat(file)
  if (!source.isFile()) throw new Error('Expected regular archive')
  const { size } = source
  const existing = await lstat(target).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  })
  if (existing) {
    if (
      !existing.isFile() ||
      existing.size !== size ||
      (await digest(file, signal)) !== (await digest(target, signal))
    )
      throw new Error('Different backup at destination')
    return
  }
  await requireSpace([[dirname(target), size]])
  await copyArchive(file, target, signal)
}

export async function copyArchive(file: string, target: string, signal?: AbortSignal) {
  const partial = target + '.' + randomUUID() + '.partial'
  try {
    await pipeline(
      createReadStream(file),
      createWriteStream(partial, { flags: 'wx', mode: 0o600, flush: true }),
      { signal },
    )
    if ((await digest(file, signal)) !== (await digest(partial, signal)))
      throw new Error('Archive copy mismatch')
    signal?.throwIfAborted()
    await link(partial, target)
    syncParent(target)
  } finally {
    await unlink(partial).catch(() => undefined)
  }
}
