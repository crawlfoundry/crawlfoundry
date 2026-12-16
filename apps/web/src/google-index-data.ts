import { Property } from '@crawlfoundry/contracts/analytics'
import type { Label } from './messages.ts'
import { publicInspectionPage, Inspect, type IndexObservation } from '@crawlfoundry/contracts/google'
import type { Sitemap } from '@crawlfoundry/contracts/monitoring'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import type { Connection } from '@crawlfoundry/contracts/sources'

export function auditedInspectionUrl(
  path: string,
  site: { domain: string; origin: string | null },
  source: Pick<Connection, 'target'>,
) {
  const origin = site.origin
    ? new URL(site.origin).origin
    : (source.target.startsWith('http:') ? 'http://' : 'https://') + site.domain
  return publicInspectionPage(origin + path, site.domain, source.target)
}

export function inspectionRequest(
  text: string,
  domain: string,
  source: Pick<Connection, 'id' | 'target'>,
  language: Inspect['language'],
) {
  const host = WebsiteDomain.safeParse(domain).data
  const property = Property.safeParse(source.target).data
  if (!host || !property) return undefined
  const paths: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim()
    if (!raw) continue
    const url = publicInspectionPage(raw, host, property)
    if (!url) return undefined
    paths.push(url)
  }
  return Inspect.safeParse({ source: source.id, paths, language }).data
}

const states = new Map<string, Label>([
  ['PASS', 'giPass'],
  ['PARTIAL', 'giPartial'],
  ['FAIL', 'giFail'],
  ['NEUTRAL', 'giNeutral'],
  ['ALLOWED', 'giAllowed'],
  ['DISALLOWED', 'giBlocked'],
  ['INDEXING_ALLOWED', 'giAllowed'],
  ['BLOCKED_BY_META_TAG', 'giMeta'],
  ['BLOCKED_BY_HTTP_HEADER', 'giHeader'],
  ['BLOCKED_BY_ROBOTS_TXT', 'giRobots'],
  ['SUCCESSFUL', 'giSuccessful'],
  ['SOFT_404', 'giSoft404'],
  ['NOT_FOUND', 'giNotFound'],
  ['ACCESS_DENIED', 'giAccessDenied'],
  ['SERVER_ERROR', 'giServerError'],
  ['REDIRECT_ERROR', 'giRedirect'],
  ['ACCESS_FORBIDDEN', 'giAccessDenied'],
  ['BLOCKED_4XX', 'gi4xx'],
  ['INTERNAL_CRAWL_ERROR', 'giInternal'],
])

export function inspectionLabel(code: string | null): Label {
  return states.get(code ?? '') ?? 'giUnavailable'
}

export function inspectionHint(row: IndexObservation) {
  if (row.robots === 'DISALLOWED' || row.indexing === 'BLOCKED_BY_ROBOTS_TXT') return 'giRobotsHint'
  if (row.indexing === 'BLOCKED_BY_META_TAG' || row.indexing === 'BLOCKED_BY_HTTP_HEADER')
    return 'giNoindexHint'
  if (
    row.fetch &&
    [
      'SOFT_404',
      'NOT_FOUND',
      'ACCESS_DENIED',
      'SERVER_ERROR',
      'REDIRECT_ERROR',
      'ACCESS_FORBIDDEN',
      'BLOCKED_4XX',
    ].includes(row.fetch)
  )
    return 'giFetchHint'
  if (row.userCanonical && row.googleCanonical && row.userCanonical !== row.googleCanonical)
    return 'giCanonicalHint'
  return undefined
}

export function sitemapStatus(row: Sitemap) {
  if (row.errors) return 'giErrors'
  if (row.pending) return 'giPending'
  if (row.warnings) return 'giWarnings'
  return row.downloadedAt && row.pending === false ? 'giProcessed' : 'giUnavailable'
}
