import type { Behavior, Interaction } from '@crawlfoundry/contracts/sources'
import { PagePath } from '@crawlfoundry/contracts/fetch'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'

export type PageActivity = NonNullable<Behavior['summaries']>[number]
export type MapLayer = 'cell' | 'dead' | 'rage'
export const minimum = { views: 20, clicks: 10, events: 3, clickShare: 20, reach: 25 }

// Device types, individual visitors and DOM elements cannot be reconstructed
// from this data. A rapid sequence can also contain untargeted clicks.
export function share(count: number | null, base: number | null) {
  return count !== null && base && count <= base ? count / base : null
}
export function reachLabel(value: number, locale: string) {
  return value.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
}
export function review(row: PageActivity) {
  const { views, clicks, scroll75, dead, rage } = row
  if (
    (scroll75 !== null && scroll75 > views) ||
    [dead, rage].some((count) => count !== null && (clicks === null || count > clicks))
  )
    return 'partial'
  if (views < minimum.views) return 'small'
  if (clicks !== null && clicks >= minimum.clicks) {
    for (const kind of ['dead', 'rage'] as const) {
      const count = row[kind]
      if (count !== null && count >= minimum.events && count * 100 >= clicks * minimum.clickShare)
        return kind
    }
  }
  if (scroll75 !== null && scroll75 * 100 < views * minimum.reach) return 'scroll'
  if (scroll75 === null && (clicks === null || clicks < minimum.clicks)) return 'small'
  return 'none'
}
export type Hint = ReturnType<typeof review>
export type Reviewed = PageActivity & { hint: Hint; reach: number | null }
const priority = { dead: 5, rage: 4, scroll: 3, none: 2, partial: 1, small: 0 }
export function rankedPages(
  rows: PageActivity[],
  order: { column: string; descending: boolean },
  locale: string,
) {
  const number = (r: Reviewed) => {
    switch (order.column) {
      case 'reach':
        return r.reach
      case 'views':
        return r.views
      case 'clicks':
        return r.clicks
      case 'dead':
        return r.dead
      case 'rage':
        return r.rage
      default:
        return priority[r.hint]
    }
  }
  return rows
    .map<Reviewed>((row) => ({ ...row, hint: review(row), reach: share(row.scroll75, row.views) }))
    .sort((a, b) => {
      const direction = order.descending ? -1 : 1
      if (order.column === 'path') return direction * a.path.localeCompare(b.path, locale)
      const left = number(a),
        right = number(b)
      if (left === null || right === null) {
        if (left !== right) return left === null ? 1 : -1
      } else if (left !== right) return direction * (left - right)
      if (order.column === 'hint' && a.hint === b.hint && (a.hint === 'dead' || a.hint === 'rage')) {
        const difference = (b[a.hint] ?? 0) - (a[a.hint] ?? 0)
        if (difference) return difference
      }
      return b.views - a.views || a.path.localeCompare(b.path, locale)
    })
}
export function total(rows: Interaction[], event: Interaction['event']) {
  const items = rows.filter((item) => item.event === event)
  return items.length ? items.reduce((sum, item) => sum + item.count, 0) : null
}

// Display the same limited destinations accepted by the collector, as text.
export function visibleLink(value: string) {
  if (PagePath.safeParse(value).success) return true
  const url = URL.parse(value)
  return (
    !!url &&
    /^https?:$/.test(url.protocol) &&
    url.origin === value &&
    WebsiteDomain.safeParse(url.hostname).success
  )
}
