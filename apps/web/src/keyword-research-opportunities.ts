import {
  normalize,
  Phrase,
  PublicPage,
  type Comparison,
  type Market,
} from '@crawlfoundry/contracts/keywords'
import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { sitePath, searchPages } from './content-data.ts'
import { searchIdeas, type Idea } from './keyword-research-data.ts'
import { comparison } from './monitor-report-data.ts'
import type { Translate } from './messages.ts'

export type Region = Pick<Market, 'market' | 'language' | 'device'>
export type Selection = Region & { size: 100 | 500 | 1000; related: boolean; compare: boolean }
export const regionParams = ({ market, language, device }: Region) => ({
  kwMarket: market,
  kwLanguage: language,
  kwDevice: device,
})

function landingPages(data: GoogleReport, domain: string, origin?: string | null) {
  return (data.queryPages ?? []).flatMap((entry) => {
    if (!entry.impressions || !PublicPage.safeParse(entry.page).success) return []
    const path = sitePath(entry.page, domain, origin)
    if (!path) return []
    return [{ entry, path, href: new URL(entry.page).href }]
  })
}

// Both queries must have been observed on precisely the same public URL.
// Keep actual query/page figures. Summing them would count some searches twice.
export function relatedIdeas(
  data: GoogleReport | undefined,
  phrase: string,
  domain: string,
  origin?: string | null,
): Idea[] {
  const needle = normalize(phrase)
  if (!data || !needle) return []
  const comparable = comparison(data)
  const rows = landingPages(data, domain, origin).sort(
    (a, b) =>
      b.entry.impressions - a.entry.impressions ||
      b.entry.clicks - a.entry.clicks ||
      a.href.localeCompare(b.href),
  )
  const seeds = new Map<string, string>()
  for (const { href, entry } of rows) {
    if (
      !seeds.has(href) &&
      normalize(entry.name).includes(needle) &&
      Phrase.safeParse(entry.name).success
    )
      seeds.set(href, entry.name)
  }
  const picked = new Map<string, Idea>()
  for (const { entry, path, href } of rows) {
    const via = seeds.get(href)
    if (!via || normalize(entry.name).includes(needle)) continue
    const term = Phrase.safeParse(entry.name)
    if (!term.success) continue
    const known = picked.get(entry.name)
    if (known?.shared) {
      known.shared.count++
      continue
    }
    const { name, clicks, impressions, position, previous } = entry
    picked.set(name, {
      id: 'r' + picked.size,
      source: 'related',
      phrase: term.data,
      query: { name, clicks, impressions, position, previous: comparable ? previous : null },
      topic: path,
      shared: { via, page: href, count: 1 },
    })
  }
  return [...picked.values()]
}

export function queryIdeas(
  data: GoogleReport | undefined,
  phrase: string,
  stored: Idea[],
  domain: string,
  t: Translate,
  origin?: string | null,
): Idea[] {
  if (!data) return []
  const comparable = comparison(data)
  const saved = new Set(
    stored.filter((item) => !item.keyword?.location).map((item) => normalize(item.phrase)),
  )
  const pages = new Map<string, Set<string>>()
  const targets = searchPages(data, domain, origin)
  for (const { entry, path } of landingPages(data, domain, origin)) {
    if (targets.get(path) === null) continue
    // Keep distinct Console queries separate even when they normalize to one library keyword.
    const group = pages.get(entry.name) ?? new Set<string>()
    group.add(path)
    pages.set(entry.name, group)
  }
  return searchIdeas(data.groups.query ?? [], phrase).map((row) => {
    const key = normalize(row.phrase)
    const group = row.query && pages.get(row.query.name)
    const topic = group && (group.size > 1 ? t('krPagesGroup') : [...group][0])
    return {
      ...row,
      ...(row.query && !comparable ? { query: { ...row.query, previous: null } } : {}),
      ...(saved.has(key) && { alsoSaved: true as const }),
      ...(topic && group && { topic, pages: group.size }),
    }
  })
}

// Both positions must refer to the very same stored SERP. The Console's site-wide
// mean and a single-device ranking are deliberately never used as a comparison.
export function compareIdeas(rows: Idea[], report: Comparison | undefined, scope: Region) {
  if (!report) return rows
  const byId = new Map(report.rows.map((row) => [row.id, row]))
  return rows.map((idea) => {
    const k = idea.keyword
    if (
      !k ||
      !k.position ||
      k.market !== scope.market ||
      k.language !== scope.language ||
      k.device !== scope.device ||
      k.location !== null
    )
      return idea
    const reading = byId.get(k.id)
    if (!reading || reading.phrase !== idea.phrase || reading.version !== k.version) return idea
    const { latest } = reading
    if (
      latest.source !== k.position.source ||
      latest.observedAt !== k.position.observedAt ||
      latest.depth !== k.position.depth ||
      latest.ranks[0] !== k.position.organic
    )
      return idea
    let rival: Idea['rival']
    for (let i = 1; i < report.domains.length; i++) {
      const rank = latest.ranks[i]
      const domain = report.domains[i]
      if (
        domain &&
        rank != null &&
        rank <= latest.depth &&
        (k.position.organic === null || rank < k.position.organic) &&
        (!rival || rank < rival.rank)
      )
        rival = { domain, rank }
    }
    return rival ? { ...idea, rival } : idea
  })
}
