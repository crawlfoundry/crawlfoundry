import { sameSnapshotScope, type Authority } from '@crawlfoundry/contracts/documents'
import {
  groupLinks,
  belongsTo,
  linksFor,
  linkStart,
  scopesFor,
  type Backlink,
  type LinkInventory,
  type LinkPeriod,
  type LinkTarget,
} from './backlinks-data.ts'

export const anchorTypes = ['brand', 'topic', 'url', 'generic', 'empty'] as const
export type AnchorType = (typeof anchorTypes)[number]
export type Evidence =
  | { kind: 'anchor'; type: AnchorType }
  | { kind: 'authority'; name: string; max: number }
  | { kind: 'highLoss' }
  | { kind: 'from' | 'destination'; value: string }
  | { kind: 'domain' | 'to'; value: string }
  | { kind: 'text'; value: string | null }
  | { kind: 'first' | 'lost'; month: string; start?: string }

const generic = new Set([
  'hier',
  'hier klicken',
  'klicken',
  'klicken sie hier',
  'mehr',
  'mehr erfahren',
  'mehr lesen',
  'weiterlesen',
  'weiter',
  'zur website',
  'zur webseite',
  'website',
  'webseite',
  'homepage',
  'link',
  'quelle',
  'besuchen',
  'jetzt ansehen',
  'here',
  'click here',
  'click',
  'read more',
  'learn more',
  'more',
  'more info',
  'visit',
  'visit website',
  'visit site',
  'source',
  'this',
  'this site',
  'this page',
  'go',
  'details',
  'aquí',
  'aqui',
  'leer más',
  'leer mas',
  'más información',
  'sitio web',
  'ver más',
  'ici',
  'cliquez ici',
  'en savoir plus',
  'lire la suite',
  'site web',
  'voir plus',
])
const squash = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '')

