import { Fragment, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PackageId } from '@crawlfoundry/contracts/access'
import {
  agentLimits,
  DismissalCode,
  type ApproveTask,
  type ResultBody,
  type ResultKind,
  type TaskDetail,
  type TaskStep,
} from '@crawlfoundry/contracts/agents'
import type { AnyTask } from '@crawlfoundry/contracts/task-work'
import { Button, ChoiceCard, Dialog, Icon, TextArea } from '@crawlfoundry/ui'
import { AgentProblem } from './agent-problem.tsx'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { Missing, useAgentCommands, useTaskDetail } from './action-api.ts'
import { agentName, resultLabel } from './agents-labels.ts'
import type { Label } from './messages.ts'
import { StartNow } from './task-start.tsx'
import { useBinned } from './trash-api.ts'

type Work = AnyTask
export type TaskDialog = 'start' | 'stop' | 'instruction' | 'remove' | 'approve'

// An instruction for whoever works on the task, or the answer to a question.
export function InstructionForm({
  packageId,
  question,
  done,
  compact = false,
}: {
  packageId: PackageId
  question?: TaskStep
  done?: () => void
  compact?: boolean
}) {
  const { t } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('instruction')
  const [text, setText] = useState('')
  const [key, setKey] = useState(() => crypto.randomUUID())
  const value = text.trim()
  const send = (words: string) =>
    command.run(
      () =>
        commands.instruct(packageId, { text: words, key, ...(question && { replyTo: question.seq }) }),
      () => {
        setText('')
        setKey(crypto.randomUUID())
        done?.()
      },
    )
  return (
    <form
      className="stack compact ac-instruction"
      onSubmit={(event) => {
        event.preventDefault()
        if (value) send(value)
      }}
    >
      {question?.options && (
        <div className="actions">
          {question.options.map((option) => (
            <Button key={option} disabled={command.busy} onClick={() => send(option)}>
              {option}
            </Button>
          ))}
        </div>
      )}
      <TextArea
        label={t(question ? 'acAnswerLabel' : 'acInstructionLabel')}
        value={text}
        change={setText}
        rows={compact ? 2 : 3}
        maxLength={agentLimits.instruction}
        {...(!question && { placeholder: t('acInstructionHint') })}
        disabled={command.busy}
      />
      <div className="feature-row split">
        <span className="sub">{t('acInstructionNote')}</span>
        <Button type="submit" icon="check" disabled={!value || command.busy}>
          {t(question ? 'acAnswerSend' : 'save')}
        </Button>
      </div>
      <AgentProblem error={command.error} />
    </form>
  )
}

