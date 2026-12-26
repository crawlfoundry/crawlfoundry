import {
  SearchRowItem,
  type BesideFigures,
  type SearchRowBeside,
} from '@crawlfoundry/contracts/analytics'
import type { BingRows, BingRowKind } from '@crawlfoundry/contracts/bing'
import { change } from '@crawlfoundry/contracts/measures'
import type { GoogleReport, SearchResult } from '@crawlfoundry/contracts/monitoring'
import { ownAddress } from './own-address.ts'

// Rows of Bing next to those of a Search Console report. Queries meet by their text, pages by
// their path. Figures of both are compared and never added up.
export type Beside = {
  // By the name a row has at Google, or would have there.
  of: ReadonlyMap<string, BesideFigures>
  // Rows Google does not name.
  only: { name: string }[]
  period: { from: string; to: string } | null
}
const share = (part: number, whole: number) => (whole ? (100 * part) / whole : null)

export function besideBing(
  domain: string,
  kind: BingRowKind,
  rows: readonly SearchResult[],
  { items, from, to, compared }: BingRows,
): Beside {
  const words = (query: string) => query.trim().replace(/\s+/g, ' ').toLowerCase()
  const path = (address: string) => {
    try {
      return ownAddress(domain, address, 'page').path
    } catch {
      return address
    }
  }
  const key = kind === 'page' ? path : words
  const open = new Map<string, BesideFigures>()
  const rest: BesideFigures[] = []
  const named = (name: string) => (kind === 'page' ? 'https://' + domain + name : name)
  for (const { name, clicksBefore, impressionsBefore, position, ...row } of items) {
    const before = compared ? { clicks: clicksBefore, impressions: impressionsBefore } : null
    const figures = {
      ...{ name, ...row, ctr: share(row.clicks, row.impressions), before },
      position: position === null || !row.impressions ? null : Math.max(1, position),
      clicksChange: before ? change('clicks', row.clicks, before.clicks) : null,
    }
    if (open.has(key(name))) rest.push(figures)
    else open.set(key(name), figures)
  }
  const of = new Map<string, BesideFigures>()
  // Several addresses of one page: the one with the most clicks carries the values of Bing.
  for (const { name } of rows.toSorted((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)) {
    const figures = open.get(key(name))
    if (!figures) continue
    of.set(name, figures)
    open.delete(key(name))
  }
  const only: Beside['only'] = []
  for (const figures of [...open.values(), ...rest]) {
    const name = named(figures.name)
    if (of.has(name) || !SearchRowItem.shape.name.safeParse(name).success) continue
    of.set(name, figures)
    only.push({ name })
  }
  return { of, only, period: from && to ? { from, to } : null }
}

// Ahead means more than one place. Averages closer than that say nothing.
const lead = 1
export function besideSide(
  google: number | null,
  impressions: number,
  bing: BesideFigures | null,
): Exclude<SearchRowBeside, 'all'> | null {
  if (!bing) return null
  if (!impressions) return 'only'
  if (google === null || bing.position === null) return null
  if (bing.position < google - lead) return 'bing'
  return google < bing.position - lead ? 'google' : null
}

// Search Console is not connected, Bing is.
export const noGoogle = (period: { from: string; to: string }): GoogleReport => ({
  ...{ kind: 'search', partial: true, previous: null },
  groups: { query: [], page: [] },
  current: { period, values: { clicks: 0, impressions: 0, position: null }, days: [] },
})
