import { useTextDraft } from './use-text-draft.ts'
import { Fragment, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PackageId } from '@crawlfoundry/contracts/access'
import {
  agentLimits,
  DismissalCode,
  type ApproveTask,
  type ChangeProposal,
  type ResultBody,
  type ResultKind,
  type TaskDetail,
  type TaskStep,
} from '@crawlfoundry/contracts/agents'
import type { AnyTask } from '@crawlfoundry/contracts/task-work'
import { Button, ChoiceCard, Dialog, Icon, Notice, TextArea } from '@crawlfoundry/ui'
import { AgentProblem } from './agent-problem.tsx'
import { RequestError } from './api.ts'
import {
  ConflictActions,
  correction,
  Entries,
  isOutdated,
  Outcome,
  Outdated,
  Reviewed,
} from './content-review.tsx'
import { useAi } from './ai-display.ts'
import { usePage } from './context.ts'
import { Paged } from './paged.tsx'
import { useCommand, useExpired } from './evidence.tsx'
import { pagePath } from './export-values.ts'
import { Missing, useAgentCommands, useTaskDetail } from './action-api.ts'
import { agentName, dismissalLabels as reasons, resultLabel } from './agents-labels.ts'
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
  draft = '',
  waiting = false,
  compact = false,
}: {
  packageId: PackageId
  question?: TaskStep
  done?: () => void
  // Words to start with when the person hands a result back.
  draft?: string
  // A result waits for approval. The instruction hands it back.
  waiting?: boolean | undefined
  compact?: boolean
}) {
  const { t } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('instruction')
  const [text, setText] = useTextDraft(
    'instruction',
    packageId + ':' + (question?.seq ?? (draft ? 'return' : 'new')),
    draft,
  )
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
        rows={compact ? 2 : draft ? 7 : 3}
        maxLength={agentLimits.instruction}
        {...(!question && { placeholder: t('acInstructionHint') })}
        disabled={command.busy}
      />
      <div className="feature-row split">
        <span className="sub">
          {t(draft ? 'acGiveBackNote' : waiting ? 'acGiveBackWaiting' : 'acInstructionNote')}
        </span>
        <Button
          type="submit"
          variant={draft ? 'primary' : 'plain'}
          icon={draft ? 'bot' : 'check'}
          disabled={!value || command.busy}
        >
          {t(question ? 'acAnswerSend' : draft ? 'acGiveBackSend' : 'save')}
        </Button>
      </div>
      <AgentProblem error={command.error} />
    </form>
  )
}