function Remove({ task, title, close }: { task: Work; title: string; close: () => void }) {
  const { t, client } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('remove')
  const binned = useBinned()
  const [code, choose] = useState<DismissalCode>()
  const [note, write] = useState('')
  const [key] = useState(() => crypto.randomUUID())
  const reasons = {
    not_relevant: ['acNotRelevant', 'acNotRelevantHint'],
    already_done: ['acAlreadyDone', 'acAlreadyDoneHint'],
    wrong_finding: ['acWrongFinding', 'acWrongFindingHint'],
    not_now: ['acNotNow', 'acNotNowHint'],
  } as const satisfies Record<DismissalCode, [Label, Label]>
  // Older servers know only "decline". A lasting reason then declines the package.
  const decline = () =>
    'kind' in task && task.kind === 'data'
      ? client.changeDataWork(task.packageId, { action: 'declined', revision: task.revision })
      : client.decide(task.packageId, {
          decision: 'declined',
          ...('assignment' in task && task.assignment ? { revision: task.revision } : {}),
        })
  return (
    <Dialog title={t('acRemoveTitle')} closeLabel={t('close')} close={() => !command.busy && close()}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (!code) return
          const body = { code, key, ...(note.trim() ? { note: note.trim() } : {}) }
          command.run(async () => {
            try {
              await commands.remove(task.packageId, body)
              // "Not now" only puts it off, the task comes back on its own.
              if (code !== 'not_now')
                binned({ kind: 'actions.task', items: [task.packageId], name: title })
              return undefined
            } catch (e) {
              if (e instanceof Missing && code !== 'not_now') return decline()
              throw e
            }
          }, close)
        }}
      >
        <p className="sub">{title}</p>
        <fieldset className="ac-reasons">
          <legend className="sr">{t('acRemoveReason')}</legend>
          {DismissalCode.options.map((option) => (
            <ChoiceCard
              key={option}
              name="reason"
              title={t(reasons[option][0])}
              description={t(reasons[option][1])}
              checked={code === option}
              change={() => choose(option)}
            />
          ))}
        </fieldset>
        <TextArea
          label={t('acRemoveNote')}
          value={note}
          change={write}
          rows={2}
          maxLength={agentLimits.dismissalNote}
          placeholder={t('acRemoveNoteHint')}
        />
        <p className="sub ac-learn">
          <Icon name="bot" />
          {t('acRemoveLearn')}
        </p>
        <AgentProblem error={command.error} />
        <div className="actions end">
          <Button disabled={command.busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button type="submit" className="danger" icon="close" disabled={!code || command.busy}>
            {t('acRemoveTask')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

// What a result consists of: its steps or findings, its pages and where it is.
export function ResultText({ summary, body }: { summary: string; body: ResultBody }) {
  const { t } = usePage()
  return (
    <>
      {summary}
      {body.steps.map((line, i) => (
        <Fragment key={i}>
          <br />
          {i + 1}. {line}
        </Fragment>
      ))}
      {body.pages.map(({ url, before, after }, i) => (
        <Fragment key={i}>
          <br />
          {url}
          {before !== undefined && (
            <>
              <br />
              {t('acBefore', { value: before })}
            </>
          )}
          {after !== undefined && (
            <>
              <br />
              {t('acAfter', { value: after })}
            </>
          )}
        </Fragment>
      ))}
      {body.url && (
        <>
          <br />
          <a className="ac-out" href={body.url} target="_blank" rel="noreferrer">
            {body.url}
          </a>
        </>
      )}
      {body.commit && (
        <>
          <br />
          {t('acCommit', { commit: body.commit.slice(0, 12) })}
        </>
      )}
      <br />
    </>
  )
}

// What the approval means depends on what was handed in.
const approvalHint = {
  instruction: 'acApproveResultHint',
  research: 'acApproveFindingsHint',
  artifact: 'acApproveFindingsHint',
  pull_request: 'acApprovePullHint',
  implemented: 'acApproveImplementedHint',
} as const satisfies Record<ResultKind, Label>

// Keep the first view and its receipt together until the dialog is dismissed.
// A refetch must never replace a proposal or renew an expired confirmation.
function useApproval(current: TaskDetail) {
  const { generation, site } = usePage()
  const commands = useAgentCommands()
  const [shown] = useState(() => ({
    detail: current,
    generation,
    stamp: site.accessRevision,
    key: crypto.randomUUID(),
  }))
  const { detail, key } = shown
  const result = detail.proposal?.state === 'ready' ? detail.proposal : undefined
  const request = result && {
    proposalId: result.proposalId,
    briefVersion: detail.briefVersion,
    revision: detail.revision,
  }
  const valid =
    shown.generation === generation &&
    shown.stamp === site.accessRevision &&
    current.packageId === detail.packageId &&
    site.workspaceId === detail.workspaceId
  const review = useQuery({
    queryKey: ['task-approval', key],
    queryFn: () => commands.review(detail.packageId, request!),
    enabled: valid && !!request,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const approval: ApproveTask | undefined = request
    ? review.data && { target: 'result', ...request, ...review.data }
    : { target: 'start', key }
  const submit = valid && approval ? () => commands.approve(detail.packageId, approval) : undefined
  return { detail, result, submit, error: valid ? review.error : new RequestError('conflict') }
}

function Approve({
  detail: current,
  title,
  close,
}: {
  detail: TaskDetail
  title: string
  close: () => void
}) {
  const { t } = usePage()
  const command = useCommand('approve')
  const { detail, result, submit, error } = useApproval(current)
  const checks = detail.steps.filter(
    (step) =>
      step.kind === 'checked' &&
      step.runId === result?.runId &&
      step.briefVersion === result.briefVersion,
  )
  const worker = detail.worker
  const run = result && detail.runs.find((run) => run.runId === result.runId)
  const external = !!run && run.runner !== 'platform'
  return (
    <Dialog
      title={t(result ? 'acApproveResult' : 'acApproveStart')}
      closeLabel={t('close')}
      close={() => !command.busy && close()}
    >
      <div className="stack">
        <p className="sub">{title}</p>
        <dl className="ac-rows">
          <div>
            <dt>{t('acWhoDoes')}</dt>
            <dd>
              {external
                ? (run.client ?? t('acExternalAgent'))
                : worker
                  ? (worker.name ?? t(agentName[worker.type]))
                  : t('agAgent')}
            </dd>
          </div>
          {result && (
            <div>
              <dt>{t('acResult')}</dt>
              <dd>{t(resultLabel[result.source])}</dd>
            </div>
          )}
          {result && (
            <div>
              <dt>{t('acChecked')}</dt>
              <dd className="ac-ticks">
                {checks.length ? (
                  checks.map((step) => (
                    <span key={step.seq}>
                      <Icon name="check" />
                      {step.result ?? step.summary}
                    </span>
                  ))
                ) : (
                  <span className="sub">{t('acNoChecks')}</span>
                )}
              </dd>
            </div>
          )}
        </dl>
        <p className="sub">
          {result && <ResultText summary={result.summary} body={result.instruction} />}
          {t(result ? approvalHint[result.source] : 'acApproveStartHint')}
        </p>
        <AgentProblem error={command.error ?? error} />
        <div className="actions end">
          <Button disabled={command.busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon="check"
            disabled={!submit || command.busy}
            onClick={() => submit && command.run(submit, close)}
          >
            {t('acApproveNow')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

// Stops a run of the team, or takes the task back from a connected agent.
function Stop({ packageId, title, close }: { packageId: PackageId; title: string; close: () => void }) {
  const { t } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('stop')
  const [stopping, wait] = useState(false)
  return (
    <Dialog title={t('acStopRun')} closeLabel={t('close')} close={() => !command.busy && close()}>
      <div className="stack">
        <p className="sub">{title}</p>
        <p>{t(stopping ? 'acStopping' : 'acStopHint')}</p>
        <AgentProblem error={command.error} />
        <div className="actions end">
          <Button disabled={command.busy} onClick={close}>
            {t(stopping ? 'close' : 'cancel')}
          </Button>
          {!stopping && (
            <Button
              className="danger"
              icon="close"
              disabled={command.busy}
              onClick={() =>
                command.run(
                  () => commands.stop(packageId),
                  ({ status }) => (status === 'stopping' ? wait(true) : close()),
                )
              }
            >
              {t('acStopRun')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

// A card knows only that a result waits. The dialog reads it first.
function ApproveCard({ task, title, close }: { task: Work; title: string; close: () => void }) {
  const { t } = usePage()
  const query = useTaskDetail(task.packageId)
  const detail = query.data?.detail
  if (detail) return <Approve detail={detail} title={title} close={close} />
  return (
    <Dialog title={t('acApproveResult')} closeLabel={t('close')} close={close}>
      {query.isPending ? (
        <p className="sub">{t('loading')}</p>
      ) : (
        <AgentProblem
          error={query.error ?? new RequestError('not_found', undefined, { reason: 'task_removed' })}
        />
      )}
    </Dialog>
  )
}

export function TaskDialogs({
  open,
  task,
  title,
  detail,
  close,
}: {
  open: TaskDialog | undefined
  task: Work
  title: string
  detail?: TaskDetail | null | undefined
  close: () => void
}) {
  const { t } = usePage()
  switch (open) {
    case 'start':
      return <StartNow packageId={task.packageId} title={title} close={close} />
    case 'stop':
      return <Stop packageId={task.packageId} title={title} close={close} />
    case 'remove':
      return <Remove task={task} title={title} close={close} />
    case 'approve':
      return detail ? (
        <Approve detail={detail} title={title} close={close} />
      ) : (
        <ApproveCard task={task} title={title} close={close} />
      )
    case 'instruction':
      return (
        <Dialog title={t('acAddInstruction')} closeLabel={t('close')} close={close}>
          <div className="stack">
            <p className="sub">{title}</p>
            <InstructionForm packageId={task.packageId} done={close} />
          </div>
        </Dialog>
      )
    case undefined:
      return null
  }
}
