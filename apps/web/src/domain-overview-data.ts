import {
  normalize,
  PublicPage,
  type Comparison,
  type ComparisonRow,
} from '@crawlfoundry/contracts/keywords'
import {
  documentPage,
  type DocumentId,
  type Index,
  type LinkList,
  type MarketLinks,
  type Stored,
} from '@crawlfoundry/contracts/documents'
import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { comparable, movement, rankBand } from './domains-data.ts'
import { featureKeys, featureSeen, type SnapshotReading } from './domain-overview-snapshot-data.ts'
import { expectedClicks } from './keyword-library-data.ts'
import { opportunity } from './analytics-data.ts'
import { belongsTo, groupLinks, linksFor, linkTotals } from './backlinks-data.ts'
import { searchRows } from './search-performance-data.ts'
import type { Label, Translate } from './messages.ts'

function landing(snapshot: ComparisonRow['latest'], index: number, domain: string | undefined) {
  const url = snapshot.urls?.[index]
  if (!domain || snapshot.ranks[index] == null || !url || !PublicPage.safeParse(url).success) return null
  const parsed = new URL(url)
  return belongsTo(parsed.hostname, domain) ? parsed.href : null
}

function reading(row: ComparisonRow, index: number, domain: string | undefined) {
  const position = row.latest.ranks[index] ?? null
  const prior = comparable(row)
  const absolute = row.latest.absolute?.[index]
  return {
    ...row,
    kind: 'measured',
    observed: row.latest.observed?.[index] !== false,
    depth: row.latest.depth,
    traffic: null,
    position,
    absolute: position !== null && absolute != null && absolute >= position ? absolute : null,
    url: landing(row.latest, index, domain),
    previousUrl: prior && landing(prior, index, domain),
    movement: movement(row, index),
    clicks: position === null ? null : expectedClicks(row.volume, position),
  } as const
}

export type MeasuredReading = ReturnType<typeof reading>
export type DomainReading = MeasuredReading | SnapshotReading

export function trafficChange(row: DomainReading) {
  return row.kind === 'import' && row.traffic !== null && row.previousTraffic !== null
    ? row.traffic - row.previousTraffic
    : null
}

export const rankGroups = [
  { id: 'r1', label: '#1', from: 1, to: 1 },
  { id: 'r2', label: '2–3', from: 2, to: 3 },
  { id: 'r4', label: '4–10', from: 4, to: 10 },
  { id: 'r11', label: '11–20', from: 11, to: 20 },
  { id: 'r21', label: '21–30', from: 21, to: 30 },
  { id: 'r31', label: '31–40', from: 31, to: 40 },
  { id: 'r41', label: '41–50', from: 41, to: 50 },
  { id: 'r51', label: '51–100', from: 51, to: 100 },
] as const

export function matchesTerm(row: DomainReading, text: string) {
  const query = normalize(text)
  return [row.phrase, row.url, row.previousUrl].some(
    (value) => value && normalize(value).includes(query),
  )
}

export function changedPage(row: DomainReading) {
  return !!(
    row.previousUrl &&
    row.url &&
    row.previousUrl !== row.url &&
    typeof row.movement === 'number'
  )
}

// A hit counts even when its path may not be shown.
const placed = (row: DomainReading) => !!(row.kind === 'import' ? row.hit : row.url)
const placedBefore = (row: DomainReading) =>
  !!(row.kind === 'import' ? row.previousHit : row.previousUrl)
export function pageTransitions(rows: DomainReading[]) {
  return [
    { id: 'rnChanges', rows: rows.filter(changedPage) },
    { id: 'dmEntered', rows: rows.filter((row) => row.movement === 'new' && placed(row)) },
    { id: 'dmDropped', rows: rows.filter((row) => row.movement === 'lost' && placedBefore(row)) },
  ] as const
}

