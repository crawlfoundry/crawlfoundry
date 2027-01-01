import type { Readable } from 'node:stream'
import { seal, type Snapshot } from './archive.ts'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export async function completed(child: ChildProcessWithoutNullStreams) {
  const code: unknown = (await once(child, 'close'))[0]
  if (code !== 0) throw new Error('PostgreSQL backup or restore failed')
}

export function captureDump(child: ChildProcessWithoutNullStreams) {
  // Node drains unread stdout when a child exits. Attach both dumps immediately,
  // even when the archive is still writing assets or the other database.
  const database = new PassThrough({ highWaterMark: 64 * 1024 })
  const finished = Promise.all([completed(child), pipeline(child.stdout, database)]).then(
    () => undefined,
  )
  // A short-lived dump can fail before the archive starts reading it.
  finished.catch(() => undefined)
  child.stdin.end()
  return {
    database,
    finished,
    close() {
      database.destroy()
      if (child.exitCode === null) child.kill()
    },
  }
}

export type DatabaseName = 'crawl' | 'cf_umami'

export function dumpArgs(database: DatabaseName, user = 'postgres', name: string = database) {
  return [
    'pg_dump',
    '--no-owner',
    '--format=custom',
    '--no-password',
    ...(database === 'cf_umami' ? ['--no-privileges'] : []),
    '-U',
    user,
    '-d',
    name,
  ]
}

export async function sealDatabases(
  file: string,
  key: string,
  web: string,
  description: Snapshot,
  dump: (database: DatabaseName) => ReturnType<typeof captureDump>,
  remember?: (token: string) => void,
) {
  const main = dump('crawl')
  let tracking: ReturnType<typeof captureDump> | undefined
  try {
    if (description.tracking) tracking = dump('cf_umami')
    await seal(file, key, web, description, main.database, main.finished, tracking, remember)
  } finally {
    main.close()
    tracking?.close()
  }
}
export async function restoreDump(
  name: DatabaseName,
  stream: Readable,
  start: (args: string[]) => ChildProcessWithoutNullStreams,
  destination: string = name,
  user = 'postgres',
) {
  const child = start([
    'pg_restore',
    '--no-password',
    '--exit-on-error',
    '--single-transaction',
    '--no-owner',
    ...(name === 'crawl' ? ['--role=cf_migrate'] : ['--role=cf_umami_owner', '--no-privileges']),
    '-U',
    user,
    '-d',
    destination,
  ])
  child.stdout.resume()
  try {
    await Promise.all([completed(child), pipeline(stream, child.stdin)])
  } finally {
    if (child.exitCode === null) child.kill()
  }
}
