import { useState } from 'react'
import type { AnyTask } from '@crawlfoundry/contracts/task-work'
import { useAgents } from './action-api.ts'
import { displayName } from './agents-labels.ts'
import { euro, initials } from './agents-labels.ts'
import { usePage } from './context.ts'
import { usePublications, useRepository, type Publication } from './repository-api.ts'
import { ChangeDialog, publicationLabel } from './repository-change.tsx'
import { RepositoryConnect } from './repository-connect.tsx'
import { useAi } from './ai-display.ts'
import { InstructionDialog } from './task-dialogs.tsx'
import type { CardState } from './task-card.tsx'
import type { Translate } from './messages.ts'

const icons = { good: 'check', warn: 'eye', info: 'activity' } as const

// The one line about a change on its card. The server names the stage.
export function liveState(t: Translate, change: Publication | undefined): CardState {
  if (!change) return { label: t('acLiveUnknown'), tone: 'quiet', icon: 'clock' }
  if (change.stage === 'stopped' && change.reason === 'checks')
    return { label: t('acLiveFailed'), tone: 'bad', icon: 'warning' }
  if (change.stage === 'stopped' && change.canApprove)
    return { label: t('acLiveAgain'), tone: 'warn', icon: 'refresh' }
  const { label, tone } = publicationLabel(change)
  return { label: t(label), tone, icon: icons[tone] }
}

// Who made the change and what it cost so far.
export function MakerLine({ agentId, cents }: { agentId: string; cents: number | null }) {
  const { t, locale } = usePage()
  const agent = useAgents().data?.view?.agents.find((row) => row.agentId === agentId)
  const name = agent ? displayName(t, agent) : t('agAgent')
  return (
    <span className="ac-by">
      <span className="ac-mark agent" aria-hidden="true">
        {initials(name)}
      </span>
      {name}
      {cents !== null && ' · ' + euro(locale, cents)}
    </span>
  )
}

// The one way to approve a change. A new instruction replaces it, never covers it.
export function LiveDialog({ task, title, close }: { task: AnyTask; title: string; close: () => void }) {
  const { site } = usePage()
  const ai = useAi()
  // The words to start with, once the person hands the change back.
  const [draft, giveBack] = useState<string>()
  // The same name as on the card.
  const summary = usePublications().data?.get(task.packageId)?.summary
  if (draft !== undefined)
    return <InstructionDialog packageId={task.packageId} title={title} draft={draft} close={close} />
  return (
    <ChangeDialog
      packageId={task.packageId}
      title={summary || title}
      close={close}
      {...(ai && site.canStart && { improve: (words = '') => giveBack(words) })}
    />
  )
}

// The empty column. The button hides itself from people who may not connect.
export function LiveEmpty() {
  const { t } = usePage()
  const view = useRepository().data
  return (
    <div className="stack compact ac-lane-empty">
      <p className="sub">{t(view && !view.connection ? 'acLiveConnect' : 'ghColumnEmpty')}</p>
      <div className="actions">
        <RepositoryConnect />
      </div>
    </div>
  )
}
