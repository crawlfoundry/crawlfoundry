import {
  domainKey,
  type BacklinkMergedQuery,
  type BacklinkOrigin,
  type MergedRow,
  type MergedState,
} from '@crawlfoundry/contracts/backlinks'
import { type z } from 'zod'

// One list of referring domains across the link database (L), the Search Console
// link export (S) and the visitor sources (B), each domain exactly once
// (docs/backlinks.md). Authority only from L, link counts from L else S, never added.

// Referrers that bring visits but are no backlinks: search engines, social networks,
// mail and assistants. Matched by the name of the registrable domain or the domain.
const noiseNames = new Set([
  'google',
  'bing',
  'yahoo',
  'duckduckgo',
  'ecosia',
  'yandex',
  'baidu',
  'qwant',
  'startpage',
  'naver',
  'seznam',
  'facebook',
  'instagram',
  'linkedin',
  'twitter',
  'pinterest',
  'reddit',
  'youtube',
  'tiktok',
  'xing',
  'whatsapp',
  'telegram',
  'snapchat',
  'quora',
  'tumblr',
  'vk',
  'outlook',
  'live',
  'gmx',
  'chatgpt',
  'openai',
  'perplexity',
  'gemini',
  'copilot',
])
const noiseDomains = new Set([
  'search.brave.com',
  'brave.com',
  't.co',
  'x.com',
  'lnkd.in',
  'fb.me',
  'm.me',
  'threads.net',
  'bsky.app',
  'mastodon.social',
  'web.de',
  't-online.de',
  'claude.ai',
  'you.com',
  'msn.com',
])
export function isReferrerNoise(key: string, own: string) {
  const name = key.split('.')[0] ?? ''
  return noiseNames.has(name) || noiseDomains.has(key) || key === domainKey(own)
}

export type LinkEntry = {
  domain: string
  authority: number | null
  links: number
  first: string | null
  // Day of the list that showed the domain last, and for a loss the day it was missing.
  seen: string
  state: 'active' | 'new' | 'lost'
  lostAt: string | null
}
export type SearchImport = {
  day: string
  sites: { domain: string; pages: number | null }[]
  links: { from: string }[]
}
export type VisitEntry = { name: string; value: number }

type Source<T> = Map<string, T>
const earliest = (...items: (readonly [string | null, BacklinkOrigin])[]) =>
  items
    .filter((i): i is [string, BacklinkOrigin] => !!i[0])
    .toSorted((a, b) => (a[0] < b[0] ? -1 : 1))[0]

export function linkSource(rows: readonly LinkEntry[]) {
  const map: Source<LinkEntry> = new Map()
  for (const row of rows) {
    const key = domainKey(row.domain)
    if (!key) continue
    const known = map.get(key)
    if (!known) {
      map.set(key, { ...row, domain: key })
      continue
    }
    const rank = { active: 2, new: 1, lost: 0 } as const
    map.set(key, {
      domain: key,
      authority:
        known.authority === null ? row.authority : Math.max(known.authority, row.authority ?? 0),
      links: known.links + row.links,
      first: earliest([known.first, 'links'], [row.first, 'links'])?.[0] ?? null,
      seen: known.seen > row.seen ? known.seen : row.seen,
      state: rank[row.state] > rank[known.state] ? row.state : known.state,
      lostAt: known.lostAt ?? row.lostAt,
    })
  }
  return map
}

// Every import counts for the first sighting, the newest for links and the last one.
export function searchSource(imports: readonly SearchImport[]) {
  const map: Source<{ pages: number | null; first: string; last: string }> = new Map()
  const ordered = imports.toSorted((a, b) => (a.day < b.day ? -1 : 1))
  for (const item of ordered) {
    const pages = new Map<string, number | null>()
    const seen = new Set<string>()
    for (const site of item.sites) {
      const key = domainKey(site.domain)
      const entry = site.domain.toLowerCase() + ':' + site.pages
      if (!key || seen.has(entry)) continue
      seen.add(entry)
      const before = pages.get(key)
      pages.set(key, site.pages === null ? (before ?? null) : (before ?? 0) + site.pages)
    }
    const counted = new Map<string, number>()
    for (const from of new Set(item.links.map((link) => link.from))) {
      const key = domainKey(from)
      if (key) counted.set(key, (counted.get(key) ?? 0) + 1)
    }
    for (const key of new Set([...pages.keys(), ...counted.keys()])) {
      const known = map.get(key)
      map.set(key, {
        pages: pages.get(key) ?? counted.get(key) ?? null,
        first: known?.first ?? item.day,
        last: item.day,
      })
    }
  }
  return map
}

