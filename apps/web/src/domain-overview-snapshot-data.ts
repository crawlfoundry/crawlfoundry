import {
  sameSnapshotScope,
  bestHit,
  comparableHit,
  belongsTo,
  type Authority,
  type DomainSnapshot,
  type DocumentInfo,
  type Stored,
  type FeatureState,
} from '@crawlfoundry/contracts/documents'
import { normalize } from '@crawlfoundry/contracts/keywords'
export { bestHit, comparableHit }

export type Channel = 'organic' | 'paid'

export function comparableSnapshot(current: DomainSnapshot, prior: DomainSnapshot | null) {
  return prior &&
    !current.partial &&
    !prior.partial &&
    prior.date < current.date &&
    sameSnapshotScope(current, prior)
    ? prior
    : null
}

export function snapshotRows(
  snapshot: DomainSnapshot,
  previous: DomainSnapshot | null,
  channel: Channel,
) {
  const prior = comparableSnapshot(snapshot, previous)
  const before = new Map(prior?.rows.map((entry) => [normalize(entry.phrase), entry]))
  return snapshot.rows.flatMap((entry) => {
    const hit = bestHit(entry, snapshot.domain, channel)
    if (hit === undefined) return []
    const id = normalize(entry.phrase)
    const earlier = before.get(id)
    const beforeHit = earlier && bestHit(earlier, snapshot.domain, channel)
    const observed = comparableHit(hit, entry[channel], snapshot.depth)
    const previousHit =
      observed && beforeHit !== undefined && comparableHit(beforeHit, earlier?.[channel], snapshot.depth)
        ? beforeHit
        : undefined
    const movement =
      previousHit === undefined
        ? null
        : previousHit && hit
          ? previousHit.position - hit.position
          : previousHit
            ? 'lost'
            : hit
              ? 'new'
              : null
    return [
      {
        kind: 'import',
        id: 'import:' + id,
        entry,
        hit,
        observed,
        previousHit,
        channel,
        phrase: entry.phrase,
        stats: entry.stats,
        depth: snapshot.depth,
        previousDate: previousHit === undefined ? undefined : prior?.date,
        position: hit?.position ?? null,
        absolute: hit?.absolute ?? null,
        url: hit?.url ?? null,
        previousUrl: previousHit?.url ?? null,
        movement,
        volume: entry.stats?.volume ?? null,
        // Traffic in this export belongs to the domain's organic result, never to ads.
        traffic: channel === 'organic' && hit ? (entry.traffic ?? null) : null,
        previousTraffic: channel === 'organic' && hit && previousHit ? (earlier?.traffic ?? null) : null,
        clicks: null,
      } as const,
    ]
  })
}

export type SnapshotReading = ReturnType<typeof snapshotRows>[number]

export const featureKeys = ['ai', 'snippet', 'local'] as const
export function featureSeen(state: FeatureState | undefined) {
  return state === 'own' || state === 'other' || state === 'present'
}

// Only compare a named scale against the same scale on an actual higher-ranking result.
export function authorityGap(row: SnapshotReading, domain: string) {
  const own = row.hit?.authority
  if (!own || row.channel !== 'organic' || !row.hit) return null
  const rank = row.hit.position
  const competitor = row.entry.organic?.find(
    (other) =>
      other.position < rank &&
      !belongsTo(new URL(other.url).hostname, domain) &&
      other.authority?.name === own.name &&
      other.authority.max === own.max,
  )
  if (!competitor?.authority) return null
  return { own, competitor, value: competitor.authority.value - own.value }
}

export function scaleText(authority: Authority, locale: string) {
  return (
    authority.name +
    ' · ' +
    authority.value.toLocaleString(locale) +
    ' / ' +
    authority.max.toLocaleString(locale)
  )
}

export function historyEntry(workspaceId: string, item: DocumentInfo, doc: Stored) {
  const { snapshot } = item
  const { body } = doc
  if (
    !snapshot ||
    item.workspaceId !== workspaceId ||
    doc.workspaceId !== workspaceId ||
    item.kind !== 'domainSnapshot' ||
    doc.kind !== item.kind ||
    body.kind !== item.kind ||
    doc.id !== item.id ||
    doc.version !== item.version ||
    !sameSnapshotScope(snapshot, body) ||
    body.date !== snapshot.date ||
    body.total !== snapshot.total ||
    body.partial !== snapshot.partial
  )
    return null
  return body
}

export function skippedMonths(newer: string, older: string) {
  const month = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7))
  return Math.max(0, month(newer) - month(older) - 1)
}
