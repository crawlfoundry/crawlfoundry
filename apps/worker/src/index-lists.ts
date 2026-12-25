import { randomUUID } from 'node:crypto'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { indexMonitor, type Database } from '@crawlfoundry/database'
import { sitemapDiscovery } from './sitemap.ts'

// More than a watch holds, so pages with clicks can still replace others.
const listLimit = 100_000

// Reads the sitemap of one watched website once a day, with the rules of a crawl. The web server
// never opens the website. False when no list is due.
export async function readIndexList(db: Database, fetch: FetchPage, signal: AbortSignal, at?: number) {
  const ticket = signal.aborted ? null : await indexMonitor.takeList(db, at)
  if (!ticket) return false
  const { organizationId, workspaceId, origin } = ticket
  const run = randomUUID()
  const binding = { kind: 'public' as const, organizationId, workspaceId, approvalId: run }
  const read: FetchPage = (job, stop) =>
    fetch({ ...job, binding }, stop, () => indexMonitor.listActive(db, ticket))
  const found = await sitemapDiscovery(origin, run, listLimit, read, signal)()
  // Without a readable sitemap the last audit and the search data name the pages.
  const pages = new Map<string, number | null>()
  if ('paths' in found)
    for (const path of found.paths)
      if (!path.includes('?')) pages.set(path, found.dates?.get(path) ?? null)
  const complete = 'paths' in found && !found.limited
  await indexMonitor.finishList(db, ticket, pages.size ? { pages, complete } : null, at)
  return true
}
