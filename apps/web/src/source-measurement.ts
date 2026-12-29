import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Connection, SourceState } from '@crawlfoundry/contracts/sources'

// Connect can count visits even when the installation runs no local collector.
export function offersMonitoring(state: SourceState) {
  return !!state.connect || state.providers.length > 0
}

// Only managers see the offer. A revoked link keeps the original target and history.
export function connectInactive(state: SourceState, source: Connection) {
  return (
    state.canManage && source.provider === 'tracking' && source.target === 'connect' && !state.connect
  )
}

export function restoredCounter(source: Connection) {
  return source.provider === 'tracking' && source.restored && source.target === source.id
}

export function canRefreshSource(state: SourceState, source: Connection) {
  return (
    state.canManage &&
    state.canRefresh === true &&
    !source.restored &&
    (state.providers.includes(source.provider) || (source.provider === 'tracking' && !!state.connect))
  )
}

// On recovery, keep the old report until this installation receives a real view.
// Later visits must not keep pushing the next refresh into the future.
export function refreshDue(
  source:
    | Pick<Connection, 'provider' | 'target' | 'id' | 'restored' | 'attemptedAt' | 'receivedAt'>
    | null
    | undefined,
  now: number,
) {
  if (!source || source.restored) return false
  if (source.attemptedAt !== null)
    return now - source.attemptedAt >= (source.provider === 'gsc' ? 3600000 : 300000)
  return source.provider === 'tracking' && source.target === source.id && source.receivedAt !== null
}

// Reconnecting the same property retains its last report for the labelled
// history view. It must not be used as evidence from the new connection.
export function previousAccount(source: Connection | null | undefined) {
  return !!source?.fetchedAt && source.fetchedAt < source.createdAt
}

export function searchSnapshot(state: SourceState | undefined, site: WorkspaceId) {
  const source = state?.source
  if (
    state?.workspaceId !== site ||
    state.feature !== 'googleSearch' ||
    source?.provider !== 'gsc' ||
    source.restored ||
    !source.fetchedAt ||
    previousAccount(source)
  )
    return
  return source.snapshot?.kind === 'search' ? source.snapshot : undefined
}
