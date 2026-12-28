import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Installation } from './config.ts'
import { atomicFile } from './files.ts'
import { serviceDigest } from './hash.ts'
import type { Delivered } from './check-update.ts'

// The previous template required a public contact. Accept only that exact file.
export function crawlTemplate(
  { home, siteCrawl }: Pick<Installation, 'home' | 'siteCrawl'>,
  templates: string,
  mode: 'check' | 'upgrade' = 'check',
  delivered: Delivered = {},
) {
  if (!siteCrawl) return true
  const name = 'site-crawl.yaml'
  const path = join(home, name)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile()) return false
  const saved = readFileSync(path)
  const current = readFileSync(join(templates, name))
  if (saved.equals(current)) return true
  const previous = current.toString().replace('${CF_CRAWL_CONTACT:-}', '${CF_CRAWL_CONTACT:?}')
  if (!saved.equals(Buffer.from(previous)) && delivered[name] !== serviceDigest(saved.toString()))
    return false
  if (mode === 'upgrade') atomicFile(path, current.toString())
  return true
}