function estimatesFor(rows: DomainReading[]) {
  const estimates = rows.flatMap((row) => row.clicks ?? [])
  const paired: SnapshotReading[] = []
  const up: SnapshotReading[] = []
  const down: SnapshotReading[] = []
  const missing: SnapshotReading[] = []
  let total = 0
  let trafficCount = 0
  let change = 0
  for (const row of rows) {
    if (row.kind !== 'import' || row.channel !== 'organic' || !row.hit) continue
    if (row.traffic === null) {
      missing.push(row)
      continue
    }
    total += row.traffic
    trafficCount++
    const delta = trafficChange(row)
    if (delta === null) continue
    change += delta
    paired.push(row)
    if (delta > 0) up.push(row)
    if (delta < 0) down.push(row)
  }
  return {
    clicks: estimates.length ? Math.round(estimates.reduce((sum, value) => sum + value, 0)) : null,
    estimated: estimates.length,
    traffic: trafficCount ? total : null,
    trafficCount,
    trafficGroups: { paired, up, down, missing, change: paired.length ? change : null },
  }
}

export function landingPages(rows: DomainReading[]) {
  const pages = new Map<string, DomainReading[]>()
  for (const row of rows) {
    if (!row.url || row.position === null) continue
    const terms = pages.get(row.url) ?? []
    const term = row.previousUrl === row.url ? row : { ...row, movement: null, previousTraffic: null }
    terms.push(term)
    pages.set(row.url, terms)
  }
  return Array.from(pages, ([url, terms]) => {
    // A domain can gain positions by switching to another page. That is not a gain for this URL.
    const changes = terms.flatMap((row) => (typeof row.movement === 'number' ? [row.movement] : []))
    return {
      url,
      terms,
      best: Math.min(...terms.map((row) => row.position ?? Infinity)),
      topTen: terms.filter((row) => row.position !== null && row.position <= 10).length,
      ...estimatesFor(terms),
      paired: changes.length,
      up: changes.filter((change) => change > 0).length,
      down: changes.filter((change) => change < 0).length,
    }
  }).sort((a, b) => b.terms.length - a.terms.length || a.best - b.best || a.url.localeCompare(b.url))
}

// A comparison covers a bounded slice of the workspace's stored search results.
// A missing hit describes the checked depth only. It is not a measured rank.
export function domainProfile(data: Comparison, index: number) {
  const rows = data.rows.map((row) => reading(row, index, data.domains[index]))
  const dates = rows.map((row) => row.latest.observedAt)
  return {
    ...rankProfile(rows, data.rows.filter(comparable).length),
    from: dates.length ? Math.min(...dates) : null,
    to: dates.length ? Math.max(...dates) : null,
  }
}

export function rankProfile(rows: DomainReading[], paired: number) {
  const bands = { top3: 0, top10: 0, top20: 0, top50: 0, top100: 0, missing: 0 }
  const checked = rows.filter((row) => row.observed)
  for (const row of checked) bands[rankBand(row.position)]++
  const depth = Math.max(0, ...rows.map((row) => row.depth))
  const groups = rankGroups
    .filter(({ from }) => from <= depth)
    .map(({ id, from, to }) => {
      const end = Math.min(to, depth)
      return {
        id,
        label: from === end ? '#' + from : from + '–' + end,
        rows: rows.filter(({ position }) => position !== null && position >= from && position <= end),
      }
    })
  const opportunities = rows
    .filter((row) => row.position !== null && row.position > 3 && row.position <= 20)
    .sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1) || (a.position ?? 0) - (b.position ?? 0))
  return {
    rows,
    depth,
    bands,
    groups,
    opportunities,
    checked: checked.length,
    hits: checked.length - bands.missing,
    topTen: bands.top3 + bands.top10,
    ...estimatesFor(rows),
    paired,
    up: rows.filter((row) => typeof row.movement === 'number' && row.movement > 0).length,
    down: rows.filter((row) => typeof row.movement === 'number' && row.movement < 0).length,
    entered: rows.filter((row) => row.movement === 'new').length,
    lost: rows.filter((row) => row.movement === 'lost').length,
  }
}

