import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
export function sourceDigest(dir: string, extra: readonly string[] = []) {
  const sum = createHash('sha256')
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
  const paths = new Map<string, string>()
  for (const entry of files) {
    if (entry.isDirectory()) continue
    if (!entry.isFile()) throw new Error('Unexpected image input')
    const file = join(entry.parentPath, entry.name)
    paths.set(relative(dir, file).replaceAll('\\', '/'), file)
  }
  for (const file of extra) {
    const name = basename(file)
    if (!lstatSync(file).isFile() || paths.has(name)) throw new Error('Unexpected packaged input')
    paths.set(name, file)
  }
  for (const file of [...paths.keys()].sort()) {
    sum.update(file + '\0')
    sum.update(
      createHash('sha256')
        .update(readFileSync(paths.get(file)!))
        .digest(),
    )
  }
  return sum.digest('hex')
}
