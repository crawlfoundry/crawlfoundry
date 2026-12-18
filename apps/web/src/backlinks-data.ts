import {
  belongsTo,
  type Link,
  type LinkList,
  type MarketLink,
  type MarketLinks,
} from '@crawlfoundry/contracts/documents'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import type { Search } from './context.ts'
import { dashboardStart } from '@crawlfoundry/contracts/monitoring'
import { selectedSpan } from './period.ts'

export type LinkPeriod = NonNullable<Search['zeit']>

export function linkContext({ zeit, kwMarket, kwLanguage, kwDevice, kwLocation }: Search) {
  return { zeit, kwMarket, kwLanguage, kwDevice, kwLocation }
}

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

export function targetName({ host, path, scope }: LinkTarget) {
  return host + (path || (scope === 'page' ? '/' : ''))
}

// A domain includes its subdomains. A URL selects one page, or a directory
// when the path ends with a slash. Never put private URL parameters in history.
export function linkTarget(input: string, scope?: LinkScope): LinkTarget | undefined {
  const raw = input.trim()
  if (!raw || /^[/:]/.test(raw) || /[?#@\\\s]/u.test(raw)) return
  const parsed = PublicPage.safeParse(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw)
  if (!parsed.success) return
  const url = new URL(parsed.data)
  const path = url.pathname === '/' ? '' : url.pathname
  if (scope && !scopesFor(path).includes(scope)) return
  return { host: url.hostname, path, ...(scope ? { scope } : {}) }
}

export { belongsTo }

export type LinkInventory = LinkList | MarketLinks

// Imports follow the catalog's UTC window. Saved website lists end at the list date.
export function reportStart(list: LinkInventory, period: LinkPeriod, today = new Date()) {
  return linkStart(list.kind === 'marketLinks' ? today.toISOString().slice(0, 10) : list.date, period)
}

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
  const entries: MarketLink[] = list.links
  for (const [index, item] of entries.entries()) {
    if ((item.first && item.first > list.date) || (item.lost && item.lost > list.date)) continue
    if (period && item.lost && item.lost < firstDay) continue
    const to = new URL(item.to)
    if (scope === 'domain' ? !belongsTo(to.hostname, target.host) : to.hostname !== target.host) continue
    if (scope === 'directory' && !to.pathname.startsWith(target.path)) continue
    if (scope === 'page' && to.pathname !== (target.path || '/')) continue
    const domain = new URL(item.from).hostname
    if (belongsTo(domain, list.domain)) continue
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

export const statusOptions = ['all', 'active', 'new', 'lost'] as const
export const followOptions = ['any', 'follow', 'nofollow', 'unknown'] as const
export const views = ['links', 'domain', 'anchor', 'to', 'tld', 'platform'] as const
export type LinkView = (typeof views)[number]
type GroupBy = Exclude<LinkView, 'links'>

export function linkFilter(
  rows: Backlink[],
  status: (typeof statusOptions)[number],
  follow: (typeof followOptions)[number],
  filter: string,
) {
  const term = filter.trim().toLowerCase()
  return rows.filter(
    (row) =>
      (status === 'all' ||
        (status === 'active' ? !row.lost : status === 'new' ? row.firstInPeriod : !!row.lost)) &&
      (follow === 'any' ||
        (row.follow === null ? 'unknown' : row.follow ? 'follow' : 'nofollow') === follow) &&
      (!term ||
        [row.from, row.to, row.anchor, row.imported?.platform, row.imported?.authority?.name].some(
          (value) => value?.toLowerCase().includes(term),
        )),
  )
}

export function linkTotals(rows: Backlink[]) {
  return {
    domains: new Set(rows.map((row) => row.domain)).size,
    active: rows.filter((row) => !row.lost).length,
    recent: rows.filter((row) => row.status === 'new').length,
    lost: rows.filter((row) => row.lost).length,
  }
}

// A hosted URL can identify a platform. A custom domain cannot establish a CMS.
const platforms = [
  'blogspot.com',
  'facebook.com',
  'github.com',
  'github.io',
  'instagram.com',
  'linkedin.com',
  'medium.com',
  'pinterest.com',
  'reddit.com',
  'substack.com',
  'tiktok.com',
  'tumblr.com',
  'twitter.com',
  'vimeo.com',
  'wordpress.com',
  'x.com',
  'youtube.com',
]
function groupKey(row: Backlink, by: GroupBy) {
  if (by === 'tld') return row.domain.slice(row.domain.lastIndexOf('.'))
  if (by === 'platform') {
    if (row.imported) return row.imported.platform ?? ''
    return platforms.find((host) => belongsTo(row.domain, host)) ?? ''
  }
  return row[by] ?? ''
}

export function groupLinks(rows: Backlink[], by: GroupBy) {
  const groups = new Map<string, Backlink[]>()
  for (const row of rows) {
    const key = groupKey(row, by)
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  return [...groups]
    .map(([key, links]) => ({
      key,
      links,
      firstSeen: links.filter((link) => link.firstInPeriod).length,
      ...linkTotals(links),
    }))
    .sort((a, b) => b.links.length - a.links.length || a.key.localeCompare(b.key))
}
export type LinkGroup = ReturnType<typeof groupLinks>[number]
