import {
  backupHealth,
  type AutomaticBackup,
  type BackupFailure,
  type OperatorDiagnostics,
} from '@crawlfoundry/contracts/session'
import type { SymbolName } from '@crawlfoundry/ui'
import type { z } from 'zod'
import type { Label } from './messages.ts'

export type CheckTone = 'teal' | 'amber' | 'red' | 'neutral'
export type Status = z.infer<typeof OperatorDiagnostics>
// What helps beyond the button "Back up now": a command, the open jobs or a guide.
export type BackupHelp = 'start' | 'backup' | 'jobs' | 'sales' | 'guide'
export type BackupView = {
  // One or two words for the overview.
  state: Label
  tone: CheckTone
  icon: SymbolName
  title: Label
  text: Label
  help?: BackupHelp
  // Somebody has to act.
  problem: boolean
}

const failures: Record<
  BackupFailure,
  { title: Label; text: Label; help?: BackupHelp; tone?: 'amber'; state?: Label }
> = {
  space: { title: 'sySpace', text: 'sySpaceDo' },
  key: { title: 'syKey', text: 'syKeyDo', help: 'guide' },
  export: { title: 'syExport', text: 'syExportDo', help: 'start' },
  restore: { title: 'syRestore', text: 'syRestoreDo' },
  check_start: { title: 'syCheckStart', text: 'syCheckStartDo' },
  copy: { title: 'syCopyFailed', text: 'syCopyDo' },
  interrupted: { title: 'syInterrupted', text: 'syInterruptedDo' },
  pending: { title: 'syPending', text: 'syPendingDo', help: 'jobs', tone: 'amber', state: 'queued' },
  operation: { title: 'syCrawling', text: 'syPendingDo', help: 'jobs', tone: 'amber', state: 'queued' },
  connect: { title: 'sySales', text: 'sySalesDo', help: 'sales', tone: 'amber', state: 'queued' },
  connect_sent: { title: 'sySalesOpen', text: 'sySalesOpenDo', tone: 'amber', state: 'queued' },
  too_large: { title: 'syTooLarge', text: 'syTooLargeDo', help: 'guide' },
  archive: {
    title: 'syArchive',
    text: 'syArchiveDo',
    help: 'guide',
    tone: 'amber',
    state: 'syWordLook',
  },
  future: { title: 'syFuture', text: 'syFutureDo', tone: 'amber', state: 'syWordLook' },
  overdue: { title: 'syLate', text: 'syLateDo', help: 'start', state: 'syWordLate' },
}
function failure(reason: BackupFailure): BackupView {
  const { tone = 'red', state = 'failed', ...advice } = failures[reason]
  return { ...advice, tone, state, icon: 'warning', problem: true }
}

const manual = {
  older_than_a_day: { state: 'opOutdated', tone: 'amber', title: 'adBackupOld' },
  missing: { state: 'opMissing', tone: 'amber', title: 'adBackupMissing' },
  unverified: { state: 'opUnverified', tone: 'amber', title: 'adBackupUnverified' },
  failed: { state: 'opFailed', tone: 'red', title: 'adBackupFailed' },
} as const
// Without the automatic service the backups somebody makes by hand count.
function byHand(status: Status, backup: AutomaticBackup, now: number): BackupView {
  const off = backup.state === 'off'
  const failed = status.events.find((e) => e.event === 'backup_failed')
  const health = backupHealth(
    { ...status, failedAt: failed?.at ?? null },
    status.diagnostics?.observedAt ?? now,
  ).status
  const help = off ? 'backup' : 'guide'
  // Archives of the time before stay, so the switch is what is missing.
  if (off && health === 'missing' && backup.backupAt)
    return {
      state: 'syOff',
      tone: 'amber',
      icon: 'warning',
      title: 'syOffTitle',
      text: 'syOffAgain',
      help,
      problem: true,
    }
  return health === 'verified'
    ? {
        state: 'opVerified',
        tone: 'teal',
        icon: 'done',
        title: 'syByHand',
        text: off ? 'syOffText' : 'syNoneText',
        help,
        problem: false,
      }
    : {
        ...manual[health],
        icon: 'warning',
        text: off ? 'syOffDo' : health === 'unverified' ? 'adBackupTest' : 'syNoneDo',
        help,
        problem: true,
      }
}

// Undefined: nobody knows. An answer that is missing never counts as healthy.
export function backupView(
  backup: AutomaticBackup | undefined,
  status: Status | undefined,
  now: number,
): BackupView | undefined {
  if (!backup) return undefined
  switch (backup.state) {
    case 'off':
    case 'unavailable':
      return status && byHand(status, backup, now)
    case 'running':
      return {
        state: 'running',
        tone: 'neutral',
        icon: 'loading',
        title: 'syRuns',
        text: 'syRunsText',
        problem: false,
      }
    case 'waiting': {
      const [state, title, text]: [Label, Label, Label] = backup.requested
        ? ['syWordAsked', 'syAsked', 'syAskedText']
        : backup.backupAt
          ? ['queued', 'syWaits', 'syWaitsText']
          : ['syWordSoon', 'syFirst', 'syWaitsText']
      return { state, tone: 'neutral', icon: 'clock', title, text, problem: false }
    }
    case 'failed':
      return failure(backup.reason ?? 'export')
    case 'overdue':
      // Any other reason is a note about an archive. Here the service itself is silent.
      return backup.reason === 'overdue'
        ? failure('overdue')
        : {
            state: 'syDown',
            tone: 'red',
            icon: 'warning',
            title: 'sySilent',
            text: 'syRestart',
            help: 'start',
            problem: true,
          }
    case 'ok':
      return backup.reason
        ? failure(backup.reason)
        : {
            state: 'opVerified',
            tone: 'teal',
            icon: 'done',
            title: 'syFine',
            text: 'syFineText',
            problem: false,
          }
  }
}

// Verified automatic runs count here as well. The newest one says how old the data would be.
export const lastBackup = (backup: AutomaticBackup | undefined, status: Status | undefined) => ({
  at: Math.max(backup?.backupAt ?? 0, status?.backupAt ?? 0) || undefined,
  verified: Math.max(backup?.verifiedAt ?? 0, status?.verifiedAt ?? 0) || undefined,
})
// Asked for or at work: the button waits and the page looks more often.
export const backupMoves = (backup: AutomaticBackup | undefined) =>
  !!backup && (backup.requested || backup.state === 'running')
