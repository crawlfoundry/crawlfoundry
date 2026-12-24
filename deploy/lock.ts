import { existsSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { localLock } from '../apps/external-agent/src/local-lock.ts'

export async function lockInstallation(dir: string) {
  const path = existsSync(dir) ? realpathSync(dir) : resolve(dir)
  const lock = await localLock('installation', process.platform === 'win32' ? path.toLowerCase() : path)
  if (typeof lock === 'string') {
    throw new Error(
      'Another local command is running or this platform does not support local controller locks',
    )
  }
  return lock
}
