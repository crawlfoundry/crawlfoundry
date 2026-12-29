import type { SetupServices as Services } from '@crawlfoundry/contracts/session'
import type { Label } from './messages.ts'

export type ServiceName = Exclude<keyof Services, 'observedAt'>
type Shown = { state: 'ok' | 'bad' | 'off' | 'wait'; text: Label }
export const servicesInOrder = ['crawls', 'suggestions', 'backup', 'worker'] as const
export const serviceNames = {
  crawls: 'fsCrawls',
  suggestions: 'fsSuggest',
  backup: 'fsBackup',
  worker: 'fsWorker',
} as const satisfies Record<ServiceName, Label>
const works = {
  crawls: 'fsCrawlsText',
  suggestions: 'fsSuggestText',
  backup: 'fsBackupText',
  worker: 'fsWorkerText',
} as const satisfies Record<ServiceName, Label>

const backups: Partial<Record<NonNullable<Services['backup']['reason']>, Shown>> = {
  waiting: { state: 'wait', text: 'fsBackupWaits' },
  disabled: { state: 'off', text: 'fsBackupOff' },
  overdue: { state: 'bad', text: 'fsBackupOverdue' },
  older_than_a_day: { state: 'bad', text: 'fsBackupOverdue' },
  failed: { state: 'bad', text: 'fsBackupFailed' },
  unverified: { state: 'bad', text: 'fsBackupFailed' },
}
// What one service does right now. A backup that never ran is no failure yet.
export function serviceState(name: ServiceName, { ready, reason }: Services[ServiceName]): Shown {
  if (ready) return { state: 'ok', text: works[name] }
  if (name === 'suggestions' && reason === 'missing') return { state: 'off', text: 'fsSuggestMissing' }
  if (name === 'suggestions' && reason === 'unavailable')
    return { state: 'bad', text: 'sySuggestStopped' }
  if (name === 'suggestions')
    return reason === 'paused'
      ? { state: 'wait', text: 'fsSuggestPaused' }
      : { state: 'off', text: 'fsSuggestOff' }
  const backup = name === 'backup' && reason ? backups[reason] : undefined
  return backup ?? { state: 'bad', text: 'fsSilent' }
}
