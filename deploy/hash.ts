import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
export function sourceDigest(dir: string) {
  const sum = createHash('sha256')
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
  const paths: string[] = []
  for (const entry of files) {
    if (entry.isDirectory()) continue
    if (!entry.isFile()) throw new Error('Unexpected image input')
    paths.push(relative(dir, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  }
  for (const file of paths.sort()) {
    sum.update(file + '\0')
    sum.update(
      createHash('sha256')
        .update(readFileSync(join(dir, file)))
        .digest(),
    )
  }
  return sum.digest('hex')
}