export type DomainProfile = ReturnType<typeof rankProfile>

export function keywordGroups(profile: DomainProfile, t: Translate) {
  const { rows, groups, opportunities } = profile
  const hits = rows.filter((row) => row.position !== null)
  const imported = hits.filter((row) => row.kind === 'import')
  const first = rows[0]
  const paid = first?.kind === 'import' && first.channel === 'paid'
  const result = [
    { id: 'all', label: t('kwTrackAll'), rows },
    { id: 'hits', label: t('dmFound'), rows: hits },
    { id: 'top3', label: t('dmTop3'), rows: hits.filter((row) => (row.position ?? 101) <= 3) },
    { id: 'top10', label: t('kwTopTen'), rows: hits.filter((row) => (row.position ?? 101) <= 10) },
    ...groups.map(({ id, label, rows }) => ({ id, label: t('kwPosition') + ' ' + label, rows })),
    {
      id: 'missing',
      label: t('doMiss'),
      rows: rows.filter((row) => row.observed && row.position === null),
    },
  ]
  function add(id: string, label: Label, rows: DomainReading[]) {
    result.push({ id, label: t(label), rows })
  }
  if (profile.checked < rows.length)
    add(
      'unknown',
      'dmUncertain',
      rows.filter((row) => !row.observed),
    )
  if (profile.paired) {
    add(
      'new',
      'dmEntered',
      hits.filter((row) => row.movement === 'new'),
    )
    add(
      'lost',
      'dmDropped',
      rows.filter((row) => row.movement === 'lost'),
    )
    add(
      'up',
      'dmImproved',
      hits.filter((row) => typeof row.movement === 'number' && row.movement > 0),
    )
    add(
      'down',
      'dmFell',
      hits.filter((row) => typeof row.movement === 'number' && row.movement < 0),
    )
    if (!paid) add('switched', 'rnChanges', hits.filter(changedPage))
  }
  if (!paid && profile.depth >= 4) add('opportunities', 'doOpportunities', opportunities)
  if (imported.some(({ entry }) => entry.branded !== undefined)) {
    add(
      'branded',
      'dmBranded',
      imported.filter(({ entry }) => entry.branded === true),
    )
    add(
      'nonbrand',
      'dmGeneric',
      imported.filter(({ entry }) => entry.branded === false),
    )
    add(
      'unclassified',
      'dmUnknownBrand',
      imported.filter(({ entry }) => entry.branded === undefined),
    )
  }
  for (const key of featureKeys) {
    const present = imported.filter(({ entry }) => featureSeen(entry.features?.[key]))
    if (present.length)
      add(key, key === 'ai' ? 'doAI' : key === 'snippet' ? 'doFeatured' : 'doLocalPack', present)
  }
  add(
    'longtail',
    'doLongTail',
    hits.filter((row) => row.phrase.split(' ').length >= 4),
  )
  if (!paid && hits.some((row) => row.absolute !== null))
    add(
      'displaced',
      'doDisplaced',
      hits.filter((row) => row.absolute !== null && row.absolute !== row.position),
    )

  function breakdown(
    field: 'traffic' | 'clicks' | 'volume',
    step: number,
    labels: [Label, Label, Label],
  ) {
    const known: DomainReading[] = []
    const low: DomainReading[] = []
    const mid: DomainReading[] = []
    const high: DomainReading[] = []
    for (const row of hits) {
      const value = row[field]
      if (value === null) continue
      known.push(row)
      const group = value < step ? low : value < step * 10 ? mid : high
      group.push(row)
    }
    if (field === 'clicks' || (field === 'traffic' && known.length))
      add(field, field === 'clicks' ? 'doEstimate' : 'doTraffic', known)
    if (!known.length) return
    add(field + '-low', labels[0], low)
    add(field + '-mid', labels[1], mid)
    add(field + '-high', labels[2], high)
  }
  breakdown('volume', 100, ['doVolumeLow', 'doVolumeMid', 'doVolumeHigh'])
  if (first?.kind !== 'import') breakdown('clicks', 10, ['doClicksLow', 'doClicksMid', 'doClicksHigh'])
  else if (!paid) {
    breakdown('traffic', 10, ['doTrafficLow', 'doTrafficMid', 'doTrafficHigh'])
    const traffic = profile.trafficGroups
    if (traffic.missing.length) add('traffic-missing', 'doTrafficMissing', traffic.missing)
    if (traffic.paired.length) {
      add('traffic-paired', 'doTrafficPaired', traffic.paired)
      add('traffic-up', 'doTrafficUp', traffic.up)
      add('traffic-down', 'doTrafficDown', traffic.down)
    }
  }
  return result
}

