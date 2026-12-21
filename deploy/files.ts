import { randomUUID } from 'node:crypto'
import { chmodSync, renameSync, writeFileSync } from 'node:fs'

export const localFile = (path: string, data: string | Buffer, mode = 0o600) => {
  writeFileSync(path, data, { flag: 'wx', mode })
  if (process.platform !== 'win32') chmodSync(path, mode)
}
export function atomicFile(path: string, data: string, mode = 0o600) {
  const next = path + '.' + randomUUID() + '.next'
  localFile(next, data, mode)
  renameSync(next, path)
}
