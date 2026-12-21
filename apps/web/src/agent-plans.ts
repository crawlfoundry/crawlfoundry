import type { Operation } from '@crawlfoundry/contracts/audit'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import type { Label } from './messages.ts'

// A suggestion never carries authority. Each action goes through the original
// package, with its current assignment, evidence and server-side admission.
export function nextStep(task: ActionPackage, run?: Operation): Label {
  if (task.state === 'expired') return 'taskExpired'
  if (task.state === 'declined') return 'declinedInfo'
  if (task.kind !== 'search' && task.requiresNewBaseline) return 'auNewBaselineNote'
  if (task.state === 'open') {
    if (!task.assignment) return 'apReview'
    if (!task.assignment.name) return 'acReassign'
    if (!task.assignment.approvedAt) return 'apApproval'
    return task.assignment.mine ? 'apManual' : 'apAssigned'
  }
  if (run?.status === 'queued' || run?.status === 'running')
    return run.cancelRequested ? 'cancelAuditPending' : 'apTrack'
  if (run?.status === 'acceptance_unknown' || run?.status === 'unresolved') return 'apUnclear'
  if (run && run.status !== 'completed') return 'apRetry'
  if (task.kind === 'search') return task.after ? 'apSearchResult' : 'apMeasure'
  switch (task.state) {
    case 'waiting':
      return 'apRecheck'
    case 'fixed':
      return 'apResult'
    case 'not_checked':
      return 'uncheckedInfo'
    case 'not_comparable':
      return 'compareInfo'
    case 'still_present':
      return 'stillInfo'
  }
}
