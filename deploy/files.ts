import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'

export const localFile = (path: string, data: string | Buffer, mode = 0o600) => {
  writeFileSync(path, data, { flag: 'wx', mode })
  if (process.platform !== 'win32') chmodSync(path, mode)
}
// Windows refuses to replace a file while a virus scanner or another reader
// holds it open. That lasts milliseconds, so wait up to two seconds.
function replace(next: string, path: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(next, path)
      return
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : ''
      if (process.platform !== 'win32' || attempt === 40 || !['EPERM', 'EACCES', 'EBUSY'].includes(code))
        throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    }
  }
}
export function atomicFile(path: string, data: string, mode = 0o600) {
  const next = path + '.' + randomUUID() + '.next'
  localFile(next, data, mode)
  replace(next, path)
}

// A controller crash must leave an intact record or none at all. A WAL receiver
// only starts once its ownership record and the directory entry are durable.
export function syncParent(file: string) {
  if (process.platform === 'win32') return
  const fd = openSync(dirname(file), 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function recordFile(file: string, value: string, replace = false) {
  const temp = file + '.' + randomUUID() + '.next'
  const fd = openSync(temp, 'wx', 0o600)
  let moved = false
  try {
    try {
      writeFileSync(fd, value)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    if (replace) {
      renameSync(temp, file)
      moved = true
    } else linkSync(temp, file)
  } finally {
    if (!moved) unlinkSync(temp)
  }
  syncParent(file)
}