// The index orders immutable imports by updatedAt, not by measurement date.
// A snapshot cannot cover a day later than the UTC day it was saved.
export async function latestBacklinks(
  site: { workspaceId: string; domain: string },
  browse: (page: number) => Promise<Index>,
  read: (id: DocumentId) => Promise<Stored>,
) {
  let latest: (Stored & { body: LinkList }) | null = null
  let total: number | undefined
  const seen = new Set<DocumentId>()
  for (let page = 1; page <= 5000; page++) {
    const index = await browse(page)
    if (index.workspaceId !== site.workspaceId || (total !== undefined && index.total !== total)) return
    total = index.total
    if (index.items.length !== Math.min(documentPage, total - seen.size)) return
    for (const item of index.items) {
      if (item.kind !== 'links' || item.workspaceId !== site.workspaceId || seen.has(item.id)) return
      seen.add(item.id)
      const saved = new Date(item.updatedAt).toISOString().slice(0, 10)
      if (latest && (saved < latest.body.date || (saved === latest.body.date && !latest.body.partial)))
        return latest
      const doc = await read(item.id)
      if (
        doc.workspaceId !== site.workspaceId ||
        doc.kind !== 'links' ||
        doc.id !== item.id ||
        doc.version !== item.version ||
        doc.body.kind !== 'links' ||
        doc.body.domain !== site.domain
      )
        return
      const { body } = doc
      if (
        !latest ||
        body.date > latest.body.date ||
        (body.date === latest.body.date && latest.body.partial && !body.partial)
      )
        latest = { ...doc, body }
    }
    if (seen.size === total) return latest
  }
  return
}

export function linkProfile(list: LinkList | MarketLinks) {
  const links = linksFor(list, { host: list.domain, path: '' })
  const active = links.filter((link) => !link.lost)
  const pages = new Map(groupLinks(active, 'to').map((row) => [row.key, row.active]))
  return {
    domain: list.domain,
    date: list.date,
    partial: list.partial,
    active: active.length,
    lost: links.length - active.length,
    domains: linkTotals(active).domains,
    referring: groupLinks(active, 'domain').slice(0, 5),
    anchors: groupLinks(active, 'anchor').slice(0, 5),
    pages,
  }
}

export type LinkProfile = ReturnType<typeof linkProfile>

export function searchHighlights(data: GoogleReport, links: LinkProfile | undefined) {
  const queries = searchRows(data, 'query')
    .flatMap((row) => {
      const reason = opportunity(row)
      return reason ? [{ ...row, reason }] : []
    })
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 5)
  // Use exact public URLs only. HTTP and HTTPS or differing trailing slashes are distinct.
  const pages = searchRows(data, 'page')
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
    .slice(0, 5)
    .map((row) => {
      const url = links && PublicPage.safeParse(row.name).success ? new URL(row.name) : null
      return {
        ...row,
        links:
          links && url && belongsTo(url.hostname, links.domain)
            ? (links.pages.get(url.href) ?? (links.partial ? null : 0))
            : null,
      }
    })
  return { queries, pages }
}
