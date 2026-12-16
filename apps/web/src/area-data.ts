import {
  coordinateKey,
  projectPoint,
  sameAreaScope,
  type AreaInfo,
  type DocumentInfo,
} from '@crawlfoundry/contracts/documents'
import type { Locale } from './messages.ts'

export type AreaRecord = DocumentInfo & { area: AreaInfo }
export type Band = 'all' | 'inner' | 'outer'
export type Share = { hits: number; eligible: number }
export function areaTime(at: number, locale: Locale) {
  return (
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: 'UTC',
    }).format(at) + ' UTC'
  )
}

export function areaStats(area: AreaInfo, domain: string, band: Band) {
  const column = [area.domain, ...area.rivals].indexOf(domain)
  if (column < 0) return null
  const points = area.points.flatMap((p, index) => {
    const position = projectPoint(area.center, p)
    const inner = position.metres <= area.radiusM / 2
    if (band !== 'all' && inner !== (band === 'inner')) return []
    return [{ ...position, ...p, index, key: coordinateKey(p), rank: p.ranks[column] ?? null }]
  })
  const share = (depth: number): Share => {
    const checked = points.filter((p) => p.checked >= depth)
    return {
      eligible: checked.length,
      hits: checked.filter((p) => p.rank !== null && p.rank <= depth).length,
    }
  }
  const planned = points.length
  const complete = points.filter((p) => p.checked === area.depth).length
  const missing = points.filter((p) => !p.checked).length
  return {
    complete,
    planned,
    missing,
    partial: planned - complete - missing,
    top3: share(3),
    top10: share(10),
    points,
  }
}
export type AreaStats = NonNullable<ReturnType<typeof areaStats>>
export type Marker = AreaStats['points'][number]
export const rankText = (point: Marker) =>
  !point.checked ? '–' : point.rank === null ? '>' + point.checked : String(point.rank)
export const fraction = (s: Share) => (s.eligible ? s.hits + '/' + s.eligible : '–')

// Compare the very same locations checked at both dates. A missing point
// or shallower search must never create a gain, a loss or a substitute rank.
export function pairedArea(current: AreaInfo, earlier: AreaInfo, domain: string, band: Band) {
  if (current.observedAt <= earlier.observedAt || !sameAreaScope(current, earlier)) return null
  const now = areaStats(current, domain, band)
  const before = areaStats(earlier, domain, band)
  if (!now || !before) return null
  const prior = new Map(before.points.map((p) => [p.key, p]))
  const compare = (depth: number) => {
    let eligible = 0,
      currentHits = 0,
      previousHits = 0
    for (const point of now.points) {
      const previous = prior.get(point.key)
      if (!previous || previous.checked < depth || point.checked < depth) continue
      eligible++
      if (previous.rank !== null && previous.rank <= depth) previousHits++
      if (point.rank !== null && point.rank <= depth) currentHits++
    }
    return { eligible, currentHits, previousHits }
  }
  return { top3: compare(3), top10: compare(10) }
}