export function visitSource(rows: readonly VisitEntry[], own: string, to: string | null) {
  const map: Source<{ visits: number; last: string | null }> = new Map()
  for (const row of rows) {
    const key = domainKey(row.name)
    if (!key || isReferrerNoise(key, own)) continue
    map.set(key, { visits: (map.get(key)?.visits ?? 0) + row.value, last: to })
  }
  return map
}

export function mergeSources(
  links: Source<LinkEntry>,
  search: ReturnType<typeof searchSource>,
  visits: ReturnType<typeof visitSource>,
): MergedRow[] {
  const keys = new Set([...links.keys(), ...search.keys(), ...visits.keys()])
  return [...keys].map((domain) => {
    const l = links.get(domain)
    const s = search.get(domain)
    const b = visits.get(domain)
    const origins: BacklinkOrigin[] = [
      ...(l ? (['links'] as const) : []),
      ...(s ? (['search'] as const) : []),
      ...(b ? (['visits'] as const) : []),
    ]
    const first = earliest([l?.first ?? null, 'links'], [s?.first ?? null, 'search'])
    const last = [
      [l?.seen ?? null, 'links'] as const,
      [s?.last ?? null, 'search'] as const,
      [b?.last ?? null, 'visits'] as const,
    ]
      .filter((i): i is readonly [string, BacklinkOrigin] => !!i[0])
      .toSorted((a, c) => (a[0] > c[0] ? -1 : a[0] < c[0] ? 1 : 0))[0]
    let state: MergedState = 'active'
    if (l?.state === 'lost') {
      const after = (day: string | null | undefined) => !!day && !!l.lostAt && day > l.lostAt
      state = after(s?.last) || (!!b && after(b.last)) ? 'conflict' : 'lost'
    } else if (l?.state === 'new') state = 'new'
    return {
      domain,
      origins,
      authority: l?.authority ?? null,
      links: l ? l.links : (s?.pages ?? null),
      linksFrom: l ? 'links' : s?.pages != null ? 'search' : null,
      visits: b?.visits ?? null,
      first: first?.[0] ?? null,
      firstFrom: first?.[1] ?? null,
      last: last?.[0] ?? null,
      lastFrom: last?.[1] ?? null,
      state,
    }
  })
}

export function overlapOf(rows: readonly MergedRow[], links: number, search: number, visits: number) {
  const only = (origin: BacklinkOrigin) =>
    rows.filter((r) => r.origins.length === 1 && r.origins[0] === origin).length
  return {
    entries: links + search + visits,
    merged: rows.length,
    all: rows.filter((r) => r.origins.length === 3).length,
    two: rows.filter((r) => r.origins.length === 2).length,
    links: only('links'),
    search: only('search'),
    visits: only('visits'),
    active: rows.filter((r) => r.state === 'active' || r.state === 'new').length,
    conflict: rows.filter((r) => r.state === 'conflict').length,
  }
}

const filters = {
  all: () => true,
  multi: (r: MergedRow) => r.origins.length > 1,
  single: (r: MergedRow) => r.origins.length === 1,
  visits: (r: MergedRow) => (r.visits ?? 0) > 0,
  conflict: (r: MergedRow) => r.state === 'conflict',
} as const
const keys: Record<string, (r: MergedRow) => string | number | null> = {
  domain: (r) => r.domain,
  sources: (r) => r.origins.length,
  authority: (r) => r.authority,
  links: (r) => r.links,
  visits: (r) => r.visits,
  first: (r) => r.first,
  last: (r) => r.last,
}

// Filter, text, sort and page on the server. Empty values sort last in both directions.
export function mergedPage(rows: readonly MergedRow[], query: z.output<typeof BacklinkMergedQuery>) {
  const counts = Object.fromEntries(
    Object.entries(filters).map(([id, test]) => [id, rows.filter(test).length]),
  )
  const text = query.text.toLowerCase()
  const key = keys[query.sort] ?? keys.links!
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
  const sorted = rows
    .filter((r) => filters[query.filter](r) && (!text || r.domain.includes(text)))
    .map((row) => ({ row, value: key(row) }))
    .toSorted((a, b) => {
      if (a.value === null || b.value === null)
        return Number(a.value === null) - Number(b.value === null)
      const delta =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? a.value - b.value
          : collator.compare(String(a.value), String(b.value))
      return (query.descending ? -delta : delta) || collator.compare(a.row.domain, b.row.domain)
    })
    .map(({ row }) => row)
  const pages = Math.max(1, Math.ceil(sorted.length / query.size))
  const page = Math.min(query.page, pages)
  return {
    page,
    size: query.size,
    total: sorted.length,
    counts,
    rows: sorted.slice((page - 1) * query.size, page * query.size),
  }
}