// This is a lexical grouping of the observed texts, not a brand or quality score.
export function anchorType(anchor: string | null, domain: string): AnchorType {
  const text = anchor?.trim().toLowerCase()
  if (!text) return 'empty'
  if (/^https?:\/\//u.test(text) || /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]\S*)?$/u.test(text)) return 'url'
  const parts = domain.toLowerCase().split('.')
  const suffix = parts.slice(-2).join('.')
  const brand = squash(
    parts.at(/^(?:co|com|net|org|gov|edu|ac)\.[a-z]{2}$/.test(suffix) ? -3 : -2) ?? '',
  )
  if (brand.length >= 3 && squash(text).includes(brand)) return 'brand'
  return generic.has(text.replace(/[\s.!…»>→]+$/u, '')) ? 'generic' : 'topic'
}

// Count recorded first/lost events in the selected rows. A snapshot cannot
// establish total historical inventory or fill in missing first-seen dates.
export function profile(
  rows: Backlink[],
  domain: string,
  date: string,
  period: LinkPeriod = '30',
  start = linkStart(date, period),
) {
  const daily = period !== 'all' && Number(period) <= 30
  const events = new Map<string, { month: string; first: number; lost: number }>()
  const anchors = { brand: 0, topic: 0, url: 0, generic: 0, empty: 0 }
  let undated = 0
  let first = 0
  let lost = 0
  for (const row of rows) {
    anchors[anchorType(row.anchor, domain)]++
    if (!row.first) undated++
    for (const kind of ['first', 'lost'] as const) {
      const stamp = row[kind]
      if (!stamp || stamp < start || stamp > date) continue
      const month = daily ? stamp : stamp.slice(0, 7)
      const slot = events.get(month) ?? { month, first: 0, lost: 0 }
      slot[kind]++
      events.set(month, slot)
      if (kind === 'first') first++
      else lost++
    }
  }
  const months = [...events.values()].sort((a, b) => a.month.localeCompare(b.month))
  return { months, anchors, undated, first, lost, start }
}

export function linkQuality(rows: Backlink[], domain: string) {
  const active = rows.filter((row) => !row.lost)
  const domains = groupLinks(active, 'domain')
  const pages = groupLinks(active, 'to')
  const topic = groupLinks(
    active.filter((row) => anchorType(row.anchor, domain) === 'topic'),
    'anchor',
  )
  const follow = active.filter((row) => row.follow).length
  const known = active.filter((row) => row.follow !== null).length
  return {
    count: active.length,
    domains: domains.length,
    pages: pages.length,
    top: {
      domain: domains[0],
      to: pages[0],
      text: topic[0] && topic[0].active > 1 ? topic[0] : undefined,
    },
    follow,
    nofollow: known - follow,
    unknown: active.length - known,
    followShare: known ? follow / known : null,
  }
}

const pair = (row: Backlink) => JSON.stringify([row.from, row.to])
// Keep every observation available for inspection even when several share a pair.
export function pairCount(rows: Backlink[]) {
  return new Set(rows.map(pair)).size
}

// Text and follow attributes can change on an existing source/target pair.
// A difference between inventories does not establish a date of loss.
function exclusiveLinks(rows: Backlink[], other: Backlink[], identify: (row: Backlink) => string) {
  const known = new Set(other.map(identify))
  return rows.filter((row) => !known.has(identify(row)))
}

export function compareLinks(
  current: LinkInventory,
  earlier: LinkInventory,
  target: LinkTarget,
  period: LinkPeriod,
  start = linkStart(current.date, period),
  unit: 'pair' | 'domain' = 'pair',
) {
  if (
    !belongsTo(target.host, current.domain) ||
    (target.scope && !scopesFor(target.path).includes(target.scope)) ||
    current.domain !== earlier.domain ||
    current.kind !== earlier.kind ||
    (current.kind === 'marketLinks' &&
      earlier.kind === 'marketLinks' &&
      (current.partial || earlier.partial || !sameSnapshotScope(current, earlier))) ||
    earlier.date >= current.date ||
    earlier.date < start ||
    [current, earlier].some((list) =>
      list.links.some(
        (link) => (link.first && link.first > list.date) || (link.lost && link.lost > list.date),
      ),
    )
  )
    return
  const counts = (active: Backlink[]) => ({
    active: active.length,
    domains: new Set(active.map((row) => row.domain)).size,
    pages: new Set(active.map((row) => row.to)).size,
  })
  const before = linksFor(earlier, target, period, start).filter((row) => !row.lost)
  const after = linksFor(current, target, period, start).filter((row) => !row.lost)
  const identify = unit === 'domain' ? (row: Backlink) => row.domain : pair
  const partial = current.partial || earlier.partial
  return {
    previous: counts(before),
    current: counts(after),
    partial,
    changes: partial
      ? undefined
      : {
          added: exclusiveLinks(after, before, identify),
          removed: exclusiveLinks(before, after, identify),
        },
  }
}

export function upperThird({ value, max }: Authority) {
  return value / max > 2 / 3
}

export function evidence(rows: Backlink[], domain: string, filter?: Evidence) {
  if (!filter) return rows
  if (filter.kind === 'highLoss')
    return rows.filter(
      (row) => row.lost && row.imported?.authority && upperThird(row.imported.authority),
    )
  if (filter.kind === 'authority')
    return rows.filter(
      ({ imported }) =>
        imported?.authority?.name === filter.name && imported.authority.max === filter.max,
    )
  if (filter.kind === 'anchor')
    return rows.filter((row) => anchorType(row.anchor, domain) === filter.type)
  if ('value' in filter) {
    const key = filter.kind === 'text' ? 'anchor' : filter.kind === 'destination' ? 'to' : filter.kind
    return rows.filter((row) => row[key] === filter.value)
  }
  return rows.filter((row) => {
    const date = row[filter.kind]
    return date && date.startsWith(filter.month) && (!filter.start || date >= filter.start)
  })
}

// Each score belongs to the source's named scale. Different scales and missing
// values cannot be averaged into one quality estimate.
export function authorityScales(rows: Backlink[]) {
  const scales = new Map<
    string,
    { name: string; max: number; low: number; high: number; count: number }
  >()
  for (const { lost, imported } of rows) {
    if (lost || !imported?.authority) continue
    const { name, max, value } = imported.authority
    const key = JSON.stringify([name, max])
    const scale = scales.get(key) ?? { name, max, low: value, high: value, count: 0 }
    scale.low = Math.min(scale.low, value)
    scale.high = Math.max(scale.high, value)
    scale.count++
    scales.set(key, scale)
  }
  return [...scales.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name) || a.max - b.max,
  )
}
