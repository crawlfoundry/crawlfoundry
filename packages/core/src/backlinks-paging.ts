import type { z } from 'zod'
import {
  domainKey,
  type BacklinkGroups,
  type BacklinkTableQuery,
  type ReferrerCoverage,
} from '@crawlfoundry/contracts/backlinks'
import { newest, type singleLinks, type sort } from './backlinks-analysis.ts'

const search = (text: string, ...values: (string | null | undefined)[]) =>
  !text || values.some((value) => value?.toLowerCase().includes(text.toLowerCase()))

// Rows of one page of a long list and of what comes after it.
export const partRows = 1000
export type Tests<T> = Record<string, (row: T) => boolean>
// The authority of the rows in steps of ten.
export function bandOf<T>(rows: T[], value: (row: T) => number | null) {
  const bands = Array.from({ length: 10 }, () => 0)
  for (const row of rows) {
    const authority = value(row)
    if (authority !== null) bands[Math.min(9, Math.floor(authority / 10))]! += 1
  }
  return bands
}
// How many rows have each name. A row counts once per name.
export function tally<T, K extends string>(rows: T[], names: (row: T) => readonly K[]) {
  const found: Partial<Record<K, number>> = {}
  for (const row of rows) for (const name of new Set(names(row))) found[name] = (found[name] ?? 0) + 1
  return found
}
// The ten most frequent names.
export function leaders<T>(rows: T[], name: (row: T) => string) {
  const found = new Map<string, number>()
  for (const row of rows) found.set(name(row), (found.get(name(row)) ?? 0) + 1)
  return [...found].toSorted(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 10)
}

export function paged<T>(
  all: T[],
  query: z.output<typeof BacklinkTableQuery>,
  // Every further filter by name. The groups count what one more of them would leave.
  tests: Tests<T>,
  groups: ((left: (own: string) => T[]) => BacklinkGroups) | undefined,
  filters: Tests<T>,
  keys: Record<string, (row: T) => number | string | null>,
  text: (row: T) => (string | null | undefined)[],
  fallback: string,
) {
  const fits = (row: T, own?: string) =>
    Object.entries(tests).every(([name, test]) => name === own || test(row))
  const shown = (row: T) =>
    (filters[query.filter] ?? (() => true))(row) && search(query.text, ...text(row))
  const rows = all.filter((row) => fits(row))
  const counts = Object.fromEntries(
    Object.entries(filters).map(([id, test]) => [id, rows.filter(test).length]),
  )
  const matching = rows.filter(shown)
  const inParts = !!query.part || !!query.rest
  const key = keys[query.sort ?? fallback] ?? keys[fallback]
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
  const sorted = key
    ? matching
        .map((row) => ({ row, value: key(row) }))
        .toSorted((a, b) => {
          if (a.value === null || b.value === null)
            return Number(a.value === null) - Number(b.value === null)
          const delta =
            typeof a.value === 'number' && typeof b.value === 'number'
              ? a.value - b.value
              : collator.compare(String(a.value), String(b.value))
          return query.descending ? -delta : delta
        })
        .map(({ row }) => row)
    : matching
  // A part of an export comes at once.
  const size = inParts ? partRows : query.size
  const pages = Math.max(1, Math.ceil(sorted.length / size))
  const page = inParts ? 1 : Math.min(query.page, pages)
  return {
    page,
    size,
    total: sorted.length,
    counts,
    ...(groups &&
      !inParts && { groups: groups((own) => all.filter((row) => fits(row, own) && shown(row))) }),
    rows: sorted.slice((page - 1) * size, page * size),
  }
}

type Exact = Pick<BacklinkTableQuery, 'referrer' | 'anchor' | 'to'>
export const exactQuery = (q: Exact) => !!q.referrer || q.anchor !== undefined || !!q.to
// The database thins the lists out first. Here the registrable domain and the full address decide.
export function exactly({ referrer, anchor, to }: Exact) {
  const domain = referrer && domainKey(referrer)
  const page = to && new URL(to).href
  return {
    source: ({ from }: { from: string }) => !referrer || domainKey(from) === domain,
    text: (row: { anchor: string | null }) =>
      anchor === undefined || (row.anchor ?? '') === (anchor ?? ''),
    goal: (row: { to: string }) => !page || new URL(row.to).href === page,
  }
}

// The supplier names one link per referring page, so it calls every list of links an excerpt.
// Rows are missing when it counts more of them than were saved.
const cutOff = ({ total, held, partial }: ReturnType<typeof sort>['links'][number]) =>
  total === undefined ? partial : total > held
// The links the supplier counts for one referring domain against those that are saved.
export function coverageOf(
  data: ReturnType<typeof sort>,
  { links, current }: ReturnType<typeof singleLinks>,
  referrer: string,
  at: string,
): z.output<typeof ReferrerCoverage> {
  const domain = domainKey(referrer) ?? referrer
  const list = newest(data.reports.referrers, at)
  const counted = list?.report.rows.filter((row) => domainKey(row.domain) === domain) ?? []
  const reported = counted.length ? counted.reduce((sum, row) => sum + row.links, 0) : null
  const own = newest(
    data.selected.filter((item) => item.linkScope === domain),
    at,
  )
  const standing = links.filter(({ link, lost }) => !lost && domainKey(link.from) === domain)
  const positions: Record<string, number> = {}
  for (const { link } of standing) {
    const place = link.position ?? 'unknown'
    positions[place] = (positions[place] ?? 0) + 1
  }
  const saved = standing.length
  // The list of this domain says more about it than the one of the whole website.
  const source = own && (!current || own.date >= current.date) ? own : current
  const reason =
    reported === null
      ? 'no_domain'
      : !source
        ? 'no_links'
        : reported === saved
          ? null
          : cutOff(source) && reported > saved
            ? 'partial'
            : 'different_counts'
  return {
    domain,
    date: list?.date ?? null,
    reported,
    saved,
    fetched: own
      ? {
          ...{ date: own.date, rows: own.held, total: own.total ?? null, partial: cutOff(own) },
        }
      : null,
    positions,
    missing: reported === null ? null : Math.max(0, reported - saved),
    reason,
  }
}
