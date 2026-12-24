import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'

// Keep the controller's original name across upgrades. The kernel releases
// the pipe or abstract socket even if the holder exits without cleanup.
export async function localLock(scope: 'installation' | 'agent-slot', value: string) {
  const hash = createHash('sha256').update(value).digest('hex')
  const id = (scope === 'installation' ? 'cf-' : 'cf-agent-slot-') + hash
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\' + id : '\0' + id
  const lock = createServer((socket) => socket.destroy())
  try {
    lock.listen({ path, exclusive: true })
    await once(lock, 'listening')
    return lock
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EADDRINUSE'
      ? 'busy'
      : 'unavailable'
  }
}
