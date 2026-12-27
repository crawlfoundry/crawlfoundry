import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { BacklinkTable } from '@crawlfoundry/contracts/backlinks'
import { readablePath, stop, words } from '@crawlfoundry/contracts/content-signals'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import { auditQueries, type Database, type Principal } from '@crawlfoundry/database'
import { z } from 'zod'
import { workspaceQuery } from './access.ts'
import { across } from './market-access.ts'

export async function auditPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  terms?: string[],
): Promise<string[] | 'no_right'> {
  const found = await across(actor, 'audit', (reader) =>
    workspaceQuery(db, reader, site, z.array(z.string()), (tx, s) =>
      auditQueries.knownPaths(tx, s, terms),
    ),
  )
  return found === 'no_right' ? found : found.filter((url) => PublicPage.safeParse(url).success)
}

const meaningful = (value: string) =>
  words(readablePath(value)).filter((word) => word.length >= 3 && !stop.has(word))

export function taskTerms(text: string) {
  return [...new Set(meaningful(text))].slice(0, 24)
}

export function matchPages(terms: string[], pages: string[]) {
  const wanted = new Set(terms)
  return pages
    .map((url) => {
      const path = new Set(meaningful(new URL(url).pathname))
      const hits = [...path].filter((word) => wanted.has(word)).length
      return { url, hits, size: path.size }
    })
    .filter(({ hits }) => hits > 0)
    .sort((a, b) => b.hits - a.hits || a.size - b.size || a.url.localeCompare(b.url))
    .slice(0, 3)
    .map(({ url }) => url)
}

// Match the last segment first. Shared folders alone are not evidence.
function pathOf(url: string) {
  const { pathname, host } = new URL(url)
  const segments = pathname.split('/').filter(Boolean)
  const tail = words(readablePath(segments.pop() ?? ''))
    .filter((word) => !['html', 'htm', 'php', 'old', 'alt'].includes(word))
    .join(' ')
  const first = tail.split(' ')[0] ?? ''
  // Keep short folders and locale tags even when word filtering drops them.
  const fixed = segments
    .map((part) => readablePath(part).normalize('NFKC').toLowerCase())
    .filter(
      (part) => part.length < 3 || /^[a-z]{2,3}(?:[-_][a-z]{4})?[-_](?:[a-z]{2}|\d{3})$/.test(part),
    )
  const key = JSON.stringify([host, fixed, first])
  return { url, key, pathname, tail, folders: new Set(segments.flatMap(meaningful)) }
}

type Path = ReturnType<typeof pathOf>
function similarity(source: Path, page: Path) {
  const shared = [...page.folders].filter((word) => source.folders.has(word)).length
  const total = source.folders.size + page.folders.size - shared
  if (source.tail === page.tail) return (shared + 1) / (total + 1)
  // A distinctive name with one extra word, e.g. /airride/ and /airride-installation/.
  if (total !== shared || source.tail.length < 6) return 0
  const suffix = page.tail.slice(source.tail.length + 1)
  if (!page.tail.startsWith(source.tail + ' ') || !/^\p{L}+$/u.test(suffix)) return 0
  return 0.5
}

export function redirectFinder(pages: string[]) {
  const byName = new Map<string, Path[]>()
  for (const url of pages) {
    const page = pathOf(url)
    const matches = byName.get(page.key) ?? []
    matches.push(page)
    byName.set(page.key, matches)
  }
  return (url: string) => {
    const source = pathOf(url)
    if (!meaningful(source.tail).some((word) => /\p{L}/u.test(word))) return
    let best = -1
    let target: string | undefined
    for (const page of byName.get(source.key) ?? []) {
      if (page.pathname === source.pathname) return
      const score = similarity(source, page)
      if (score < 0.5 || score < best) continue
      target = score === best ? undefined : page.url
      best = score
    }
    return target
  }
}

export async function suggestRedirects(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  table: BacklinkTable,
) {
  if (table.table !== 'pages' && table.table !== 'links') return
  const broken = table.rows.filter(
    (row) =>
      (row.status === 404 || row.status === 410) &&
      !('to' in row && (row.state === 'lost' || row.toCut)),
  )
  if (!broken.length) return
  const pages = await auditPages(db, actor, site)
  if (pages === 'no_right') {
    table.denied = true
    return
  }
  const find = redirectFinder(pages)
  for (const row of broken) {
    const target = find('to' in row ? row.to : row.url)
    if (target) row.redirectTo = target
  }
}
