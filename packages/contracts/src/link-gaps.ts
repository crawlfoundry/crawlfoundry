import type { DocumentInfo, LinkList, MarketLink, MarketLinks } from './documents.ts'
import { belongsTo } from './market-snapshots.ts'
import { marketDomain } from './market-domain.ts'
import { PublicPage } from './keywords.ts'
import type { SearchResult } from './monitoring.ts'

// Links of saved lists and the pages of a website that get clicks without any link.

export type LinkInventory = LinkList | MarketLinks

// The links of a list that count everywhere: known on its day and from another website.
export function* inventoryLinks(list: LinkInventory) {
  const links: MarketLink[] = list.links
  for (const [index, link] of links.entries()) {
    if ((link.first && link.first > list.date) || (link.lost && link.lost > list.date)) continue
    const domain = new URL(link.from).hostname
    if (!belongsTo(domain, list.domain)) yield { index, link, domain }
  }
}

export type SearchGapRow = {
  id: string
  page: string
  clicks: number
  impressions: number
  referringDomains: 0
}

export type SearchGapSortColumn = 'page' | 'clicks' | 'impressions' | 'referringDomains'
export type SearchGapSort = { column: SearchGapSortColumn; descending: boolean }

export function normalizeGapUrl(raw: string, domain: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return
  const parsed = PublicPage.safeParse(trimmed)
  if (!parsed.success) return
  const url = new URL(parsed.data)
  const host = url.hostname.toLowerCase()
  if (!belongsTo(host, domain.toLowerCase())) return
  const path = url.pathname === '/' ? '/' : url.pathname.replace(/\/+$/, '') || '/'
  return host + path
}

export function referringDomainsByPage(inventories: readonly LinkInventory[], domain: string) {
  const referrers = new Map<string, Set<string>>()
  const targetDomain = domain.toLowerCase()
  for (const list of inventories) {
    if (marketDomain(list.domain.toLowerCase()) !== targetDomain) continue
    for (const { link, domain: from } of inventoryLinks(list)) {
      if (link.lost || !belongsTo(new URL(link.to).hostname, list.domain)) continue
      const key = normalizeGapUrl(link.to, targetDomain)
      if (!key) continue
      const domains = referrers.get(key)
      if (domains) domains.add(from)
      else referrers.set(key, new Set([from]))
    }
  }
  return referrers
}

type AggregatedPage = {
  id: string
  page: string
  https: boolean
  bestClicks: number
  bestImpressions: number
  clicks: number
  impressions: number
}

export function searchGapRows(
  pages: readonly SearchResult[],
  inventories: readonly LinkInventory[],
  domain: string,
): SearchGapRow[] {
  const targetDomain = domain.toLowerCase()
  const referrers = referringDomainsByPage(inventories, targetDomain)
  const grouped = new Map<string, AggregatedPage>()
  for (const row of pages) {
    const key = normalizeGapUrl(row.name, targetDomain)
    if (!key) continue
    const canonical = new URL(row.name.trim()).href
    const https = canonical.startsWith('https://')
    const existing = grouped.get(key)
    if (!existing) {
      grouped.set(key, {
        id: key,
        page: canonical,
        https,
        bestClicks: row.clicks,
        bestImpressions: row.impressions,
        clicks: row.clicks,
        impressions: row.impressions,
      })
      continue
    }
    existing.clicks += row.clicks
    existing.impressions += row.impressions
    const better =
      (https && !existing.https) ||
      (https === existing.https &&
        (row.clicks > existing.bestClicks ||
          (row.clicks === existing.bestClicks &&
            (row.impressions > existing.bestImpressions ||
              (row.impressions === existing.bestImpressions && canonical < existing.page)))))
    if (better) {
      existing.page = canonical
      existing.https = https
      existing.bestClicks = row.clicks
      existing.bestImpressions = row.impressions
    }
  }
  const result: SearchGapRow[] = []
  for (const entry of grouped.values()) {
    if (entry.clicks <= 0) continue
    if ((referrers.get(entry.id)?.size ?? 0) > 0) continue
    result.push({
      id: entry.id,
      page: entry.page,
      clicks: entry.clicks,
      impressions: entry.impressions,
      referringDomains: 0,
    })
  }
  return result
}

export function sortSearchGapRows(
  rows: readonly SearchGapRow[],
  sort: SearchGapSort,
  locale: string,
): SearchGapRow[] {
  const collator = new Intl.Collator(locale, { numeric: true })
  const direction = sort.descending ? -1 : 1
  return rows.toSorted((a, b) => {
    let delta = 0
    switch (sort.column) {
      case 'page':
        delta = collator.compare(a.page, b.page)
        break
      case 'clicks':
        delta = a.clicks - b.clicks
        break
      case 'impressions':
        delta = a.impressions - b.impressions
        break
      case 'referringDomains':
        delta = a.referringDomains - b.referringDomains
        break
    }
    if (delta !== 0) return delta * direction
    return b.clicks - a.clicks || b.impressions - a.impressions || collator.compare(a.page, b.page)
  })
}

export function pickLatestMarketLinks(items: readonly DocumentInfo[], domain: string) {
  const targetDomain = domain.toLowerCase()
  const candidates = items.filter(
    (item) => item.kind === 'marketLinks' && item.snapshot?.domain.toLowerCase() === targetDomain,
  )
  const latestDate = candidates.reduce((max, item) => {
    const date = item.snapshot?.date ?? ''
    return date > max ? date : max
  }, '')
  if (!latestDate) return undefined
  const onDate = candidates.filter((item) => item.snapshot?.date === latestDate)
  return (
    onDate.find((item) => !item.snapshot?.partial && item.snapshot?.globalLinks) ??
    onDate.find((item) => !item.snapshot?.partial) ??
    onDate.find((item) => item.snapshot?.globalLinks) ??
    onDate[0]
  )
}
