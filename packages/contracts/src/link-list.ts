import type { MarketLinks } from './documents.ts'
import { inventoryLinks, type LinkInventory } from './link-gaps.ts'
import type { Link, MarketLink } from './market-link.ts'
import { belongsTo } from './market-snapshots.ts'
import { dashboardSpans, dashboardStart } from './monitoring.ts'

// Selection and totals of one link inventory for the explorer, reports and the server.
export type LinkPeriod = `${number}` | 'all'
const selectedSpan = (period: LinkPeriod) => dashboardSpans.find((n) => String(n) === period)

export function linkStart(date: string, period: LinkPeriod) {
  // A saved list is its own last day: the window ends on the list date.
  const span = selectedSpan(period)
  return span
    ? new Date(dashboardStart(Date.parse(date), span)).toISOString().slice(0, 10)
    : '1970-01-01'
}

export type LinkScope = 'domain' | 'host' | 'directory' | 'page'
export type LinkTarget = { host: string; path: string; scope?: LinkScope }

export function scopesFor(path: string): LinkScope[] {
  if (!path) return ['domain', 'host', 'page']
  return path.endsWith('/') ? ['directory', 'page'] : ['page']
}

export type { LinkInventory }

export type ImportedLink = Pick<MarketLink, 'status' | 'authority' | 'platform'> &
  Pick<MarketLinks, 'source' | 'sourceVersion' | 'market' | 'date' | 'origin' | 'partial'>
export type Backlink = Link & {
  id: string
  domain: string
  status: 'new' | 'active' | 'lost'
  firstInPeriod: boolean
  imported?: ImportedLink
}

// The overview and reports use the entire inventory with a one-month badge.
// In the explorer a period applies to dated events, never to the age of an active link.
export function linksFor(
  list: LinkInventory,
  target: LinkTarget,
  period?: LinkPeriod,
  firstDay = linkStart(list.date, period ?? '30'),
): Backlink[] {
  if (
    !belongsTo(target.host, list.domain) ||
    (target.scope && !scopesFor(target.path).includes(target.scope))
  )
    return []
  const scope = target.scope ?? scopesFor(target.path)[0]
  const rows: Backlink[] = []
  for (const { index, link: item, domain } of inventoryLinks(list)) {
    if (period && item.lost && item.lost < firstDay) continue
    const to = new URL(item.to)
    if (scope === 'domain' ? !belongsTo(to.hostname, target.host) : to.hostname !== target.host) continue
    if (scope === 'directory' && !to.pathname.startsWith(target.path)) continue
    if (scope === 'page' && to.pathname !== (target.path || '/')) continue
    const firstInPeriod = item.first !== null && item.first >= firstDay
    const { status, platform, authority, ...link } = item
    const row: Backlink = {
      ...link,
      id: String(index),
      domain,
      firstInPeriod,
      status: item.lost ? 'lost' : firstInPeriod && period !== 'all' ? 'new' : 'active',
    }
    if (list.kind === 'marketLinks') {
      const { source, sourceVersion, market, date, origin, partial } = list
      row.imported = {
        source,
        sourceVersion,
        market,
        date,
        origin,
        partial,
        status,
        platform,
        authority,
      }
    }
    rows.push(row)
  }
  return rows
}

export function linkTotals(rows: Backlink[]) {
  return {
    domains: new Set(rows.map((row) => row.domain)).size,
    active: rows.filter((row) => !row.lost).length,
    recent: rows.filter((row) => row.status === 'new').length,
    lost: rows.filter((row) => row.lost).length,
  }
}
