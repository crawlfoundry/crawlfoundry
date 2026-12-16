import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Connection, SourceState } from '@crawlfoundry/contracts/sources'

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
