import type { Ranked, VitalMetric } from '@crawlfoundry/contracts/monitoring'
import { type RecordedVitals, VitalPageQuery } from '@crawlfoundry/contracts/sources'
import { rateVital } from './audit-vitals.ts'

// Keep the same candidate window as claim_vital_page. Filtering first would
// incorrectly admit URLs that are outside the first 100 traffic rows.
export function eligiblePaths(rows: Ranked[]) {
  const paths = new Set<string>()
  for (const { name, value } of rows.slice(0, 100))
    if (value > 0 && VitalPageQuery.shape.page.safeParse(name).success) paths.add(name)
  return [...paths]
}

export function pathGroup(path: string) {
  if (path === '/') return 'home'
  const end = path.indexOf('/', 1)
  return end < 0 ? 'root' : path.slice(0, end + 1)
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function segmentPattern(segment: string) {
  if (/^(?:19|20)\d{2}$/.test(segment)) return '{year}'
  if (uuid.test(segment)) return '{id}'
  return segment
    .split(/([-_.])/)
    .map((part) =>
      /^\d+$/.test(part) ? '{n}' : /^[0-9a-f]{8,}$/i.test(part) && /\d/.test(part) ? '{id}' : part,
    )
    .join('')
}

// Derived from the URL alone. Valid page paths never contain braces, so the
// placeholders cannot collide with real segments. This is not a CMS template.
export function pathPattern(path: string) {
  if (path === '/') return 'home'
  const slash = path.endsWith('/') ? '/' : ''
  const segments = path
    .slice(1, slash ? -1 : undefined)
    .split('/')
    .map(segmentPattern)
  const last = segments.length - 1
  if (last > 0 && !/^\{(?:year|n|id)\}$/.test(segments[last] ?? '')) segments[last] = '{slug}'
  return '/' + segments.join('/') + slash
}

export type Grouping = 'directory' | 'pattern'
const groupers = { directory: pathGroup, pattern: pathPattern } satisfies Record<
  Grouping,
  (path: string) => string
>

type Group = {
  name: string
  total: number
  measured: number
  good: number
  medium: number
  poor: number
  lowest: number | null
  highest: number | null
}

export function comparePages(
  paths: string[],
  saved: RecordedVitals['pages'],
  metric: VitalMetric,
  grouping: Grouping = 'directory',
) {
  const readings = new Map(saved.map((row) => [row.path, row.readings[metric]]))
  const groups = new Map<string, Group>()
  const rows = paths.map((path) => {
    const name = groupers[grouping](path)
    const group = groups.get(name) ?? {
      name,
      total: 0,
      measured: 0,
      good: 0,
      medium: 0,
      poor: 0,
      lowest: null,
      highest: null,
    }
    const reading = readings.get(path)
    const p75 = reading?.count === 0 ? null : (reading?.p75 ?? null)
    const rating = p75 === null ? null : rateVital(metric, p75)
    group.total++
    if (rating && p75 !== null) {
      group.measured++
      group[rating]++
      group.lowest = Math.min(group.lowest ?? p75, p75)
      group.highest = Math.max(group.highest ?? p75, p75)
    }
    groups.set(name, group)
    return { path, name, p75, rating, saved: !!reading, count: reading?.count ?? null }
  })
  return {
    rows: rows.sort((a, b) => (b.p75 ?? -1) - (a.p75 ?? -1)),
    groups: [...groups.values()].sort(
      (a, b) =>
        b.poor - a.poor ||
        b.medium - a.medium ||
        b.total - a.total ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    ),
    measured: rows.filter((row) => row.p75 !== null).length,
  }
}
