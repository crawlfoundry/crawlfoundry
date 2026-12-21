import type { migrate } from '@crawlfoundry/database/migrate'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { files, queueSchema } from '../packages/database/src/history.ts'
import { compactFile, compactLevel } from '../packages/database/src/compact.ts'
import { root } from './postgres.ts'

// Fixed paths only. No database rows, role credentials or source URLs.
// The host supplies the pinned Node dependencies and provisioned roles.
const paths = [
  'src/migrate.ts',
  'src/compact.ts',
  'src/history.ts',
  'src/queue.ts',
  'src/log.ts',
  'migrations/' + compactFile,
  ...files.map((file) => 'migrations/' + file),
]

export function digest(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex')
}

export async function pack(mode: 'current' | 'prefix' | 'reference' = 'current') {
  const sources = await Promise.all(
    paths.map(async (path) => {
      // Generation must work even when the generated SQL is absent.
      if (mode === 'reference' && path === 'migrations/' + compactFile) return ''
      if (mode !== 'current' && path === 'src/history.ts')
        return (
          'export const files=' +
          JSON.stringify(files.slice(0, compactLevel)) +
          ';export const schemaLevel=files.length;export const queueSchema=' +
          queueSchema
        )
      return (await readFile(join(root, 'packages/database', path), 'utf8')).replaceAll('\r\n', '\n')
    }),
  )
  return gzipSync(JSON.stringify({ paths, sources }))
}

export async function unpack(bytes: Buffer, trustedDigest: string) {
  assert.equal(digest(bytes), trustedDigest, 'Installation archive drift')
  const archive = JSON.parse(gunzipSync(bytes).toString()) as { paths: string[]; sources: string[] }
  assert.deepEqual(archive.paths, paths)
  assert.equal(archive.sources.length, paths.length)
  const parent = join(root, '.agent-work/staging/o-sql')
  await mkdir(parent, { recursive: true })
  const directory = await mkdtemp(join(parent, 'install-'))
  const cleanup = () => rm(directory, { recursive: true, maxRetries: 3 })
  try {
    await mkdir(join(directory, 'src'))
    await mkdir(join(directory, 'migrations', 'compact'), { recursive: true })
    for (const [index, path] of paths.entries())
      await writeFile(join(directory, path), archive.sources[index]!, { flag: 'wx' })
    const runner = (await import(pathToFileURL(join(directory, 'src/migrate.ts')).href)) as {
      migrate: typeof migrate
    }
    return { migrate: runner.migrate, directory, [Symbol.asyncDispose]: cleanup }
  } catch (error) {
    await cleanup()
    throw error
  }
}