export function InstructionDialog({
  packageId,
  title,
  draft = '',
  close,
}: {
  packageId: PackageId
  title: string
  draft?: string
  close: () => void
}) {
  const { t } = usePage()
  return (
    <Dialog title={t(draft ? 'acGiveBack' : 'acAddInstruction')} closeLabel={t('close')} close={close}>
      <div className="stack">
        <p className="sub">{title}</p>
        <InstructionForm packageId={packageId} draft={draft} done={close} />
      </div>
    </Dialog>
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
  const missingReason = code === 'wrong_finding' && !note.trim()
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
          if (!code || missingReason) return
          const body = { code, key, ...(note.trim() ? { note: note.trim() } : {}) }
          command.run(async () => {
            try {
              await commands.remove(task.packageId, body)
              // "Not now" only puts it off, the task comes back on its own.
              if (code !== 'not_now')
                binned({ kind: 'actions.task', items: [task.packageId], name: title })
              return undefined
            } catch (e) {
              if (e instanceof Missing && code !== 'not_now' && code !== 'wrong_finding')
                return decline()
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
          label={t(code === 'wrong_finding' ? 'acWrongReason' : 'acRemoveNote')}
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
          <Button
            type="submit"
            className="danger"
            icon="close"
            disabled={!code || missingReason || command.busy}
          >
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

// A newer instruction or assignment replaces the brief. From then on nobody can approve the
// older result, so nothing offers it (data.task_content).
export const approvable = ({ proposal, briefVersion }: TaskDetail) =>
  proposal?.state === 'ready' && proposal.briefVersion === briefVersion ? proposal : undefined

// Keep the shown result and its receipt together until the person asks for a new look.
// A refetch must never replace a proposal or renew an expired confirmation.
function useApproval(current: TaskDetail) {
  const { generation, site } = usePage()
  const commands = useAgentCommands()
  const command = useCommand('approve')
  const look = (detail: TaskDetail) => ({
    detail,
    generation,
    stamp: site.accessRevision,
    key: crypto.randomUUID(),
  })
  const [shown, show] = useState(() => look(current))
  const [starting] = useState(current.proposal?.state !== 'ready')
  const { detail, key } = shown
  const result = approvable(detail)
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
  const receipt = review.data
  const expired = useExpired(receipt?.expiresAt ?? 0) && !!receipt
  const error = command.error ?? (valid ? review.error : new RequestError('conflict'))
  // Only the receipt goes back. The server compares the text again by itself.
  const approval = (override?: true): ApproveTask | undefined =>
    starting
      ? { target: 'start', key }
      : request &&
        receipt && {
          target: 'result',
          ...request,
          key: receipt.key,
          expiresAt: receipt.expiresAt,
          ...(override && { override }),
        }
  return {
    detail,
    result,
    content: receipt?.content,
    busy: command.busy,
    error,
    // Somebody else decided while the window was open.
    ended: !starting && !result,
    outdated: !starting && (expired || isOutdated(error)),
    expired,
    ready: valid && !!approval(),
    approve: (done: () => void, override?: true) => {
      const body = approval(override)
      if (body) command.run(() => commands.approve(detail.packageId, body), done)
    },
    retry: review.error ? () => void review.refetch().catch(() => undefined) : undefined,
    // Compares once more with the task as it is now. No agent works for it.
    again: () =>
      command.run(
        async () => {
          const detail = await commands.detail(current.packageId)
          if (!detail) throw new RequestError('not_found', undefined, { reason: 'task_removed' })
          return detail
        },
        (detail) => show(look(detail)),
      ),
  }
}

function ResultBefore({ result }: { result: ChangeProposal }) {
  const { t, site } = usePage()
  const { steps, pages, ...rest } = result.instruction
  const rows = pages.map(({ url, before, after }) => ({
    place: pagePath(url, site.domain) ?? url,
    before,
    after,
  }))
  return (
    <>
      <div className="stack compact">
        <Paged items={[result.summary]}>
          {() => (
            <p className="gh-text">
              <ResultText summary={result.summary} body={{ ...rest, steps: [], pages: [] }} />
            </p>
          )}
        </Paged>
        <Entries rows={rows} steps={steps} />
      </div>
      <p className="sub">{t(approvalHint[result.source])}</p>
    </>
  )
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
  const { t, site } = usePage()
  const approval = useApproval(current)
  const { detail, result, content, busy, error, ended, outdated } = approval
  const ai = useAi()
  const [draft, giveBack] = useState<string>()
  if (draft !== undefined)
    return <InstructionDialog packageId={detail.packageId} title={title} draft={draft} close={close} />
  const checks = detail.steps.filter(
    (step) =>
      step.kind === 'checked' &&
      step.runId === result?.runId &&
      step.briefVersion === result.briefVersion,
  )
  const worker = detail.worker
  const run = result && detail.runs.find((run) => run.runId === result.runId)
  const external = !!run && run.runner !== 'platform'
  const facts = (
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
              <Paged items={checks} most={2}>
                {(shown) =>
                  shown.map((step) => (
                    <span key={step.seq}>
                      <Icon name="check" />
                      <span className="gh-text">{step.result ?? step.summary}</span>
                    </span>
                  ))
                }
              </Paged>
            ) : (
              <span className="sub">{t('acNoChecks')}</span>
            )}
          </dd>
        </div>
      )}
    </dl>
  )
  function actions() {
    if (ended) return null
    if (outdated)
      return (
        <Button
          variant="primary"
          icon={busy ? 'loading' : 'refresh'}
          disabled={busy}
          onClick={approval.again}
        >
          {t('ghCheckAgain')}
        </Button>
      )
    if (content?.state === 'review')
      return (
        <ConflictActions
          busy={busy}
          label="acApproveAnyway"
          approve={() => approval.approve(close, true)}
          giveBack={
            ai && site.canStart ? () => giveBack(correction(t, content, site.domain)) : undefined
          }
        />
      )
    return (
      <Button
        variant="primary"
        icon="check"
        disabled={!approval.ready || busy}
        onClick={() => approval.approve(close)}
      >
        {t('acApproveNow')}
      </Button>
    )
  }
  return (
    <Dialog
      title={t(result || ended ? 'acApproveResult' : 'acApproveStart')}
      closeLabel={t('close')}
      close={() => !busy && close()}
    >
      <div className={result ? 'stack gh gh-wide' : 'stack gh'} aria-busy={busy}>
        <p className="sub">{title}</p>
        {ended ? (
          <Notice icon="info" title={t('ghGone')} description={t('ghGoneHint')} />
        ) : outdated ? (
          <Outdated expired={approval.expired} />
        ) : (
          <AgentProblem error={error} retry={approval.retry} />
        )}
        {result ? (
          <Reviewed content={outdated ? undefined : content}>
            {facts}
            <ResultBefore result={result} />
            {!outdated && !error && <Outcome content={content} />}
          </Reviewed>
        ) : (
          !ended && (
            <>
              {facts}
              <p className="sub">{t('acApproveStartHint')}</p>
            </>
          )
        )}
        <div className="actions end">
          <Button disabled={busy} onClick={close}>
            {t(ended ? 'close' : 'cancel')}
          </Button>
          {actions()}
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
      return <InstructionDialog packageId={task.packageId} title={title} close={close} />
    case undefined:
      return null
  }
}
