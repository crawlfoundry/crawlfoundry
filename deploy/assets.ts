import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { localFile } from './files.ts'

export const assets = (i: { home: string }) => join(i.home, 'web', 'assets')

// The controller unpacks signed packages privately. Only the public copies in
// this read-only bind mount must also be readable by the app's non-root user.
export function stageWeb(
  home: string,
  dir = join(import.meta.dirname, 'images', 'app', 'web', 'assets'),
) {
  const target = assets({ home })
  for (const path of [join(home, 'web'), target]) {
    if (!existsSync(path)) mkdirSync(path)
    if (!lstatSync(path).isDirectory()) throw new Error('Unsupported asset directory')
    if (process.platform !== 'win32') chmodSync(path, 0o755)
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) throw new Error('Unsupported asset')
    const data = readFileSync(join(dir, entry.name))
    const dest = join(target, entry.name)
    if (!existsSync(dest)) {
      const tmp = join(home, '.asset-' + randomUUID())
      localFile(tmp, data, 0o644)
      try {
        linkSync(tmp, dest)
      } finally {
        unlinkSync(tmp)
      }
    }
    if (!lstatSync(dest).isFile() || !data.equals(readFileSync(dest)))
      throw new Error('Unexpected public asset with the same name')
  }
}
