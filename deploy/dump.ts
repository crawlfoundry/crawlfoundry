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
