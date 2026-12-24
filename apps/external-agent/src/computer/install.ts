import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, createWriteStream } from 'node:fs'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { entryOf, fileOf, folderOf, pathOf } from './catalog.ts'
import type { ProgramId } from './protocol.ts'

export type InstallReason = 'not_released' | 'download' | 'digest' | 'archive'
export type Install =
  { state: 'missing' | 'loading' | 'ready' } | { state: 'failed'; reason: InstallReason }
class InstallFault extends Error {
  readonly reason: InstallReason
  constructor(reason: InstallReason) {
    super('Program was not installed')
    this.reason = reason
  }
}

async function unpack(archive: string, args: string[], target?: string) {
  const tar = spawn('tar', args, { stdio: ['pipe', target ? 'pipe' : 'ignore', 'ignore'] })
  const closed = once(tar, 'close')
  await Promise.all([
    pipeline(createReadStream(archive), tar.stdin!),
    target && pipeline(tar.stdout!, createWriteStream(target)),
  ])
  const [code] = (await closed) as [number | null]
  if (code !== 0) throw new InstallFault('archive')
}

// Loads the official file, unchanged, and keeps it only if its digest matches.
export async function installProgram(program: ProgramId, loading: () => void): Promise<Install> {
  const entry = entryOf(program)
  const folder = folderOf(program, entry)
  const file = fileOf(entry)
  if (!file?.digest) return { state: 'failed', reason: 'not_released' }
  try {
    const known = await readFile(folder + '/verified', 'utf8').catch(() => '')
    if (known === file.digest) return { state: 'ready' }
    loading()
    await rm(folder, { recursive: true, force: true })
    await mkdir(folder, { recursive: true })
    const response = await fetch(file.url, { signal: AbortSignal.timeout(900_000) })
    if (!response.ok || !response.body) throw new InstallFault('download')
    const [algorithm = '', expected] = file.digest.split(':')
    const hash = createHash(algorithm)
    let size = 0
    const measure = new Transform({
      transform(chunk: Buffer, _, next) {
        size += chunk.length
        hash.update(chunk)
        next(size > 600_000_000 ? new InstallFault('download') : null, chunk)
      },
    })
    const loaded = folder + '/loaded'
    const target = pathOf(program, entry)
    await pipeline(response.body, measure, createWriteStream(loaded))
    if (hash.digest('hex') !== expected) throw new InstallFault('digest')
    if (file.kind === 'file') await rename(loaded, target)
    else {
      if (file.kind === 'tgz') await unpack(loaded, ['-xzO', '--', file.entry], target)
      else
        await unpack(loaded, [
          '-xz',
          '-C',
          folder,
          '--strip-components=1',
          '--no-same-permissions',
          '--',
          'package/package.json',
          'package/bundle',
        ])
      await rm(loaded)
    }
    await chmod(target, 0o555)
    await writeFile(folder + '/verified', file.digest)
    return { state: 'ready' }
  } catch (error) {
    await rm(folder, { recursive: true, force: true })
    return { state: 'failed', reason: error instanceof InstallFault ? error.reason : 'download' }
  }
}
