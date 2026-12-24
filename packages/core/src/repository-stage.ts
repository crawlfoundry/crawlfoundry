import type {
  PublicationReason,
  PublicationStage,
  PublicationState,
  RepositoryConnection,
} from '@crawlfoundry/contracts/repository'

// Hosts usually need a few minutes for a build and their caches.
export const settling = 15 * 60_000

type Progress = {
  state: PublicationState | 'open' | null
  access: RepositoryConnection['access'] | null
  expiresAt: number | null
  mergedAt: number | null
}

// The only place that names the progress of a change. A merge is never done.
export function stageOf(p: Progress, now = Date.now()): PublicationStage {
  switch (p.state) {
    case null:
    case 'open':
    case 'review':
      return 'ready'
    case 'draft_pending':
    case 'merge_pending':
      return 'in_progress'
    case 'draft':
      if (p.access !== 'merge') return 'on_github'
      return p.expiresAt !== null && p.expiresAt <= now ? 'stopped' : 'in_progress'
    case 'merged':
      return p.mergedAt !== null && now - p.mergedAt < settling ? 'merged' : 'not_live'
    case 'verified':
      return 'live'
    case 'stale':
      return 'stopped'
  }
}

// These need new work. Every other ended approval can be repeated.
const final: PublicationReason[] = ['revision', 'closed']
export function approvable(stage: PublicationStage, reason?: PublicationReason | null) {
  return stage === 'ready' || (stage === 'stopped' && !(reason && final.includes(reason)))
}

// Somebody has to approve, merge, publish or look. The rest moves on by itself.
export function waitsForPerson(stage: PublicationStage, reason?: PublicationReason | null) {
  switch (stage) {
    case 'ready':
    case 'on_github':
    case 'not_live':
    case 'stopped':
      return true
    case 'in_progress':
      return reason === 'preview'
    case 'merged':
    case 'live':
      return false
  }
}

export function pullUrl(repository: string | null, number: number | null) {
  return repository && number ? `https://github.com/${repository}/pull/${number}` : null
}
