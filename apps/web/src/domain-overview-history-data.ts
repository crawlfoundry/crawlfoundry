import {
  documentPage,
  sameSnapshotScope,
  type DocumentInfo,
  type DomainSnapshot,
  type Index,
  type SnapshotInfo,
} from '@crawlfoundry/contracts/documents'
import { rankProfile, changedPage } from './domain-overview-data.ts'
import {
  comparableSnapshot,
  snapshotRows,
  type SnapshotReading,
} from './domain-overview-snapshot-data.ts'
import { inScope } from './market-data.ts'

export const historySize = 12
type Item = DocumentInfo & { snapshot: SnapshotInfo }

// The picker paginates all sources together. Use metadata to isolate the whole series before
// paging, including partial imports. Only bodies in the visible window and their baselines are read.
export async function historyCatalog(
  workspaceId: string,
  target: DomainSnapshot,
  from: string,
  to: string,
  browse: (page: number) => Promise<Index>,
) {
  const series: Item[] = []
  const seen = new Set<string>()
  let total: number | undefined
  let last = to
  for (let page = 1; page <= 5000; page++) {
    const index = await browse(page)
    if (index.workspaceId !== workspaceId || (total !== undefined && total !== index.total)) return
    total = index.total
    if (index.items.length !== Math.min(documentPage, total - seen.size)) return
    for (const item of index.items) {
      const { snapshot, id } = item
      if (
        !snapshot ||
        item.kind !== target.kind ||
        item.workspaceId !== workspaceId ||
        seen.has(id) ||
        !inScope(snapshot, target, from, last)
      )
        return
      seen.add(id)
      last = snapshot.date
      if (sameSnapshotScope(snapshot, target)) series.push({ ...item, snapshot })
    }
    if (seen.size === total) return series
  }
  return
}

export function historyWindow(items: Item[], page: number) {
  const start = (page - 1) * historySize
  const visible = items.slice(start, start + historySize)
  const documents = new Map(visible.map((item) => [item.id, item]))
  const pairs = visible.map((item, index) => {
    const { date, partial } = item.snapshot
    const prior = partial
      ? undefined
      : items.find((other) => !other.snapshot.partial && other.snapshot.date < date)
    if (prior) documents.set(prior.id, prior)
    return { item, prior, newer: items[start + index - 1]?.snapshot.date }
  })
  return { pairs, documents: [...documents.values()] }
}

// A domain export lists only keywords where the domain appeared. Even two complete exports can
// deliver a different keyword set, which proves no gain or loss. Each side keeps its own reading.
// Paid-only rows stay out. A confirmed miss is still part of the organic selection.
export function keywordSelection(rows: readonly SnapshotReading[], previous: DomainSnapshot) {
  const terms = (list: readonly SnapshotReading[]) => new Map(list.map((row) => [row.id, row]))
  const now = terms(rows)
  const before = terms(snapshotRows(previous, null, 'organic'))
  const only = (side: typeof now, other: typeof now) =>
    [...side.values()].filter((row) => !other.has(row.id))
  return { date: previous.date, current: only(now, before), previous: only(before, now) }
}

export function historyPoint(id: string, body: DomainSnapshot, earlier: DomainSnapshot | null) {
  const previous = comparableSnapshot(body, earlier)
  const rows = snapshotRows(body, previous, 'organic')
  const selection = previous && keywordSelection(rows, previous)
  const paired = rows.filter((row) => row.previousHit !== undefined)
  const profile = rankProfile(rows, paired.length)
  const movements = paired.flatMap(({ movement }) =>
    typeof movement === 'number' ? [Math.abs(movement)] : [],
  )
  return {
    id,
    body,
    rows,
    checked: profile.checked,
    unknown: rows.length - profile.checked,
    hits: profile.hits,
    traffic: profile.traffic,
    trafficCount: profile.trafficCount,
    trafficGroups: profile.trafficGroups,
    groups: profile.groups.map(({ id, label, rows }) => ({ id, label, count: rows.length })),
    previous: previous?.date,
    paired: profile.paired,
    up: profile.up,
    down: profile.down,
    added: profile.entered,
    lost: profile.lost,
    switched: paired.filter(changedPage).length,
    movementCount: movements.length,
    movement: movements.length ? movements.reduce((sum, n) => sum + n, 0) / movements.length : null,
    net: paired.length ? profile.entered - profile.lost : null,
    selection: selection?.current.length || selection?.previous.length ? selection : null,
  }
}

export type HistoryPoint = ReturnType<typeof historyPoint>

// A missing phrase has no cell for that date. An observed miss and a sparse list with unknown
// coverage remain distinct readings, both with their original evidence.
export function historyMatrix(points: HistoryPoint[]) {
  const terms = new Map<string, { phrase: string; readings: Map<string, SnapshotReading> }>()
  for (const point of points) {
    for (const row of point.rows) {
      const term = terms.get(row.id) ?? {
        phrase: row.phrase,
        readings: new Map<string, SnapshotReading>(),
      }
      term.readings.set(point.id, row)
      terms.set(row.id, term)
    }
  }
  return [...terms].map(([id, term]) => ({ id, ...term }))
}
