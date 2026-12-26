import {
  belongsTo,
  linkStart,
  linkTotals,
  scopesFor,
  type Backlink,
  type LinkInventory,
  type LinkPeriod,
  type LinkScope,
  type LinkTarget,
} from '@crawlfoundry/contracts/documents'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import type { Search } from './context.ts'

export {
  linksFor,
  linkStart,
  linkTotals,
  scopesFor,
  type Backlink,
  type ImportedLink,
  type LinkInventory,
  type LinkPeriod,
  type LinkScope,
  type LinkTarget,
} from '@crawlfoundry/contracts/documents'

export function linkContext({ zeit, kwMarket, kwLanguage, kwDevice, kwLocation }: Search) {
  return { zeit, kwMarket, kwLanguage, kwDevice, kwLocation }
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

// Imports follow the catalog's UTC window. Saved website lists end at the list date.
export function reportStart(list: LinkInventory, period: LinkPeriod, today = new Date()) {
  return linkStart(list.kind === 'marketLinks' ? today.toISOString().slice(0, 10) : list.date, period)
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
