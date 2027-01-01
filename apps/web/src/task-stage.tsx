import type { TaskDetail } from '@crawlfoundry/contracts/agents'
import type { AnyTask } from '@crawlfoundry/contracts/task-work'
import { Icon, Panel } from '@crawlfoundry/ui'
import { liveState } from './action-live.tsx'
import { useAi } from './ai-display.ts'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import type { Publication } from './repository-api.ts'
import { StateLine, waitingLabel } from './task-card.tsx'
import { approvable } from './task-dialogs.tsx'

export type Info = TaskDetail | null | undefined

// The connected agent that works on the task or handed in its result.
export const connectedRun = ({ runs, proposal }: TaskDetail) =>
  runs.find((run) => run.client && (run.state === 'claimed' || run.runId === proposal?.runId))

// The question somebody works on now. A person answers it once.
export function openQuestion(info: TaskDetail) {
  const question = info.steps.findLast((step) => step.kind === 'asked')
  const answered = info.steps.some((step) => question && step.replyTo === question.seq)
  const waits = info.lane === 'review' && info.proposal?.state !== 'ready'
  return waits && !answered ? question : undefined
}

const stages = [
  'acStageFound',
  'acStagePlanned',
  'acStageWorking',
  'acStageChecked',
  'acStageLive',
] as const
function stage(task: AnyTask, info: Info, ai: boolean): { at: number; note?: Label } {
  if (task.state === 'fixed' || task.state === 'improved' || task.state === 'done') return { at: 5 }
  // Reported as done by a connected agent and approved.
  if (task.agentWork?.implemented && task.state === 'waiting') return { at: 3, note: waitingLabel(task) }
  // Agent stages apply once an agent works on the task.
  if (info && (info.worker || connectedRun(info))) {
    if (info.lane === 'done') return { at: 5 }
    if (info.lane === 'live') return { at: 4 }
    if (info.lane === 'working') return { at: 2 }
    if (info.lane === 'planned') return { at: 1 }
    if (approvable(info)) return { at: 3, note: 'acWaitingPublish' }
    if (info.proposal?.state === 'returned' && !openQuestion(info)) return { at: 1, note: 'acReturned' }
    return openQuestion(info) ? { at: 2, note: 'acQuestionShort' } : { at: 1, note: 'acWaitingStart' }
  }
  if (task.state === 'waiting') return { at: 3, note: waitingLabel(task) }
  if (task.state === 'still_present' || task.state === 'worse') return { at: 2, note: 'still_present' }
  if ('decision' in task && task.decision === 'applied') return { at: 3 }
  if ('assignment' in task && task.assignment?.approvedAt) return { at: 2, note: 'acYourTurn' }
  // What was found or assigned waits for its go. What somebody wrote down themself is simply open.
  const assigned = 'assignment' in task && task.assignment
  return { at: 1, note: assigned || (ai && 'workspaceId' in task) ? 'acWaitingStart' : 'open' }
}

const stageOf = (task: AnyTask, info: Info, ai: boolean): ReturnType<typeof stage> =>
  task.state === 'declined' || (task.state === 'expired' && info?.lane !== 'live')
    ? { at: -1 }
    : stage(task, info, ai)

// Where the task stands, in the row of the page.
export function StageName({ task, info }: { task: AnyTask; info: Info }) {
  const { t } = usePage()
  const { at } = stageOf(task, info, useAi())
  const name = stages[Math.min(at, stages.length - 1)]
  return <span className="sub">{t(name ?? (task.state === 'declined' ? 'acRemoved' : 'expired'))}</span>
}

export function Status({
  task,
  info,
  change,
}: {
  task: AnyTask
  info: Info
  change?: Publication | undefined
}) {
  const { t } = usePage()
  const { at, note } = stageOf(task, info, useAi())
  return (
    <Panel title={t('status')} className="ac-status">
      {at < 0 ? (
        <p className="feature-pad sub">{t(task.state === 'declined' ? 'acRemoved' : 'expired')}</p>
      ) : (
        <ol className="ac-trail feature-pad">
          {stages.map((label, i) => (
            <li key={label} data-step={i < at ? 'done' : i === at ? 'current' : 'next'}>
              <span className="ac-dot" aria-hidden="true">
                {i < at && <Icon name="check" />}
              </span>
              <span>
                <strong>{t(label)}</strong>
                {i === at && note && (
                  <span className={'ac-state ' + (note === 'open' ? 'quiet' : 'warn')}>{t(note)}</span>
                )}
                {i === at && info?.lane === 'live' && <StateLine state={liveState(t, change)} />}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  )
}
