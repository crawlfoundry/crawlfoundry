import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { once } from 'node:events'

// The operating system releases this lock even when the controller is interrupted.
export async function lockInstallation(dir: string) {
  const path = existsSync(dir) ? realpathSync(dir) : resolve(dir)
  const id = createHash('sha256')
    .update(process.platform === 'win32' ? path.toLowerCase() : path)
    .digest('hex')
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\cf-' + id : '\0cf-' + id
  const lock = createServer((socket) => socket.destroy())
  try {
    lock.listen({ path: endpoint, exclusive: true })
    await once(lock, 'listening')
    return lock
  } catch {
    throw new Error(
      'Another local command is running or this platform does not support local controller locks',
    )
  }
}
