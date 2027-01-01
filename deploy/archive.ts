import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { syncParent } from './files.ts'
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rmdir,
  unlink,
  writeFile,
  type FileHandle,
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { TrackingIdentity } from './tracking.ts'

const marker = Buffer.from('CRAWL-FB1\n')
const pairMarker = Buffer.from('CRAWL-FB2\n')
const headerSize = marker.length + 12
const tagSize = 16
const checksum = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const filename = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.(?:m?js|css|woff2|svg|png)$/)
const reference = z.strictObject({
  name: filename,
  bytes: z
    .int()
    .nonnegative()
    .max(64 * 1024 * 1024),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})
export const metadata = z.strictObject({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  schema: z.int().positive(),
  source: z.string().regex(/^cf[a-f0-9]{16}$/),
  at: z.int().positive(),
  agentKeyMode: z.literal('isolated').optional(),
  cloud: z.literal(true).optional(),
  connectSide: z.enum(['local', 'cloud']).optional(),
  tracking: TrackingIdentity.optional(),
})
const manifest = metadata.extend({ files: z.array(reference).max(8192) })
export type Snapshot = z.infer<typeof metadata>

export async function keyFrom(path: string) {
  const info = await lstat(path)
  // Folders shared by Docker Desktop report the same open mode for every file.
  const modes = process.platform !== 'win32' && !process.env.CRAWLFOUNDRY_DESKTOP
  if (!info.isFile() || info.size > 66 || (modes && (info.mode & 0o077) !== 0))
    throw new Error('Use an owner-only recovery key')
  const value = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse((await readFile(path, 'utf8')).trim())
  return Buffer.from(value, 'hex')
}
export async function makeKey(path: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 })
}
export async function ensureKey(path: string) {
  try {
    await makeKey(path)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    await keyFrom(path)
  }
}
async function take(handle: FileHandle, size: number, at: number) {
  const out = Buffer.alloc(size)
  let done = 0
  while (done < size) {
    const read = await handle.read(out, done, size - done, at + done)
    if (!read.bytesRead) throw new Error('Incomplete backup')
    done += read.bytesRead
  }
  return out
}

export async function assetManifest(assets: string) {
  const files = []
  for (const entry of await readdir(assets, { withFileTypes: true })) {
    if (!entry.isFile()) throw new Error('Unexpected public asset')
    const name = filename.parse(entry.name)
    const source = join(assets, name)
    const stat = await lstat(source)
    if (stat.size > 64 * 1024 * 1024) throw new Error('Oversized public asset')
    const bytes = await readFile(source)
    files.push({ name, bytes: bytes.length, sha256: checksum(bytes) })
  }
  return files.sort((a, b) => (a.name < b.name ? -1 : a.name === b.name ? 0 : 1))
}

export async function seal(
  file: string,
  keyfile: string,
  assets: string,
  metadataValue: Snapshot,
  database: Readable,
  finished: Promise<void>,
  tracking?: { database: Readable; finished: Promise<void> },
  remember?: (token: string) => void,
) {
  if (dirname(resolve(file)) === dirname(resolve(keyfile)))
    throw new Error('Keep the recovery key separate from archives')
  const key = await keyFrom(keyfile)
  const files = await assetManifest(assets)
  const info = manifest.parse({ ...metadataValue, files })
  if (!!info.tracking !== !!tracking) throw new Error('Missing database or tracking identity')
  const data = Buffer.from(JSON.stringify(info))
  if (data.length > 2 ** 21) throw new Error('Asset manifest too large')
  const size = Buffer.alloc(4)
  size.writeUInt32BE(data.length)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const format = tracking ? pairMarker : marker
  cipher.setAAD(format)
  async function* dump(stream: Readable, done: Promise<void>) {
    let bytes = 0
    for await (const part of stream) {
      if (!Buffer.isBuffer(part)) throw new Error('Expected binary database output')
      bytes += part.length
      yield cipher.update(part)
    }
    await done
    if (bytes < 5) throw new Error('Empty database backup')
    return bytes
  }
  async function* encrypted() {
    yield format
    yield iv
    yield cipher.update(size)
    yield cipher.update(data)
    for (const entry of info.files) {
      const bytes = await readFile(join(assets, entry.name))
      if (checksum(bytes) !== entry.sha256) throw new Error('Assets changed during backup')
      yield cipher.update(bytes)
    }
    const bytes = yield* dump(database, finished)
    if (tracking) {
      yield* dump(tracking.database, tracking.finished)
      // An authenticated footer lets both pg_dump streams stay bounded in memory.
      const length = Buffer.alloc(8)
      length.writeBigUInt64BE(BigInt(bytes))
      yield cipher.update(length)
    }
    yield cipher.final()
    yield cipher.getAuthTag()
  }
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const token = randomBytes(8).toString('hex')
  const partial = file + '.' + token + '.partial'
  const writer = createWriteStream(partial, { flags: 'wx', mode: 0o600, flush: true })
  let owned = false
  writer.once('open', () => {
    owned = true
    try {
      remember?.(token)
    } catch {
      writer.destroy(new Error('Cannot record the pending archive'))
    }
  })
  try {
    await pipeline(Readable.from(encrypted()), writer)
    await link(partial, file)
    syncParent(file)
  } finally {
    if (owned) await unlink(partial).catch(() => undefined)
  }
  return info
}

