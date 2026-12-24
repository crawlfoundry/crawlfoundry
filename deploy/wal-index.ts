// An operator-provisioned encrypted filesystem holds the physical database and
// WAL. Keep its confirmation key elsewhere. No entry grants permission to resume.
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { assetManifest, keyFrom, metadata } from './archive.ts'
import { recordFile } from './files.ts'

const hex = z.string().regex(/^[0-9a-f]{64}$/)
const segment = z.string().regex(/^[A-F0-9]{24}$/)
export const pointName = z.string().regex(/^cf_[a-f0-9]{32}$/)
export const newPoint = () => 'cf_' + randomUUID().replaceAll('-', '')
export const series = z.strictObject({
  version: z.literal(1),
  receiver: hex,
  system: z.string().regex(/^\d{1,20}$/),
  epoch: z.uuid(),
  image: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  snapshot: metadata,
  files: hex,
  manifest: hex,
  first: segment,
})
export type Series = z.infer<typeof series>
export const point = z.strictObject({
  name: pointName,
  at: z.int().positive(),
  lsn: z.string().regex(/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/),
  through: segment,
  hash: hex,
  previous: pointName.nullable(),
})
export type Point = z.infer<typeof point>

export async function filesIn(path: string) {
  return createHash('sha256')
    .update(JSON.stringify(await assetManifest(path)))
    .digest('hex')
}

// The packaged engine uses 16 MiB WAL segments. Refuse a different timeline,
// a missing interval or a chain too large to validate in one bounded operation.
export function walFiles(first: string, last: string, skipFirst = false) {
  const timeline = segment.parse(first).slice(0, 8)
  const position = (name: string) => {
    if (!segment.parse(name).startsWith(timeline) || name.slice(16, 22) !== '000000')
      throw new Error('Expected contiguous WAL from one timeline')
    return parseInt(name.slice(8, 16) + name.slice(22), 16)
  }
  const start = position(first) + Number(skipFirst)
  const count = position(last) - start + 1
  if (count < 1 || count > 2048) throw new Error('Start a new WAL series')
  const format = (n: number, size: number) => n.toString(16).toUpperCase().padStart(size, '0')
  return Array.from({ length: count }, (_, index) => {
    const n = start + index
    return timeline + format(Math.floor(n / 256), 8) + format(n % 256, 8) + '.gz'
  })
}

export async function vaultPath(raw: string, excluded: string[], fresh = false) {
  const path = resolve(raw)
  const root = fresh ? dirname(path) : path
  const info = await lstat(root)
  if (
    process.platform !== 'linux' ||
    !/^\/[a-zA-Z0-9_./-]+$/.test(path) ||
    !info.isDirectory() ||
    (await realpath(root)) !== root ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o077) !== 0 ||
    excluded.some((item) => {
      const name = resolve(item)
      return path === name || path.startsWith(name + sep) || name.startsWith(path + sep)
    })
  )
    throw new Error('Use a separate private, encrypted Linux vault')
  return path
}

export async function vaultIndex(path: string, keyFile: string) {
  const key = await keyFrom(keyFile)
  const signature = (entry: string, text: string) =>
    createHmac('sha256', key)
      .update('crawl-foundry/wal/1/' + entry + '\n')
      .update(text)
      .digest()
  async function load<T>(name: string, shape: z.ZodType<T>): Promise<T> {
    const file = join(path, name)
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > 16384) throw new Error('Invalid WAL record')
    const value = await readFile(file, 'utf8')
    const text = value.slice(65)
    const supplied = Buffer.from(hex.parse(value.slice(0, 64)), 'hex')
    if (value[64] !== '\n' || !timingSafeEqual(supplied, signature(name, text)))
      throw new Error('WAL record verification failed')
    return shape.parse(JSON.parse(text))
  }
  function save(name: string, value: unknown, replace = false) {
    const text = JSON.stringify(value)
    const file = join(path, name)
    recordFile(file, signature(name, text).toString('hex') + '\n' + text, replace)
  }
  const entry = (base: Series, name: string) => base.receiver + '-' + pointName.parse(name)
  return {
    create: (info: Series) => save('series', series.parse(info)),
    base: () => load('series', series),
    get: (base: Series, name: string) => load(entry(base, name), point),
    latest: (base: Series) => load(base.receiver + '-latest', pointName),
    record(base: Series, value: Point) {
      save(entry(base, value.name), point.parse(value))
      save(base.receiver + '-latest', value.name, true)
    },
  }
}
export type Index = Awaited<ReturnType<typeof vaultIndex>>

// A mark covers only the interval since the last mark. Walk backwards so a
// missing predecessor cannot turn a tail into an apparently complete stream.
export type Interval = { files: string[]; hash: string }
export async function checkIntervals(
  index: Pick<Index, 'get'>,
  base: Series,
  target: Point,
  check: (batch: Interval[]) => void,
  headOnly = false,
) {
  let batch: Interval[] = []
  let count = 0
  let current: Point | null = target
  while (current) {
    const previous: Point | null = current.previous ? await index.get(base, current.previous) : null
    if (previous && (previous.name !== current.previous || previous.at >= current.at))
      throw new Error('Invalid WAL history')
    const files = walFiles(previous?.through ?? base.first, current.through, !!previous)
    // Keep Docker arguments bounded even with months of small marks.
    if (count && count + files.length > 2048) {
      check(batch)
      count = 0
      batch = []
    }
    batch.push({ files, hash: current.hash })
    count += files.length
    if (headOnly) break
    current = previous
  }
  check(batch)
}