export async function unlock(file: string, keyfile: string, parent: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const key = await keyFrom(keyfile)
  const temp = await mkdtemp(join(parent, '.cf-restore-'))
  const clear = join(temp, 'dump')
  const source = await open(clear, 'wx+', 0o600)
  const dispose = () => source.close()
  try {
    await unlink(clear)
    await rmdir(temp)
    await using archive = await open(file, 'r')
    const stat = await archive.stat()
    if (!stat.isFile() || stat.size <= headerSize + tagSize + 9) throw new Error('Incomplete archive')
    const header = await take(archive, headerSize, 0)
    const format = header.subarray(0, marker.length)
    const pair = format.equals(pairMarker)
    if (!pair && !format.equals(marker)) throw new Error('Unknown archive version')
    const decrypt = createDecipheriv('aes-256-gcm', key, header.subarray(marker.length))
    decrypt.setAAD(format)
    const tag = await take(archive, tagSize, stat.size - tagSize)
    const fingerprint = createHash('sha256').update(header)
    decrypt.setAuthTag(tag)
    // No bytes are parsed or sent to the database before the complete authentication tag verifies.
    const end = stat.size - tagSize
    for (let start = headerSize; start < end; start += 131072) {
      signal?.throwIfAborted()
      const chunk = await take(archive, Math.min(131072, end - start), start)
      fingerprint.update(chunk)
      await source.writeFile(decrypt.update(chunk))
    }
    await source.writeFile(decrypt.final())
    const size = (await take(source, 4, 0)).readUInt32BE()
    if (size > 2 ** 21) throw new Error('Asset manifest too large')
    const info = manifest.parse(JSON.parse((await take(source, size, 4)).toString('utf8')))
    if (pair !== !!info.tracking) throw new Error('Unexpected tracking identity')
    let offset = 4 + size
    const seen = new Set<string>()
    for (const entry of info.files) {
      signal?.throwIfAborted()
      if (seen.has(entry.name) || checksum(await take(source, entry.bytes, offset)) !== entry.sha256)
        throw new Error('Invalid asset')
      seen.add(entry.name)
      offset += entry.bytes
    }
    const limit = end - headerSize - (pair ? 8 : 0)
    const split = pair ? offset + Number((await take(source, 8, limit)).readBigUInt64BE()) : limit
    if (!Number.isSafeInteger(split) || split < offset + 5 || (pair && split > limit - 5))
      throw new Error('Invalid database lengths')
    for (const start of pair ? [offset, split] : [offset]) {
      if (!(await take(source, 5, start)).equals(Buffer.from('PGDMP')))
        throw new Error('Missing PostgreSQL archive')
    }
    async function* stream(first: number, last: number) {
      for (let start = first; start < last; start += 131072) {
        signal?.throwIfAborted()
        yield await take(source, Math.min(131072, last - start), start)
      }
    }
    return {
      info,
      fingerprint: fingerprint.update(tag).digest('hex'),
      database: () => Readable.from(stream(offset, split)),
      tracking: pair ? () => Readable.from(stream(split, limit)) : undefined,
      async restoreAssets(to: string) {
        await mkdir(to, { recursive: true, mode: 0o700 })
        let cursor = 4 + size
        for (const entry of info.files) {
          const data = await take(source, entry.bytes, cursor)
          if (checksum(data) !== entry.sha256) throw new Error('Unexpected asset')
          const path = join(to, entry.name)
          try {
            await writeFile(path, data, { flag: 'wx', mode: 0o644 })
            if (process.platform !== 'win32') await chmod(path, 0o644)
          } catch (e) {
            if (
              !(e instanceof Error && 'code' in e && e.code === 'EEXIST') ||
              !(await lstat(path)).isFile() ||
              checksum(await readFile(path)) !== entry.sha256
            )
              throw e
          }
          cursor += entry.bytes
        }
      },
      [Symbol.asyncDispose]: dispose,
    }
  } catch (e) {
    await dispose()
    throw e
  }
}
